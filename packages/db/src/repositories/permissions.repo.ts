import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import {
  type AutomationRuleRecord,
  type PermissionDecisionInput,
  type PermissionDecisionOutcome,
  type PermissionDecisionRecord,
  type PermissionGrant,
  type PermissionRuleStatus,
  STANDING_HARD_CAPS,
  type StandingActionScope,
  type StandingInstruction,
  type StandingStatus,
  type TrustProfile,
  humanizeRoleFamily,
  permissionGrantSchema,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { automationRules, permissionDecisions, standingInstructions } from '../schema.js';
import type { ProfileRepository } from './profile.repo.js';
import type { SettingsRepository } from './settings.repo.js';

const GRANT_SETTING_KEY = 'assistant_permission_grant';
export const DEFAULT_RULE_PROPOSAL_DECISION_THRESHOLD = 25;

export class PermissionLearningRepository {
  constructor(
    private readonly db: JobpilotDb,
    private readonly settingsRepo: SettingsRepository,
    private readonly profileRepo?: ProfileRepository,
  ) {}

  getActiveGrant(nowMs = Date.now()): {
    grant: PermissionGrant;
    effectiveGrant: PermissionGrant;
    expiredJustNow: boolean;
  } {
    const fallbackProfile =
      this.profileRepo?.getProfile()?.preferences?.trustProfile ?? ('guarded' as TrustProfile);
    const raw = this.settingsRepo.get<unknown>(GRANT_SETTING_KEY);
    const parsed = permissionGrantSchema.safeParse(raw);
    const base: PermissionGrant = parsed.success
      ? parsed.data
      : permissionGrantSchema.parse({
          mode: fallbackProfile,
          allowedCapabilities:
            fallbackProfile === 'full_auto_test'
              ? ['discovery', 'tailor', 'apply_verified_ats', 'send_application_inbox']
              : fallbackProfile === 'balanced'
                ? ['discovery', 'tailor', 'apply_verified_ats']
                : ['discovery', 'tailor'],
          allowedSites: [],
          dailyApplicationCap:
            this.profileRepo?.getProfile()?.preferences?.dailyApplicationCap ?? 20,
          expiresAt: null,
          paused: false,
          grantedByMessageId: null,
          lastReason: null,
        });

    if (base.expiresAt) {
      const expMs = Date.parse(base.expiresAt);
      if (Number.isFinite(expMs) && expMs <= nowMs && base.mode !== 'guarded') {
        const downgraded: PermissionGrant = {
          ...base,
          mode: 'guarded',
          allowedCapabilities: ['discovery', 'tailor'],
          expiresAt: null,
          updatedAt: new Date(nowMs).toISOString(),
          lastReason: 'Timed permission expired automatically; reverted to guarded.',
        };
        this.setActiveGrant(downgraded);
        return { grant: downgraded, effectiveGrant: downgraded, expiredJustNow: true };
      }
    }

    const effectiveGrant: PermissionGrant = base.paused
      ? { ...base, mode: 'guarded', allowedCapabilities: ['discovery'] }
      : base;

    return { grant: base, effectiveGrant, expiredJustNow: false };
  }

  setActiveGrant(input: PermissionGrant): PermissionGrant {
    const validated = permissionGrantSchema.parse({
      ...input,
      updatedAt: new Date().toISOString(),
    });
    this.settingsRepo.set(GRANT_SETTING_KEY, validated);
    const profile = this.profileRepo?.getProfile();
    if (profile && this.profileRepo) {
      this.profileRepo.updatePreferences({
        ...profile.preferences,
        trustProfile: validated.paused ? 'guarded' : validated.mode,
        dailyApplicationCap: Math.min(100, Math.max(1, validated.dailyApplicationCap)),
      });
    }
    return validated;
  }

  downgradeToGuarded(params?: {
    paused?: boolean;
    reason?: string | null;
    grantedByMessageId?: string | null;
  }): PermissionGrant {
    const { grant } = this.getActiveGrant();
    return this.setActiveGrant({
      ...grant,
      mode: 'guarded',
      allowedCapabilities: ['discovery', 'tailor'],
      allowedSites: [],
      expiresAt: null,
      paused: Boolean(params?.paused),
      grantedByMessageId: params?.grantedByMessageId ?? null,
      lastReason:
        params?.reason ??
        (params?.paused
          ? 'Paused everything per user command.'
          : 'Reverted to ask-before-applying mode.'),
    });
  }

  recordDecision(
    input: PermissionDecisionInput,
    options?: { minDecisionsToPropose?: number; minCohortApprovals?: number },
  ): {
    decision: PermissionDecisionRecord;
    newlyProposedRule: AutomationRuleRecord | null;
  } {
    const id = `pdec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    const kind = input.kind ?? 'application';
    const roleFamily = input.roleFamily || 'unknown';
    const seniority = input.seniority || 'unknown';
    const source = input.source || 'unknown';
    const companyType = input.companyType || 'unknown';
    this.db
      .insert(permissionDecisions)
      .values({
        id,
        jobId: input.jobId ?? null,
        kind,
        outcome: input.outcome,
        reasonTag: input.reasonTag ?? null,
        roleFamily,
        seniority,
        score: input.score !== undefined && input.score !== null ? Math.round(input.score) : null,
        source,
        remote: input.remote ? 1 : 0,
        companyType,
        createdAt: now,
      })
      .run();

    const decision: PermissionDecisionRecord = {
      id,
      jobId: input.jobId ?? null,
      kind,
      outcome: input.outcome,
      reasonTag: input.reasonTag ?? null,
      roleFamily,
      seniority,
      score: input.score !== undefined && input.score !== null ? Math.round(input.score) : null,
      source,
      remote: Boolean(input.remote),
      companyType,
      createdAt: now,
    };

    const newlyProposedRule = this.maybeProposeRule(options);
    return { decision, newlyProposedRule };
  }

  listDecisions(limit = 100): PermissionDecisionRecord[] {
    return this.db
      .select()
      .from(permissionDecisions)
      .orderBy(desc(permissionDecisions.createdAt))
      .limit(limit)
      .all()
      .map((r) => ({
        id: r.id,
        jobId: r.jobId,
        kind: r.kind,
        outcome: r.outcome as PermissionDecisionOutcome,
        reasonTag: r.reasonTag,
        roleFamily: r.roleFamily,
        seniority: r.seniority,
        score: r.score,
        source: r.source,
        remote: Boolean(r.remote),
        companyType: r.companyType,
        createdAt: r.createdAt,
      }));
  }

  countDecisions(): number {
    return this.db.select().from(permissionDecisions).all().length;
  }

  listRules(status?: PermissionRuleStatus): AutomationRuleRecord[] {
    const rows = status
      ? this.db
          .select()
          .from(automationRules)
          .where(eq(automationRules.status, status))
          .orderBy(desc(automationRules.updatedAt))
          .all()
      : this.db.select().from(automationRules).orderBy(desc(automationRules.updatedAt)).all();
    return rows.map((r) => this.mapRule(r));
  }

  getRule(id: string): AutomationRuleRecord | null {
    const row = this.db.select().from(automationRules).where(eq(automationRules.id, id)).get();
    return row ? this.mapRule(row) : null;
  }

  decideRule(id: string, status: PermissionRuleStatus): AutomationRuleRecord | null {
    const existing = this.getRule(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .update(automationRules)
      .set({ status, updatedAt: now, decidedAt: now })
      .where(eq(automationRules.id, id))
      .run();
    return this.getRule(id);
  }

  updateRule(
    id: string,
    patch: { minScore?: number; seniority?: string | null; remoteOnly?: boolean },
  ): AutomationRuleRecord | null {
    const existing = this.getRule(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .update(automationRules)
      .set({
        ...(patch.minScore !== undefined
          ? { minScore: Math.max(50, Math.min(100, Math.round(patch.minScore))) }
          : {}),
        ...(patch.seniority !== undefined ? { seniority: patch.seniority } : {}),
        ...(patch.remoteOnly !== undefined ? { remoteOnly: patch.remoteOnly ? 1 : 0 } : {}),
        updatedAt: now,
      })
      .where(eq(automationRules.id, id))
      .run();
    return this.getRule(id);
  }

  deleteRule(id: string): boolean {
    const res = this.db.delete(automationRules).where(eq(automationRules.id, id)).run();
    return res.changes > 0;
  }

  doesJobMatchAcceptedRule(job: {
    roleFamily: string;
    seniority?: string | null;
    score?: number | null;
    remote?: boolean;
    source?: string | null;
  }): AutomationRuleRecord | null {
    const accepted = this.listRules('accepted');
    const scoreVal = job.score ?? 0;
    for (const rule of accepted) {
      if (rule.roleFamily !== job.roleFamily) continue;
      if (scoreVal < rule.minScore) continue;
      if (rule.seniority && job.seniority && rule.seniority !== job.seniority) continue;
      if (rule.remoteOnly && !job.remote) continue;
      if (rule.source && job.source && rule.source !== job.source) continue;
      return rule;
    }
    return null;
  }

  private maybeProposeRule(options?: {
    minDecisionsToPropose?: number;
    minCohortApprovals?: number;
  }): AutomationRuleRecord | null {
    const allDecisions = this.listDecisions(500);
    const minDecisions = options?.minDecisionsToPropose ?? DEFAULT_RULE_PROPOSAL_DECISION_THRESHOLD;
    const minApprovals = options?.minCohortApprovals ?? 8;
    if (allDecisions.length < minDecisions) return null;

    const existingRules = this.listRules();
    const byFamily = new Map<string, PermissionDecisionRecord[]>();
    for (const d of allDecisions) {
      if (!d.roleFamily || d.roleFamily === 'unknown') continue;
      const arr = byFamily.get(d.roleFamily) ?? [];
      arr.push(d);
      byFamily.set(d.roleFamily, arr);
    }

    for (const [roleFamily, group] of byFamily.entries()) {
      const highScoreApprovals = group.filter(
        (d) => d.outcome === 'approved' && (d.score ?? 0) >= 80,
      );
      if (highScoreApprovals.length < minApprovals) continue;

      const recentCohort = group.slice(0, minApprovals);
      const hasSkipInRecent = recentCohort.some(
        (d) => d.outcome === 'skipped' || d.outcome === 'rejected',
      );
      if (hasSkipInRecent) continue;

      if (
        existingRules.some(
          (r) =>
            r.roleFamily === roleFamily &&
            r.minScore === 80 &&
            (r.status === 'proposed' || r.status === 'accepted' || r.status === 'rejected'),
        )
      ) {
        continue;
      }

      const roleLabel = humanizeRoleFamily(roleFamily);
      const id = `arule_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const now = new Date().toISOString();
      const sampleIds = highScoreApprovals
        .map((d) => d.jobId)
        .filter((x): x is string => Boolean(x))
        .slice(0, 8);
      const name = `Auto-apply: ${roleLabel} (>= 80)`;
      const description = `You approved the last ${highScoreApprovals.length} ${roleLabel} roles scoring 80+. Auto-apply to those while asking for the rest?`;

      this.db
        .insert(automationRules)
        .values({
          id,
          name,
          description,
          roleFamily,
          seniority: null,
          minScore: 80,
          remoteOnly: 0,
          source: null,
          status: 'proposed',
          evidenceCount: highScoreApprovals.length,
          sampleJobIdsJson: JSON.stringify(sampleIds),
          createdAt: now,
          updatedAt: now,
          decidedAt: null,
        })
        .run();

      return this.getRule(id);
    }
    return null;
  }

  private mapRule(r: typeof automationRules.$inferSelect): AutomationRuleRecord {
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      roleFamily: r.roleFamily,
      seniority: r.seniority,
      minScore: r.minScore,
      remoteOnly: Boolean(r.remoteOnly),
      source: r.source,
      status: r.status as PermissionRuleStatus,
      evidenceCount: r.evidenceCount,
      sampleJobIds: JSON.parse(r.sampleJobIdsJson) as string[],
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      decidedAt: r.decidedAt,
    };
  }

  // -------------------- Phase 7: Standing Instructions (Two-Message Rule) --------------------

  clampStandingLimits(input: {
    actionScope: StandingActionScope;
    minScore?: number;
    dailyCap?: number;
    durationDays?: number | null;
  }): { minScore: number; dailyCap: number; durationDays: number | null; cappedNotes: string[] } {
    const cappedNotes: string[] = [];
    const requestedScore = input.minScore ?? STANDING_HARD_CAPS.defaultAutoApplyScore;
    let minScore = Math.max(0, Math.min(100, Math.round(requestedScore)));
    if (input.actionScope === 'auto_apply' && minScore < STANDING_HARD_CAPS.minAutoApplyScore) {
      minScore = STANDING_HARD_CAPS.minAutoApplyScore;
      cappedNotes.push(`minimum score raised to hard floor ${STANDING_HARD_CAPS.minAutoApplyScore}`);
    }

    const requestedCap = input.dailyCap ?? STANDING_HARD_CAPS.defaultDailyCap;
    let dailyCap = Math.max(1, Math.round(requestedCap));
    if (dailyCap > STANDING_HARD_CAPS.maxDailyCap) {
      dailyCap = STANDING_HARD_CAPS.maxDailyCap;
      cappedNotes.push(`daily cap clamped to hard limit ${STANDING_HARD_CAPS.maxDailyCap}/day`);
    }

    let durationDays: number | null =
      input.durationDays === undefined ? null : input.durationDays;
    if (durationDays !== null) {
      durationDays = Math.max(1, Math.round(durationDays));
      if (durationDays > STANDING_HARD_CAPS.maxDurationDays) {
        durationDays = STANDING_HARD_CAPS.maxDurationDays;
        cappedNotes.push(`duration clamped to hard limit ${STANDING_HARD_CAPS.maxDurationDays} days`);
      }
    }

    return { minScore, dailyCap, durationDays, cappedNotes };
  }

  buildStandingReadBackText(rule: {
    label: string;
    actionScope: StandingActionScope;
    minScore: number;
    roleFamilies: string[];
    allowedSites: string[];
    dailyCap: number;
    durationDays: number | null;
    cappedNotes?: string[];
  }): string {
    const scopeLabel =
      rule.actionScope === 'auto_apply'
        ? 'auto-apply'
        : rule.actionScope === 'auto_followup'
          ? 'auto-send recruiter follow-ups'
          : 'auto-prepare drafts';
    const roles =
      rule.roleFamilies.length > 0 ? rule.roleFamilies.join(', ') : 'all target roles';
    const sites =
      rule.allowedSites.length > 0 ? rule.allowedSites.join(', ') : 'allowed portals';
    const duration =
      rule.durationDays !== null ? `for ${rule.durationDays} days` : 'until you say stop';
    const caps =
      rule.cappedNotes && rule.cappedNotes.length > 0
        ? ` (Hard limits applied: ${rule.cappedNotes.join('; ')}.)`
        : '';
    return `Standing rule read-back: ${scopeLabel} for ${roles} scoring ${rule.minScore}+ on ${sites}, capped at ${rule.dailyCap}/day, ${duration}.${caps} Reply yes in your next message to turn this on.`;
  }

  proposeStandingInstruction(input: {
    threadKey: string;
    label: string;
    actionScope: StandingActionScope;
    minScore?: number;
    roleFamilies?: string[];
    allowedSites?: string[];
    dailyCap?: number;
    durationDays?: number | null;
    proposalMessageId: string;
  }): { instruction: StandingInstruction; cappedNotes: string[] } {
    if (!input.proposalMessageId.trim()) {
      throw new Error('proposalMessageId is required to propose a standing instruction');
    }
    const limits = this.clampStandingLimits({
      actionScope: input.actionScope,
      minScore: input.minScore,
      dailyCap: input.dailyCap,
      durationDays: input.durationDays,
    });
    const roleFamilies = (input.roleFamilies ?? []).map((r) => r.trim()).filter(Boolean);
    const allowedSites = (input.allowedSites ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const readBackText = this.buildStandingReadBackText({
      label: input.label,
      actionScope: input.actionScope,
      minScore: limits.minScore,
      roleFamilies,
      allowedSites,
      dailyCap: limits.dailyCap,
      durationDays: limits.durationDays,
      cappedNotes: limits.cappedNotes,
    });

    const id = `srule_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const now = new Date().toISOString();
    const expiresAt =
      limits.durationDays !== null
        ? new Date(Date.now() + limits.durationDays * 86_400_000).toISOString()
        : null;

    this.db
      .insert(standingInstructions)
      .values({
        id,
        threadKey: input.threadKey,
        label: input.label.trim() || `${input.actionScope} >= ${limits.minScore}`,
        actionScope: input.actionScope,
        minScore: limits.minScore,
        roleFamiliesJson: JSON.stringify(roleFamilies),
        allowedSitesJson: JSON.stringify(allowedSites),
        dailyCap: limits.dailyCap,
        durationDays: limits.durationDays,
        expiresAt,
        readBackText,
        status: 'pending_confirmation',
        proposalMessageId: input.proposalMessageId,
        confirmMessageId: null,
        createdAt: now,
        confirmedAt: null,
        revokedAt: null,
        revokedBy: null,
      })
      .run();

    const instruction = this.getStandingInstruction(id);
    if (!instruction) throw new Error('Failed to persist standing instruction proposal');
    return { instruction, cappedNotes: limits.cappedNotes };
  }

  confirmStandingInstruction(
    id: string,
    confirmMessageId: string,
  ): StandingInstruction | null {
    const existing = this.getStandingInstruction(id);
    if (!existing) return null;
    if (existing.status !== 'pending_confirmation') {
      throw new Error(`Standing instruction ${id} is ${existing.status}, not pending confirmation`);
    }
    if (!confirmMessageId.trim()) {
      throw new Error('confirmMessageId is required');
    }
    if (existing.proposalMessageId && existing.proposalMessageId === confirmMessageId) {
      throw new Error('Standing instruction requires a second, separate confirmation message');
    }
    const now = new Date().toISOString();
    const expiresAt =
      existing.durationDays !== null
        ? new Date(Date.now() + existing.durationDays * 86_400_000).toISOString()
        : null;

    this.db
      .update(standingInstructions)
      .set({
        status: 'active',
        confirmMessageId,
        confirmedAt: now,
        expiresAt,
      })
      .where(eq(standingInstructions.id, id))
      .run();

    return this.getStandingInstruction(id);
  }

  revokeStandingInstruction(
    id: string,
    revokedBy: 'user_chat' | 'dashboard' | 'system' = 'user_chat',
  ): StandingInstruction | null {
    const existing = this.getStandingInstruction(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .update(standingInstructions)
      .set({
        status: 'revoked',
        revokedAt: now,
        revokedBy,
      })
      .where(eq(standingInstructions.id, id))
      .run();
    return this.getStandingInstruction(id);
  }

  revokeAllActiveStandingInstructions(
    threadKey?: string,
    revokedBy: 'user_chat' | 'dashboard' = 'user_chat',
  ): number {
    const active = this.listStandingInstructions('active').filter(
      (r) => !threadKey || r.threadKey === threadKey,
    );
    const now = new Date().toISOString();
    for (const r of active) {
      this.db
        .update(standingInstructions)
        .set({ status: 'revoked', revokedAt: now, revokedBy })
        .where(eq(standingInstructions.id, r.id))
        .run();
    }
    return active.length;
  }

  updateStandingInstruction(
    id: string,
    patch: {
      minScore?: number;
      dailyCap?: number;
      allowedSites?: string[];
      durationDays?: number | null;
    },
  ): StandingInstruction | null {
    const existing = this.getStandingInstruction(id);
    if (!existing) return null;
    const limits = this.clampStandingLimits({
      actionScope: existing.actionScope,
      minScore: patch.minScore ?? existing.minScore,
      dailyCap: patch.dailyCap ?? existing.dailyCap,
      durationDays:
        patch.durationDays !== undefined ? patch.durationDays : existing.durationDays,
    });
    const allowedSites =
      patch.allowedSites !== undefined
        ? patch.allowedSites.map((s) => s.trim().toLowerCase()).filter(Boolean)
        : existing.allowedSites;
    const expiresAt =
      limits.durationDays !== null
        ? new Date(Date.now() + limits.durationDays * 86_400_000).toISOString()
        : null;
    const readBackText = this.buildStandingReadBackText({
      label: existing.label,
      actionScope: existing.actionScope,
      minScore: limits.minScore,
      roleFamilies: existing.roleFamilies,
      allowedSites,
      dailyCap: limits.dailyCap,
      durationDays: limits.durationDays,
      cappedNotes: limits.cappedNotes,
    });

    this.db
      .update(standingInstructions)
      .set({
        minScore: limits.minScore,
        dailyCap: limits.dailyCap,
        allowedSitesJson: JSON.stringify(allowedSites),
        durationDays: limits.durationDays,
        expiresAt,
        readBackText,
      })
      .where(eq(standingInstructions.id, id))
      .run();

    return this.getStandingInstruction(id);
  }

  expireStaleStandingInstructions(nowMs = Date.now()): number {
    const rows = this.db
      .select()
      .from(standingInstructions)
      .where(eq(standingInstructions.status, 'active'))
      .all();
    let count = 0;
    for (const r of rows) {
      if (r.expiresAt && Date.parse(r.expiresAt) <= nowMs) {
        this.db
          .update(standingInstructions)
          .set({ status: 'expired' })
          .where(eq(standingInstructions.id, r.id))
          .run();
        count += 1;
      }
    }
    return count;
  }

  getStandingInstruction(id: string): StandingInstruction | null {
    const row = this.db
      .select()
      .from(standingInstructions)
      .where(eq(standingInstructions.id, id))
      .get();
    return row ? this.mapStandingInstruction(row) : null;
  }

  listStandingInstructions(status?: StandingStatus): StandingInstruction[] {
    this.expireStaleStandingInstructions();
    const rows = status
      ? this.db
          .select()
          .from(standingInstructions)
          .where(eq(standingInstructions.status, status))
          .orderBy(desc(standingInstructions.createdAt))
          .all()
      : this.db
          .select()
          .from(standingInstructions)
          .orderBy(desc(standingInstructions.createdAt))
          .all();
    return rows.map((r) => this.mapStandingInstruction(r));
  }

  private mapStandingInstruction(
    r: typeof standingInstructions.$inferSelect,
  ): StandingInstruction {
    return {
      id: r.id,
      threadKey: r.threadKey,
      label: r.label,
      actionScope: r.actionScope as StandingActionScope,
      minScore: r.minScore,
      roleFamilies: JSON.parse(r.roleFamiliesJson || '[]') as string[],
      allowedSites: JSON.parse(r.allowedSitesJson || '[]') as string[],
      dailyCap: r.dailyCap,
      durationDays: r.durationDays ?? null,
      expiresAt: r.expiresAt ?? null,
      readBackText: r.readBackText,
      status: r.status as StandingStatus,
      proposalMessageId: r.proposalMessageId ?? null,
      confirmMessageId: r.confirmMessageId ?? null,
      createdAt: r.createdAt,
      confirmedAt: r.confirmedAt ?? null,
      revokedAt: r.revokedAt ?? null,
      revokedBy: r.revokedBy ?? null,
    };
  }
}
