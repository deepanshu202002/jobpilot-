import crypto from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import type {
  AgentMemoryKind,
  AgentMemoryRecord,
  AgentNotificationRecord,
  AgentNotificationType,
  AgentServiceTokenRecord,
  AgentTaskBudget,
  AgentTaskKind,
  AgentTaskRecord,
  AgentTaskStatus,
  AgentTaskUsage,
  AgentTokenScope,
  ScheduledAgentTaskRecord,
  ScheduledTaskKind,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import {
  agentIdempotency,
  agentMemory,
  agentNotifications,
  agentServiceTokens,
  agentTasks,
  scheduledAgentTasks,
} from '../schema.js';

export function hashAgentSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function stableJsonHash(value: unknown): string {
  const sort = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sort);
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(node as Record<string, unknown>).sort()) {
        out[key] = sort((node as Record<string, unknown>)[key]);
      }
      return out;
    }
    return node;
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(sort(value)))
    .digest('hex');
}

export class AgentRepository {
  constructor(private readonly db: JobpilotDb) { }

  // -------------------- Scoped Service Tokens --------------------

  createToken(input: {
    label: string;
    scopes: readonly AgentTokenScope[];
    allowedIps?: readonly string[];
    expiresInDays?: number;
  }): { record: AgentServiceTokenRecord; plaintextToken: string } {
    const id = crypto.randomUUID();
    const plaintextToken = `jpa_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = hashAgentSecret(plaintextToken);
    const createdAt = new Date().toISOString();
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
      : null;

    this.db
      .insert(agentServiceTokens)
      .values({
        id,
        label: input.label.trim(),
        tokenHash,
        scopesJson: JSON.stringify(Array.from(new Set(input.scopes))),
        allowedIpsJson: JSON.stringify(input.allowedIps ?? []),
        revokedAt: null,
        expiresAt,
        lastUsedAt: null,
        createdAt,
      })
      .run();

    const record = this.getTokenById(id);
    if (!record) throw new Error('Failed to create agent service token');
    return { record, plaintextToken };
  }

  getTokenById(id: string): AgentServiceTokenRecord | null {
    const row = this.db
      .select()
      .from(agentServiceTokens)
      .where(eq(agentServiceTokens.id, id))
      .get();
    return row ? this.mapToken(row) : null;
  }

  listTokens(): AgentServiceTokenRecord[] {
    return this.db
      .select()
      .from(agentServiceTokens)
      .orderBy(desc(agentServiceTokens.createdAt))
      .all()
      .map((r) => this.mapToken(r));
  }

  verifyToken(plaintextToken: string): AgentServiceTokenRecord | null {
    const trimmed = plaintextToken.trim();
    if (!trimmed) return null;
    const candidateHash = hashAgentSecret(trimmed);
    const row = this.db
      .select()
      .from(agentServiceTokens)
      .where(eq(agentServiceTokens.tokenHash, candidateHash))
      .get();
    if (!row) return null;

    const a = Buffer.from(row.tokenHash, 'hex');
    const b = Buffer.from(candidateHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    if (row.revokedAt) return null;
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return null;

    this.db
      .update(agentServiceTokens)
      .set({ lastUsedAt: new Date().toISOString() })
      .where(eq(agentServiceTokens.id, row.id))
      .run();

    return this.mapToken(row);
  }

  revokeToken(id: string): boolean {
    const res = this.db
      .update(agentServiceTokens)
      .set({ revokedAt: new Date().toISOString() })
      .where(and(eq(agentServiceTokens.id, id), isNull(agentServiceTokens.revokedAt)))
      .run();
    return res.changes > 0;
  }

  private mapToken(row: typeof agentServiceTokens.$inferSelect): AgentServiceTokenRecord {
    return {
      id: row.id,
      label: row.label,
      scopes: JSON.parse(row.scopesJson || '[]') as AgentTokenScope[],
      allowedIps: JSON.parse(row.allowedIpsJson || '[]') as string[],
      revokedAt: row.revokedAt ?? null,
      expiresAt: row.expiresAt ?? null,
      lastUsedAt: row.lastUsedAt ?? null,
      createdAt: row.createdAt,
    };
  }

  // -------------------- Idempotency Keys --------------------

  beginIdempotent(
    idempotencyKey: string,
    actionName: string,
    requestHash: string,
    ttlMs = 24 * 3600_000,
  ):
    | { outcome: 'acquired' }
    | { outcome: 'duplicate_completed'; response: unknown }
    | { outcome: 'in_progress' }
    | { outcome: 'hash_mismatch' } {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    return this.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(agentIdempotency)
        .where(eq(agentIdempotency.idempotencyKey, idempotencyKey))
        .get();

      if (existing) {
        if (new Date(existing.expiresAt).getTime() <= now.getTime()) {
          tx.delete(agentIdempotency)
            .where(eq(agentIdempotency.idempotencyKey, idempotencyKey))
            .run();
        } else if (existing.actionName !== actionName || existing.requestHash !== requestHash) {
          return { outcome: 'hash_mismatch' as const };
        } else if (existing.status === 'completed') {
          return {
            outcome: 'duplicate_completed' as const,
            response: existing.responseJson ? (JSON.parse(existing.responseJson) as unknown) : {},
          };
        } else {
          return { outcome: 'in_progress' as const };
        }
      }

      tx.insert(agentIdempotency)
        .values({
          idempotencyKey,
          actionName,
          requestHash,
          status: 'pending',
          responseJson: null,
          createdAt: nowIso,
          expiresAt,
        })
        .run();

      return { outcome: 'acquired' as const };
    });
  }

  completeIdempotent(idempotencyKey: string, response: unknown): void {
    this.db
      .update(agentIdempotency)
      .set({
        status: 'completed',
        responseJson: JSON.stringify(response),
      })
      .where(eq(agentIdempotency.idempotencyKey, idempotencyKey))
      .run();
  }

  abortIdempotent(idempotencyKey: string): void {
    this.db
      .delete(agentIdempotency)
      .where(
        and(
          eq(agentIdempotency.idempotencyKey, idempotencyKey),
          eq(agentIdempotency.status, 'pending'),
        ),
      )
      .run();
  }

  // -------------------- Async Agent Tasks --------------------

  createTask(input: {
    kind: AgentTaskKind;
    status?: AgentTaskStatus;
    runId?: string | null;
    jobId?: string | null;
    idempotencyKey?: string | null;
    goalText?: string | null;
    conversationKey?: string | null;
    stepIndex?: number;
    cursor?: Record<string, unknown> | null;
    blockedReason?: string | null;
    budget?: AgentTaskBudget | null;
    usage?: AgentTaskUsage | null;
    progress?: Record<string, unknown>;
  }): AgentTaskRecord {
    const id = `tsk_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    const initialUsage: AgentTaskUsage = input.usage ?? {
      toolCalls: 0,
      tokens: 0,
      wallMs: 0,
      resumes: 0,
    };
    this.db
      .insert(agentTasks)
      .values({
        id,
        kind: input.kind,
        status: input.status ?? 'queued',
        runId: input.runId ?? null,
        jobId: input.jobId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        goalText: input.goalText ?? null,
        conversationKey: input.conversationKey ?? null,
        stepIndex: input.stepIndex ?? 0,
        cursorJson: input.cursor ? JSON.stringify(input.cursor) : null,
        blockedReason: input.blockedReason ?? null,
        checkpointedAt: input.stepIndex !== undefined || input.cursor ? now : null,
        budgetJson: input.budget ? JSON.stringify(input.budget) : null,
        usageJson: JSON.stringify(initialUsage),
        progressJson: JSON.stringify(input.progress ?? {}),
        resultSummaryJson: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      })
      .run();
    const created = this.getTask(id);
    if (!created) throw new Error('Failed to create agent task');
    return created;
  }

