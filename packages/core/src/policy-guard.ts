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

export interface PolicyGuardOptions {
  allowLocalhostForTests?: boolean;
}

export class PolicyGuard {
  private readonly toolTimestamps = new Map<string, number[]>();
  private readonly allowLocalhostForTests: boolean;

  constructor(options: PolicyGuardOptions = {}) {
    this.allowLocalhostForTests = options.allowLocalhostForTests ?? false;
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
