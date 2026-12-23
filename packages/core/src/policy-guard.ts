import crypto from 'node:crypto';
import {
  type PermissionCapability,
  type PermissionGrant,
  PolicyViolationError,
  type TrustAction,
  type TrustProfile,
  UNTRUSTED_DATA_END,
  UNTRUSTED_DATA_START,
} from '@jobpilot/shared';

const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^0\./,
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
];

export interface PacingLimits {
  minThinkTimeMs: number;
  maxThinkTimeMs: number;
  minScrollPauseMs: number;
  maxScrollPauseMs: number;
  minClickThinkMs: number;
  maxClickThinkMs: number;
  minReadTimeMs: number;
  maxSessionDurationMs: number;
  maxPagesPerSession: number;
  maxScrollGesturesPerPage: number;
  cooldownMinutes: number;
  dailyMaxPages: number;
  dailyMaxJobViews: number;
  dailyMaxBrowsingMinutes: number;
  slowModeMultiplier: number;
}

export const PACING_HARD_FLOORS = {
  minThinkTimeMs: 1_000,
  minScrollPauseMs: 900,
  minClickThinkMs: 1_000,
  minReadTimeMs: 1_200,
  minCooldownMinutes: 20,
  minSlowModeMultiplier: 1,
} as const;

export const SITE_DAILY_HARD_CAPS: Record<
  string,
  { maxPages: number; maxJobViews: number; maxBrowsingMinutes: number; maxSessionMinutes: number }
> = {
  linkedin: { maxPages: 10, maxJobViews: 25, maxBrowsingMinutes: 30, maxSessionMinutes: 12 },
  naukri: { maxPages: 15, maxJobViews: 40, maxBrowsingMinutes: 40, maxSessionMinutes: 15 },
  cuttshort: { maxPages: 20, maxJobViews: 60, maxBrowsingMinutes: 50, maxSessionMinutes: 15 },
  default: { maxPages: 30, maxJobViews: 80, maxBrowsingMinutes: 60, maxSessionMinutes: 15 },
};

const BLOCKED_SITE_PATHS: Record<string, RegExp[]> = {
  linkedin: [
    /^\/feed/i,
    /^\/in\//i,
    /^\/messaging/i,
    /^\/mynetwork/i,
    /^\/notifications/i,
    /^\/company\//i,
    /^\/learning/i,
  ],
  naukri: [/^\/mnjuser/i, /^\/mynaukri/i, /^\/inbox/i, /^\/profile/i],
  cuttshort: [/^\/profile/i, /^\/messages/i, /^\/network/i, /^\/chat/i],
};

export interface PolicyGuardOptions {
  allowLocalhostForTests?: boolean;
}

export const DEFAULT_EMAIL_SEND_WINDOWS_IST = [
  { startHour: 10, endHour: 11 },
  { startHour: 16, endHour: 17 },
] as const;

export function getHourInTimeZone(date: Date, timeZone = 'Asia/Kolkata'): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    hour12: false,
    timeZone,
  }).formatToParts(date);
  const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '0';
  const parsed = Number(hourPart);
  return parsed === 24 ? 0 : parsed;
}