  getTask(id: string): AgentTaskRecord | null {
    const row = this.db.select().from(agentTasks).where(eq(agentTasks.id, id)).get();
    return row ? this.mapTask(row) : null;
  }

  getTaskByRunId(runId: string): AgentTaskRecord | null {
    const row = this.db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.runId, runId))
      .orderBy(desc(agentTasks.createdAt))
      .limit(1)
      .get();
    return row ? this.mapTask(row) : null;
  }

  listResumableTasks(limit = 25): AgentTaskRecord[] {
    const rows = this.db
      .select()
      .from(agentTasks)
      .where(
        inArray(agentTasks.status, [
          'queued',
          'running',
          'paused',
          'session_needed',
          'budget_exhausted',
        ]),
      )
      .orderBy(desc(agentTasks.updatedAt))
      .limit(Math.max(1, Math.min(100, limit)))
      .all();
    return rows.map((r) => this.mapTask(r));
  }

  updateTask(
    id: string,
    patch: {
      status?: AgentTaskStatus;
      runId?: string | null;
      goalText?: string | null;
      conversationKey?: string | null;
      stepIndex?: number;
      cursor?: Record<string, unknown> | null;
      blockedReason?: string | null;
      checkpointedAt?: string | null;
      budget?: AgentTaskBudget | null;
      usage?: AgentTaskUsage | null;
      progress?: Record<string, unknown>;
      resultSummary?: Record<string, unknown> | null;
      error?: string | null;
      finishedAt?: string | null;
    },
  ): AgentTaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    this.db
      .update(agentTasks)
      .set({
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.runId !== undefined ? { runId: patch.runId } : {}),
        ...(patch.goalText !== undefined ? { goalText: patch.goalText } : {}),
        ...(patch.conversationKey !== undefined ? { conversationKey: patch.conversationKey } : {}),
        ...(patch.stepIndex !== undefined ? { stepIndex: patch.stepIndex } : {}),
        ...(patch.cursor !== undefined
          ? { cursorJson: patch.cursor ? JSON.stringify(patch.cursor) : null }
          : {}),
        ...(patch.blockedReason !== undefined ? { blockedReason: patch.blockedReason } : {}),
        ...(patch.checkpointedAt !== undefined ? { checkpointedAt: patch.checkpointedAt } : {}),
        ...(patch.budget !== undefined
          ? { budgetJson: patch.budget ? JSON.stringify(patch.budget) : null }
          : {}),
        ...(patch.usage !== undefined
          ? { usageJson: patch.usage ? JSON.stringify(patch.usage) : null }
          : {}),
        ...(patch.progress !== undefined ? { progressJson: JSON.stringify(patch.progress) } : {}),
        ...(patch.resultSummary !== undefined
          ? {
            resultSummaryJson: patch.resultSummary ? JSON.stringify(patch.resultSummary) : null,
          }
          : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(agentTasks.id, id))
      .run();
    return this.getTask(id);
  }

  checkpointTask(
    id: string,
    checkpoint: {
      stepIndex?: number;
      cursor?: Record<string, unknown> | null;
      blockedReason?: string | null;
      status?: AgentTaskStatus;
      progress?: Record<string, unknown>;
      usageDelta?: Partial<AgentTaskUsage>;
    },
  ): AgentTaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const prevUsage = existing.usage ?? { toolCalls: 0, tokens: 0, wallMs: 0, resumes: 0 };
    const nextUsage: AgentTaskUsage = {
      toolCalls: prevUsage.toolCalls + Math.max(0, checkpoint.usageDelta?.toolCalls ?? 0),
      tokens: prevUsage.tokens + Math.max(0, checkpoint.usageDelta?.tokens ?? 0),
      wallMs: prevUsage.wallMs + Math.max(0, checkpoint.usageDelta?.wallMs ?? 0),
      resumes: prevUsage.resumes + Math.max(0, checkpoint.usageDelta?.resumes ?? 0),
    };
    const nextProgress = checkpoint.progress
      ? { ...existing.progress, ...checkpoint.progress }
      : existing.progress;

    return this.updateTask(id, {
      ...(checkpoint.status !== undefined ? { status: checkpoint.status } : {}),
      ...(checkpoint.stepIndex !== undefined ? { stepIndex: checkpoint.stepIndex } : {}),
      ...(checkpoint.cursor !== undefined ? { cursor: checkpoint.cursor } : {}),
      ...(checkpoint.blockedReason !== undefined
        ? { blockedReason: checkpoint.blockedReason }
        : {}),
      progress: nextProgress,
      usage: nextUsage,
      checkpointedAt: now,
    });
  }

  pauseTask(
    id: string,
    blockedReason: string,
    options?: {
      status?: 'paused' | 'session_needed' | 'budget_exhausted';
      stepIndex?: number;
      cursor?: Record<string, unknown> | null;
      usageDelta?: Partial<AgentTaskUsage>;
    },
  ): AgentTaskRecord | null {
    return this.checkpointTask(id, {
      status: options?.status ?? 'paused',
      blockedReason,
      ...(options?.stepIndex !== undefined ? { stepIndex: options.stepIndex } : {}),
      ...(options?.cursor !== undefined ? { cursor: options.cursor } : {}),
      ...(options?.usageDelta ? { usageDelta: options.usageDelta } : {}),
    });
  }

  resumeTask(id: string, nextStatus: 'queued' | 'running' = 'queued'): AgentTaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    if (
      existing.status === 'completed' ||
      existing.status === 'cancelled' ||
      existing.status === 'failed'
    ) {
      return existing;
    }
    const prevUsage = existing.usage ?? { toolCalls: 0, tokens: 0, wallMs: 0, resumes: 0 };
    return this.updateTask(id, {
      status: nextStatus,
      blockedReason: null,
      usage: { ...prevUsage, resumes: prevUsage.resumes + 1 },
      checkpointedAt: new Date().toISOString(),
    });
  }

  private mapTask(row: typeof agentTasks.$inferSelect): AgentTaskRecord {
    return {
      id: row.id,
      kind: row.kind as AgentTaskKind,
      status: row.status as AgentTaskStatus,
      runId: row.runId ?? null,
      jobId: row.jobId ?? null,
      idempotencyKey: row.idempotencyKey ?? null,
      goalText: row.goalText ?? null,
      conversationKey: row.conversationKey ?? null,
      stepIndex: Number(row.stepIndex ?? 0),
      cursor: row.cursorJson ? (JSON.parse(row.cursorJson) as Record<string, unknown>) : null,
      blockedReason: row.blockedReason ?? null,
      checkpointedAt: row.checkpointedAt ?? null,
      budget: row.budgetJson ? (JSON.parse(row.budgetJson) as AgentTaskBudget) : null,
      usage: row.usageJson
        ? (JSON.parse(row.usageJson) as AgentTaskUsage)
        : { toolCalls: 0, tokens: 0, wallMs: 0, resumes: 0 },
      progress: JSON.parse(row.progressJson || '{}') as Record<string, unknown>,
      resultSummary: row.resultSummaryJson
        ? (JSON.parse(row.resultSummaryJson) as Record<string, unknown>)
        : null,
      error: row.error ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      finishedAt: row.finishedAt ?? null,
    };
  }

  // -------------------- Proactive Notification Outbox --------------------

  enqueueNotification(input: {
    eventType: AgentNotificationType;
    dedupeKey: string;
    verbatimText: string;
    metadata?: Record<string, unknown>;
  }): { notification: AgentNotificationRecord; created: boolean } {
    const existing = this.db
      .select()
      .from(agentNotifications)
      .where(eq(agentNotifications.dedupeKey, input.dedupeKey))
      .get();
    if (existing) {
      return { notification: this.mapNotification(existing), created: false };
    }

    const id = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db
      .insert(agentNotifications)
      .values({
        id,
        eventType: input.eventType,
        dedupeKey: input.dedupeKey,
        verbatimText: input.verbatimText,
        metadataJson: JSON.stringify(input.metadata ?? {}),
        status: 'pending',
        attempts: 0,
        nextAttemptAt: now,
        deliveredAt: null,
        createdAt: now,
      })
      .run();

    const row = this.db
      .select()
      .from(agentNotifications)
      .where(eq(agentNotifications.id, id))
      .get();
    if (!row) throw new Error('Failed to enqueue notification');
    return { notification: this.mapNotification(row), created: true };
  }

  countDeliveredNotificationsSince(
    sinceIso: string,
    options?: { eventTypes?: readonly AgentNotificationType[] },
  ): number {
    const conds = [
      eq(agentNotifications.status, 'delivered'),
      gte(agentNotifications.deliveredAt, sinceIso),
    ];
    if (options?.eventTypes && options.eventTypes.length > 0) {
      conds.push(inArray(agentNotifications.eventType, [...options.eventTypes]));
    }
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentNotifications)
      .where(and(...conds))
      .get();
    return Number(row?.count ?? 0);
  }

  listDueNotifications(
    limit = 10,
    nowIso = new Date().toISOString(),
    options?: { excludeEventTypes?: readonly AgentNotificationType[] },
  ): AgentNotificationRecord[] {
    const conds = [
      or(
        eq(agentNotifications.status, 'pending'),
        eq(agentNotifications.status, 'rate_limited'),
      ),
      or(
        isNull(agentNotifications.nextAttemptAt),
        lte(agentNotifications.nextAttemptAt, nowIso),
      ),
    ];
    if (options?.excludeEventTypes && options.excludeEventTypes.length > 0) {
      conds.push(notInArray(agentNotifications.eventType, [...options.excludeEventTypes]));
    }
    const rows = this.db
      .select()
      .from(agentNotifications)
      .where(and(...conds))
      .orderBy(agentNotifications.createdAt)
      .limit(limit)
      .all();
    return rows.map((r) => this.mapNotification(r));
  }

  markNotificationsDelivered(ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const now = new Date().toISOString();
    let count = 0;
    this.db.transaction((tx) => {
      for (const id of ids) {
        const res = tx
          .update(agentNotifications)
          .set({ status: 'delivered', deliveredAt: now })
          .where(eq(agentNotifications.id, id))
          .run();
        count += res.changes;
      }
    });
    return count;
  }

  markNotificationRetry(id: string, nextAttemptIso: string, rateLimited = false): void {
    const existing = this.db
      .select()
      .from(agentNotifications)
      .where(eq(agentNotifications.id, id))
      .get();
    if (!existing) return;
    this.db
      .update(agentNotifications)
      .set({
        status: rateLimited ? 'rate_limited' : 'pending',
        attempts: existing.attempts + 1,
        nextAttemptAt: nextAttemptIso,
      })
      .where(eq(agentNotifications.id, id))
      .run();
  }

  // -------------------- Curated Preference & Episode Memory --------------------

  remember(input: {
    kind: AgentMemoryKind;
    memoryKey: string;
    summary: string;
    source?: 'user' | 'agent_observed' | 'untrusted_external';
    untrusted?: boolean;
  }): AgentMemoryRecord {
    const cleanKey = input.memoryKey.trim().slice(0, 120);
    const untrusted = Boolean(input.untrusted || input.source === 'untrusted_external');
    const source = untrusted ? 'untrusted_external' : (input.source ?? 'user');
    const cleanSummary = input.summary
      .replace(/<\/?untrusted\b[^>]*>/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1200);
    const now = new Date().toISOString();
    const id = `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

    this.db
      .insert(agentMemory)
      .values({
        id,
        kind: input.kind,
        memoryKey: cleanKey,
        summary: cleanSummary,
        source,
        untrusted: untrusted ? 1 : 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [agentMemory.kind, agentMemory.memoryKey],
        set: {
          summary: cleanSummary,
          source,
          untrusted: untrusted ? 1 : 0,
          updatedAt: now,
        },
      })
      .run();

    const saved = this.db
      .select()
      .from(agentMemory)
      .where(and(eq(agentMemory.kind, input.kind), eq(agentMemory.memoryKey, cleanKey)))
      .get();
    if (!saved) throw new Error('Failed to store agent memory');
    return this.mapMemory(saved);
  }

  listMemory(kind?: AgentMemoryKind, limit = 50): AgentMemoryRecord[] {
    const capped = Math.max(1, Math.min(200, limit));
    const rows = kind
      ? this.db
          .select()
          .from(agentMemory)
          .where(eq(agentMemory.kind, kind))
          .orderBy(desc(agentMemory.updatedAt))
          .limit(capped)
          .all()
      : this.db
          .select()
          .from(agentMemory)
          .orderBy(desc(agentMemory.updatedAt))
          .limit(capped)
          .all();
    return rows.map((r) => this.mapMemory(r));
  }

  searchMemory(query: string, kinds?: readonly AgentMemoryKind[], limit = 20): AgentMemoryRecord[] {
    const needle = query.trim().toLowerCase();
    const all = this.listMemory(undefined, 200).filter(
      (m) => !kinds || kinds.length === 0 || kinds.includes(m.kind),
    );
    if (!needle) return all.slice(0, limit);
    const terms = needle.split(/\s+/).filter(Boolean);
    return all
      .filter((m) => {
        const hay = `${m.kind} ${m.memoryKey} ${m.summary}`.toLowerCase();
        return terms.some((t) => hay.includes(t));
      })
      .slice(0, Math.max(1, Math.min(100, limit)));
  }

  deleteMemory(kind: AgentMemoryKind, memoryKey: string): boolean {
    const res = this.db
      .delete(agentMemory)
      .where(and(eq(agentMemory.kind, kind), eq(agentMemory.memoryKey, memoryKey)))
      .run();
    return res.changes > 0;
  }

  buildMemoryDigest(maxChars = 2400): string {
    const clipBlock = (lines: string[], cap: number): string => {
      let out = '';
      for (const l of lines) {
        if (!out && l.length > cap) {
          return `${l.slice(0, Math.max(0, cap - 3))}...`;
        }
        if ((out + l + '\n').length > cap) break;
        out += `${l}\n`;
      }
      return out.trimEnd();
    };

    const all = this.listMemory(undefined, 150);
    const formatLine = (m: AgentMemoryRecord) =>
      `- [${m.kind}:${m.memoryKey}${m.untrusted ? ' (untrusted-source)' : ''}] ${m.summary}`;

    const prefs = all.filter((m) => m.kind === 'preference' || m.kind === 'style_note').map(formatLine);
    const learnings = all.filter((m) => m.kind === 'outreach_learning').map(formatLine);
    const episodes = all
      .filter((m) => m.kind === 'task_episode' || m.kind === 'company_note')
      .map(formatLine);

    const sections: string[] = [];
    const prefText = clipBlock(prefs, Math.floor(maxChars * 0.6));
    if (prefText) sections.push(`Preferences & Style:\n${prefText}`);
    const learnText = clipBlock(learnings, Math.floor(maxChars * 0.25));
    if (learnText) sections.push(`Search & Outreach Learnings:\n${learnText}`);
    const epText = clipBlock(episodes, Math.floor(maxChars * 0.15));
    if (epText) sections.push(`Recent Episodes & Notes:\n${epText}`);
    return sections.join('\n\n').slice(0, maxChars);
  }

  // -------------------- Persistent Proactive Schedules --------------------

  createSchedule(input: {
    name: string;
    kind?: ScheduledTaskKind;
    prompt: string;
    cron?: string | null;
    tz?: string;
    nextRunAt?: string | null;
    oneShot?: boolean;
    enabled?: boolean;
    quietStartHour?: number | null;
    quietEndHour?: number | null;
  }): ScheduledAgentTaskRecord {
    const id = `sch_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const now = new Date().toISOString();
    const oneShot = input.oneShot ?? (!input.cron);
    this.db
      .insert(scheduledAgentTasks)
      .values({
        id,
        name: input.name.trim().slice(0, 160),
        kind: input.kind ?? 'custom',
        prompt: input.prompt.trim().slice(0, 2000),
        cron: input.cron ?? null,
        tz: input.tz ?? 'UTC',
        nextRunAt: input.nextRunAt ?? null,
        lastRunAt: null,
        enabled: input.enabled === false ? 0 : 1,
        oneShot: oneShot ? 1 : 0,
        quietStartHour: input.quietStartHour ?? null,
        quietEndHour: input.quietEndHour ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const created = this.getSchedule(id);
    if (!created) throw new Error('Failed to create scheduled agent task');
    return created;
  }

  getSchedule(id: string): ScheduledAgentTaskRecord | null {
    const row = this.db
      .select()
      .from(scheduledAgentTasks)
      .where(eq(scheduledAgentTasks.id, id))
      .get();
    return row ? this.mapSchedule(row) : null;
  }

  listSchedules(): ScheduledAgentTaskRecord[] {
    return this.db
      .select()
      .from(scheduledAgentTasks)
      .orderBy(desc(scheduledAgentTasks.createdAt))
      .all()
      .map((r) => this.mapSchedule(r));
  }

  listDueSchedules(nowIso = new Date().toISOString()): ScheduledAgentTaskRecord[] {
    return this.db
      .select()
      .from(scheduledAgentTasks)
      .where(and(eq(scheduledAgentTasks.enabled, 1), lte(scheduledAgentTasks.nextRunAt, nowIso)))
      .orderBy(scheduledAgentTasks.nextRunAt)
      .all()
      .map((r) => this.mapSchedule(r));
  }

  markScheduleRan(
    id: string,
    ranAtIso: string,
    nextRunAtIso: string | null,
    disableOneShot = true,
  ): ScheduledAgentTaskRecord | null {
    const existing = this.getSchedule(id);
    if (!existing) return null;
    const stillEnabled = existing.oneShot && disableOneShot ? 0 : existing.enabled ? 1 : 0;
    this.db
      .update(scheduledAgentTasks)
      .set({
        lastRunAt: ranAtIso,
        nextRunAt: existing.oneShot && disableOneShot ? null : nextRunAtIso,
        enabled: stillEnabled,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(scheduledAgentTasks.id, id))
      .run();
    return this.getSchedule(id);
  }

  deferScheduleNextRun(id: string, nextRunAtIso: string): void {
    this.db
      .update(scheduledAgentTasks)
      .set({
        nextRunAt: nextRunAtIso,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(scheduledAgentTasks.id, id))
      .run();
  }

  deleteSchedule(id: string): boolean {
    const res = this.db
      .delete(scheduledAgentTasks)
      .where(eq(scheduledAgentTasks.id, id))
      .run();
    return res.changes > 0;
  }

  private mapSchedule(row: typeof scheduledAgentTasks.$inferSelect): ScheduledAgentTaskRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as ScheduledTaskKind,
      prompt: row.prompt,
      cron: row.cron ?? null,
      tz: row.tz,
      nextRunAt: row.nextRunAt ?? null,
      lastRunAt: row.lastRunAt ?? null,
      enabled: Boolean(row.enabled),
      oneShot: Boolean(row.oneShot),
      quietStartHour: row.quietStartHour ?? null,
      quietEndHour: row.quietEndHour ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapMemory(row: typeof agentMemory.$inferSelect): AgentMemoryRecord {
    return {
      id: row.id,
      kind: row.kind as AgentMemoryKind,
      memoryKey: row.memoryKey,
      summary: row.summary,
      source: row.source as AgentMemoryRecord['source'],
      untrusted: Boolean(row.untrusted),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapNotification(row: typeof agentNotifications.$inferSelect): AgentNotificationRecord {
    return {
      id: row.id,
      eventType: row.eventType as AgentNotificationType,
      dedupeKey: row.dedupeKey,
      verbatimText: row.verbatimText,
      metadata: JSON.parse(row.metadataJson || '{}') as Record<string, unknown>,
      status: row.status as AgentNotificationRecord['status'],
      attempts: row.attempts,
      nextAttemptAt: row.nextAttemptAt ?? null,
      deliveredAt: row.deliveredAt ?? null,
      createdAt: row.createdAt,
    };
  }
}
