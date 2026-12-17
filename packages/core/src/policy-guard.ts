import { PolicyViolationError, UNTRUSTED_DATA_END, UNTRUSTED_DATA_START } from '@jobpilot/shared';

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

    if (params.activeHoursStart !== null && params.activeHoursEnd !== null) {
      const hour = params.currentHour ?? new Date().getHours();
      const inWindow =
        params.activeHoursStart <= params.activeHoursEnd
          ? hour >= params.activeHoursStart && hour < params.activeHoursEnd
          : hour >= params.activeHoursStart || hour < params.activeHoursEnd;
      if (!inWindow) {
        throw new PolicyViolationError(
          `Outside configured active sending hours (${params.activeHoursStart}:00-${params.activeHoursEnd}:00).`,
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