export function isInQuietHours(
  date: Date = new Date(),
  timeZone = 'Asia/Kolkata',
  eventType?: string,
): boolean {
  if (
    eventType === 'interview_invite' ||
    eventType === 'otp_blocker' ||
    eventType === 'expiring_blocker'
  ) {
    return false;
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
    timeZone,
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const mins = (h === 24 ? 0 : h) * 60 + m;
  // Quiet hours: 23:30 (1410) to 08:00 (480)
  return mins >= 23 * 60 + 30 || mins < 8 * 60;
}

export function hashExactText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export class PolicyGuard {
  private readonly toolTimestamps = new Map<string, number[]>();
  private readonly allowLocalhostForTests: boolean;

  constructor(options: PolicyGuardOptions = {}) {
    this.allowLocalhostForTests = options.allowLocalhostForTests ?? false;
  }

  assertAllowedJobUrl(rawUrl: string, siteId: string, allowedHosts?: readonly string[]): URL {
    const parsed = this.assertAllowedUrl(rawUrl, allowedHosts);
    const blocked = BLOCKED_SITE_PATHS[siteId.toLowerCase()];
    if (blocked && blocked.some((re) => re.test(parsed.pathname))) {
      throw new PolicyViolationError(
        `Blocked non-job ${siteId} path "${parsed.pathname}" (only job lists and job details are allowed)`,
        { siteId, pathname: parsed.pathname },
      );
    }
    if (siteId.toLowerCase() === 'linkedin' && !parsed.pathname.startsWith('/jobs')) {
      throw new PolicyViolationError(
        `LinkedIn browsing is restricted strictly to /jobs/* URLs (blocked ${parsed.pathname})`,
        { siteId, pathname: parsed.pathname },
      );
    }
    return parsed;
  }

  enforcePacingLimits(siteId: string, requested: Partial<PacingLimits>): PacingLimits {
    const caps = SITE_DAILY_HARD_CAPS[siteId.toLowerCase()] ?? SITE_DAILY_HARD_CAPS.default!;
    const mult = Math.max(
      PACING_HARD_FLOORS.minSlowModeMultiplier,
      Number.isFinite(requested.slowModeMultiplier) ? (requested.slowModeMultiplier ?? 1) : 1,
    );
    const minThink = Math.max(PACING_HARD_FLOORS.minThinkTimeMs, requested.minThinkTimeMs ?? 1_200);
    const minScroll = Math.max(
      PACING_HARD_FLOORS.minScrollPauseMs,
      requested.minScrollPauseMs ?? 1_100,
    );
    const minClick = Math.max(
      PACING_HARD_FLOORS.minClickThinkMs,
      requested.minClickThinkMs ?? 1_200,
    );

    return {
      minThinkTimeMs: minThink,
      maxThinkTimeMs: Math.max(minThink + 500, requested.maxThinkTimeMs ?? 4_000),
      minScrollPauseMs: minScroll,
      maxScrollPauseMs: Math.max(minScroll + 600, requested.maxScrollPauseMs ?? 3_200),
      minClickThinkMs: minClick,
      maxClickThinkMs: Math.max(minClick + 500, requested.maxClickThinkMs ?? 3_800),
      minReadTimeMs: Math.max(PACING_HARD_FLOORS.minReadTimeMs, requested.minReadTimeMs ?? 1_500),
      maxSessionDurationMs: Math.min(
        caps.maxSessionMinutes * 60_000,
        Math.max(60_000, requested.maxSessionDurationMs ?? caps.maxSessionMinutes * 60_000),
      ),
      maxPagesPerSession: Math.min(caps.maxPages, Math.max(1, requested.maxPagesPerSession ?? 3)),
      maxScrollGesturesPerPage: Math.min(40, Math.max(1, requested.maxScrollGesturesPerPage ?? 12)),
      cooldownMinutes: Math.max(
        PACING_HARD_FLOORS.minCooldownMinutes,
        requested.cooldownMinutes ?? 30,
      ),
      dailyMaxPages: Math.min(caps.maxPages, Math.max(1, requested.dailyMaxPages ?? caps.maxPages)),
      dailyMaxJobViews: Math.min(
        caps.maxJobViews,
        Math.max(1, requested.dailyMaxJobViews ?? caps.maxJobViews),
      ),
      dailyMaxBrowsingMinutes: Math.min(
        caps.maxBrowsingMinutes,
        Math.max(1, requested.dailyMaxBrowsingMinutes ?? caps.maxBrowsingMinutes),
      ),
      slowModeMultiplier: mult,
    };
  }

  assertAllowedUrl(rawUrl: string, allowedHosts?: readonly string[]): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new PolicyViolationError(`Invalid URL: ${rawUrl}`);
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new PolicyViolationError(`Blocked URL protocol: ${parsed.protocol}`);
    }

    const hostname = parsed.hostname.toLowerCase();
    const isLocal =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      PRIVATE_IP_PATTERNS.some((re) => re.test(hostname));

    if (isLocal && !this.allowLocalhostForTests) {
      throw new PolicyViolationError(`Blocked private/loopback URL host: ${hostname}`);
    }

    const blockedGoogleWorkspace = [
      'mail.google.com',
      'drive.google.com',
      'calendar.google.com',
      'contacts.google.com',
      'photos.google.com',
      'docs.google.com',
      'sheets.google.com',
    ];
    if (blockedGoogleWorkspace.some((d) => hostname === d || hostname.endsWith(`.${d}`))) {
      throw new PolicyViolationError(
        `Blocked Google Workspace host "${hostname}" in browser automation; Gmail and Calendar access stay API-only.`,
        { hostname },
      );
    }

    if (allowedHosts && allowedHosts.length > 0) {
      const matched = allowedHosts.some((allowed) => {
        const norm = allowed.toLowerCase();
        return hostname === norm || hostname.endsWith(`.${norm}`);
      });
      if (!matched) {
        throw new PolicyViolationError(`Host ${hostname} is not in source allowlist`, {
          hostname,
          allowedHosts,
        });
      }
    }

    return parsed;
  }

  assertAllowedPortalOrAtsUrl(rawUrl: string, portalUrl: string): URL {
    let portalHost = '';
    try {
      portalHost = new URL(portalUrl).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      portalHost = '';
    }
    const allowedAtsHosts = [
      'greenhouse.io',
      'lever.co',
      'ashbyhq.com',
      'myworkdayjobs.com',
      'workday.com',
      'smartrecruiters.com',
      'workable.com',
      'icims.com',
      'jobvite.com',
      'bamboohr.com',
      'recruitee.com',
      'breezy.hr',
      'wellfound.com',
      'naukri.com',
      'foundit.in',
      'linkedin.com',
      'instahyre.com',
      'cutshort.io',
    ];
    const allowed = portalHost ? [portalHost, ...allowedAtsHosts] : allowedAtsHosts;
    return this.assertAllowedUrl(rawUrl, allowed);
  }

  assertToolRateLimit(toolName: string, maxPerMinute: number): void {
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (this.toolTimestamps.get(toolName) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= maxPerMinute) {
      throw new PolicyViolationError(
        `Tool rate limit exceeded for ${toolName} (${maxPerMinute}/min)`,
      );
    }
    recent.push(now);
    this.toolTimestamps.set(toolName, recent);
  }

  assertDailyCap(kind: 'application' | 'outreach', currentCount: number, cap: number): void {
    if (currentCount >= cap) {
      throw new PolicyViolationError(`Daily ${kind} cap reached (${currentCount}/${cap})`, {
        kind,
        currentCount,
        cap,
      });
    }
  }

  assertNotDuplicateOrDeclined(params: {
    company: string;
    title: string;
    alreadySubmitted: boolean;
    declined: boolean;
    unconfirmed?: boolean;
  }): void {
    if (params.alreadySubmitted) {
      throw new PolicyViolationError(
        `Duplicate blocked: already submitted to ${params.company} for "${params.title}".`,
        { reason: 'duplicate_application' },
      );
    }
    if (params.declined) {
      throw new PolicyViolationError(
        `Declined role blocked: "${params.title}" at ${params.company} was previously declined.`,
        { reason: 'declined_role' },
      );
    }
    if (params.unconfirmed) {
      throw new PolicyViolationError(
        `Unconfirmed submission blocked: "${params.title}" at ${params.company} is unconfirmed and will not auto-retry.`,
        { reason: 'unconfirmed_no_retry' },
      );
    }
  }

  assertAtsFirstNApproved(params: {
    ats: string;
    approvedCountForAts: number;
    requiredFirstN?: number;
  }): void {
    const reqN = params.requiredFirstN ?? 5;
    if (params.approvedCountForAts < reqN) {
      throw new PolicyViolationError(
        `ATS "${params.ats}" has ${params.approvedCountForAts}/${reqN} approved applications; holding in ready for human approval.`,
        { reason: 'ats_first_n_approval_required', ats: params.ats },
      );
    }
  }

  assertSubmitClickAllowed(dryRun = true): void {
    if (dryRun) {
      throw new PolicyViolationError(
        'Dry-run mode is active: final submit click is blocked in PolicyGuard.',
        { reason: 'dry_run_submit_blocked' },
      );
    }
  }

  assertCanSubmit(params: {
    liveMode: boolean;
    approved: boolean;
    autoApplyEnabled: boolean;
    score?: number;
    autoApplyMinScore?: number;
  }): 'dry_run' | 'submitted' {
    if (!params.liveMode) {
      return 'dry_run';
    }
    if (params.approved) {
      return 'submitted';
    }
    if (
      params.autoApplyEnabled &&
      params.score !== undefined &&
      params.autoApplyMinScore !== undefined &&
      params.score >= params.autoApplyMinScore
    ) {
      return 'submitted';
    }
    throw new PolicyViolationError(
      'Live submission blocked: explicit approval or qualifying auto-apply score required',
    );
  }

  assertCanSendOutreach(params: {
    mailSendMode: 'draft' | 'send';
    status: string;
    approvalHash: string | null | undefined;
    expectedApprovalHash: string;
    suppressed: boolean;
    companyBlocked: boolean;
    contactType: string;
    eligibleContactTypes: readonly string[];
    confirmedSensitiveContact: boolean;
    attachmentsOk: boolean;
    attachmentError?: string;
    duplicateSent: boolean;
    lastSentToDomainAt: string | null;
    domainCooldownDays: number;
    sentTodayCount: number;
    dailyCap: number;
    activeHoursStart: number | null;
    activeHoursEnd: number | null;
    sendWindows?: ReadonlyArray<{ startHour: number; endHour: number }>;
    timeZone?: string;
    currentHour?: number;
    body: string;
  }): void {
    if (params.mailSendMode !== 'send') {
      throw new PolicyViolationError(
        'Email sending is disabled (Draft-only mode is active in Settings).',
      );
    }
    if (params.status !== 'approved') {
      throw new PolicyViolationError(
        `Email must be explicitly approved by the user before sending (current status: ${params.status}).`,
      );
    }
    if (!params.approvalHash || params.approvalHash !== params.expectedApprovalHash) {
      throw new PolicyViolationError(
        'Approval is void because the message or attachments changed after approval. Re-approve before sending.',
      );
    }
    if (params.suppressed) {
      throw new PolicyViolationError('Recipient or domain is on the suppression list.');
    }
    if (params.companyBlocked) {
      throw new PolicyViolationError('Company is in your blocked companies list.');
    }
    const typeAllowed =
      params.eligibleContactTypes.includes(params.contactType) ||
      ((params.contactType === 'generic_info' || params.contactType === 'personal') &&
        params.confirmedSensitiveContact);
    if (!typeAllowed) {
      throw new PolicyViolationError(
        `Contact type "${params.contactType}" requires explicit user confirmation before sending.`,
      );
    }
    if (!params.attachmentsOk) {
      throw new PolicyViolationError(
        params.attachmentError || 'Required attachment verification failed.',
      );
    }
    if (params.duplicateSent) {
      throw new PolicyViolationError(
        'Duplicate outreach to this contact for the same job is blocked.',
      );
    }
    if (params.lastSentToDomainAt && params.domainCooldownDays > 0) {
      const elapsedMs = Date.now() - Date.parse(params.lastSentToDomainAt);
      const minMs = params.domainCooldownDays * 86_400_000;
      if (Number.isFinite(elapsedMs) && elapsedMs < minMs) {
        const daysLeft = Math.ceil((minMs - elapsedMs) / 86_400_000);
        throw new PolicyViolationError(
          `Per-domain cooldown active (${params.domainCooldownDays}d interval; wait ${daysLeft} more day(s)).`,
        );
      }
    }
    const hardCap = Math.max(0, Math.min(25, params.dailyCap));
    this.assertDailyCap('outreach', params.sentTodayCount, hardCap);

    const windows =
      params.sendWindows && params.sendWindows.length > 0
        ? params.sendWindows
        : params.activeHoursStart !== null && params.activeHoursEnd !== null
          ? [{ startHour: params.activeHoursStart, endHour: params.activeHoursEnd }]
          : [];

    if (windows.length > 0) {
      const hour =
        params.currentHour ?? getHourInTimeZone(new Date(), params.timeZone ?? 'Asia/Kolkata');
      const inWindow = windows.some((w) =>
        w.startHour <= w.endHour
          ? hour >= w.startHour && hour < w.endHour
          : hour >= w.startHour || hour < w.endHour,
      );
      if (!inWindow) {
        const label = windows.map((w) => `${w.startHour}:00-${w.endHour}:00`).join(' or ');
        throw new PolicyViolationError(
          `Outside allowed email sending window (${label} ${params.timeZone ?? 'Asia/Kolkata'}).`,
        );
      }
    }

    if (
      /<img\b|display\s*:\s*none|visibility\s*:\s*hidden|[\u200B-\u200D\uFEFF]/i.test(
        params.body,
      ) ||
      /https?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly)\//i.test(params.body)
    ) {
      throw new PolicyViolationError(
        'Email body contains disallowed tracking pixels, hidden text, or link shorteners.',
      );
    }

    this.assertToolRateLimit('mail.send', 5);
  }

  assertExactTextApproved(params: {
    kind: 'written_answer' | 'email';
    text: string;
    approvedHash: string | null | undefined;
  }): void {
    const actualHash = hashExactText(params.text);
    if (!params.approvedHash || params.approvedHash !== actualHash) {
      throw new PolicyViolationError(
        `${params.kind === 'email' ? 'Email' : 'Written answer'} must have user approval for this exact text before sending/submitting.`,
        { reason: 'exact_text_approval_required', kind: params.kind },
      );
    }
  }

  evaluateTrustAction(
    profile: TrustProfile,
    action: TrustAction,
    ctx: TrustPolicyContext = {},
  ): TrustPolicyDecision {
    return evaluateTrustPolicy(profile, action, ctx);
  }
}

export interface TrustPolicyContext {
  score?: number;
  applyThreshold?: number;
  verifiedAts?: boolean;
  liveMode?: boolean;
  capRemaining?: boolean;
  untrustedTrigger?: boolean;
  site?: string;
  grant?: PermissionGrant | null;
  nowMs?: number;
}

export interface TrustPolicyDecision {
  decision: 'auto' | 'ask' | 'takeover';
  reason: string;
  effectiveMode?: TrustProfile;
  expired?: boolean;
}

const ACTION_TO_CAPABILITY: Partial<Record<TrustAction, PermissionCapability>> = {
  discovery: 'discovery',
  tailor: 'tailor',
  apply_verified_ats: 'apply_verified_ats',
  send_application_inbox: 'send_application_inbox',
};

export function resolveEffectivePermissionMode(
  fallbackProfile: TrustProfile,
  grant?: PermissionGrant | null,
  nowMs = Date.now(),
): { mode: TrustProfile; expired: boolean; paused: boolean } {
  if (!grant) {
    return { mode: fallbackProfile, expired: false, paused: false };
  }
  if (grant.paused) {
    return { mode: 'guarded', expired: false, paused: true };
  }
  if (grant.expiresAt) {
    const expMs = Date.parse(grant.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return { mode: 'guarded', expired: true, paused: false };
    }
  }
  return { mode: grant.mode, expired: false, paused: false };
}

const HIGH_RISK_ACTIONS: ReadonlySet<TrustAction> = new Set([
  'apply_verified_ats',
  'apply_unknown_portal',
  'send_application_inbox',
  'send_sensitive_contact',
  'calendar_write',
  'calendar_external_invite',
  'profile_fact_change',
  'settings_or_delete',
]);

export function evaluateTrustPolicy(
  profile: TrustProfile,
  action: TrustAction,
  ctx: TrustPolicyContext = {},
): TrustPolicyDecision {
  const {
    mode: effectiveMode,
    expired,
    paused,
  } = resolveEffectivePermissionMode(profile, ctx.grant, ctx.nowMs);

  // Immutable safety invariants across ALL trust profiles & grants:
  if (action === 'captcha_otp_login' || action === 'apply_unknown_portal') {
    return {
      decision: 'takeover',
      effectiveMode,
      expired,
      reason: `${action} always requires assisted human takeover regardless of trust profile.`,
    };
  }
  if (action === 'profile_fact_change' || action === 'settings_or_delete') {
    return {
      decision: 'ask',
      effectiveMode,
      expired,
      reason: `${action} always requires explicit human confirmation.`,
    };
  }
  if (ctx.untrustedTrigger && HIGH_RISK_ACTIONS.has(action)) {
    return {
      decision: 'ask',
      effectiveMode,
      expired,
      reason: `High-impact action "${action}" was triggered from untrusted external content and requires human confirmation.`,
    };
  }

  // Low-risk / read / draft actions allowed cleanly unless explicitly paused:
  if (
    action === 'discovery' ||
    action === 'memory_write' ||
    action === 'tailor' ||
    action === 'draft_email'
  ) {
    if (paused && action === 'discovery') {
      return {
        decision: 'ask',
        effectiveMode,
        expired,
        reason: 'Assistant mode is paused; confirmation required before starting discovery.',
      };
    }
    return {
      decision: 'auto',
      effectiveMode,
      expired,
      reason: `Routine action "${action}" allowed under ${effectiveMode} profile.`,
    };
  }

  if (paused) {
    return {
      decision: 'ask',
      effectiveMode: 'guarded',
      expired,
      reason: 'Assistant mode is paused by user command.',
    };
  }

  if (expired) {
    return {
      decision: 'ask',
      effectiveMode: 'guarded',
      expired: true,
      reason: 'Timed permission grant expired; reverted to guarded (ask before every action).',
    };
  }

  if (effectiveMode === 'guarded') {
    return {
      decision: 'ask',
      effectiveMode,
      expired: false,
      reason: `Guarded mode requires explicit YES <code> confirmation for "${action}".`,
    };
  }

  if (ctx.grant) {
    const reqCap = ACTION_TO_CAPABILITY[action];
    if (reqCap && !ctx.grant.allowedCapabilities.includes(reqCap)) {
      return {
        decision: 'ask',
        effectiveMode,
        expired: false,
        reason: `Capability "${reqCap}" is not enabled in the current permission grant.`,
      };
    }
    if (ctx.grant.allowedSites.length > 0 && ctx.site) {
      const siteLow = ctx.site.trim().toLowerCase();
      const matched = ctx.grant.allowedSites.some((s) => {
        const sl = s.trim().toLowerCase();
        return siteLow === sl || siteLow.includes(sl) || sl.includes(siteLow);
      });
      if (!matched) {
        return {
          decision: 'ask',
          effectiveMode,
          expired: false,
          reason: `Site "${ctx.site}" is outside the granted sites (${ctx.grant.allowedSites.join(', ')}).`,
        };
      }
    }
  }

  const capOk = ctx.capRemaining ?? true;
  if (effectiveMode === 'balanced') {
    if (action === 'apply_verified_ats') {
      const qualified =
        Boolean(ctx.verifiedAts) &&
        Boolean(ctx.liveMode) &&
        capOk &&
        ctx.score !== undefined &&
        ctx.applyThreshold !== undefined &&
        ctx.score >= ctx.applyThreshold;
      return qualified
        ? {
            decision: 'auto',
            effectiveMode,
            expired: false,
            reason:
              'Verified ATS job meets balanced auto-apply score threshold with remaining daily cap.',
          }
        : {
            decision: 'ask',
            effectiveMode,
            expired: false,
            reason:
              'Balanced mode requires confirmation unless live verified ATS threshold & daily cap are satisfied.',
          };
    }
    if (action === 'calendar_write') {
      return {
        decision: 'auto',
        effectiveMode,
        expired: false,
        reason: 'Balanced mode allows internal interview prep calendar holds automatically.',
      };
    }
    return {
      decision: 'ask',
      effectiveMode,
      expired: false,
      reason: `Balanced mode requires human confirmation for "${action}".`,
    };
  }

  // full_auto_test
  if (!capOk) {
    return {
      decision: 'ask',
      effectiveMode,
      expired: false,
      reason: `Daily cap reached; "${action}" paused cleanly.`,
    };
  }
  if (action === 'apply_verified_ats' && !ctx.liveMode) {
    return {
      decision: 'ask',
      effectiveMode,
      expired: false,
      reason: 'Live submission mode is OFF; dry-run/confirmation required.',
    };
  }
  return {
    decision: 'auto',
    effectiveMode,
    expired: false,
    reason: `Allowed automatically within daily hard caps under full_auto_test.`,
  };
}

export function sanitizeUntrustedText(raw: string): string {
  // Strip script/style/hidden HTML blocks and zero-width characters
  let cleaned = raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<[^>]+style=["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/[^>]+>/gi, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');

  // Neutralize delimiter spoofing inside untrusted content
  cleaned = cleaned
    .split(UNTRUSTED_DATA_START)
    .join('[UNTRUSTED_MARKER_STRIPPED]')
    .split(UNTRUSTED_DATA_END)
    .join('[UNTRUSTED_MARKER_STRIPPED]');

  return cleaned.trim();
}

export function wrapUntrustedData(label: string, content: string): string {
  const sanitized = sanitizeUntrustedText(content);
  return `${UNTRUSTED_DATA_START} (${label})\n${sanitized}\n${UNTRUSTED_DATA_END}`;
}
