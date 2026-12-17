import { type PolicyGuard, sanitizeUntrustedText, wrapUntrustedData } from '@jobpilot/core';

export type BlockedPageReason =
  | 'captcha'
  | 'login_wall'
  | 'rate_limit'
  | 'http_error'
  | 'too_large'
  | 'network_error'
  | 'policy_blocked';

export type GuardedFetchResult =
  | {
      ok: true;
      url: string;
      statusCode: number;
      html: string;
      text: string;
      wrappedText: string;
    }
  | {
      ok: false;
      url: string;
      blockedReason: BlockedPageReason;
      statusCode?: number;
      message: string;
    };

export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: 'follow' },
) => Promise<{
  ok: boolean;
  status: number;
  url?: string;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}>;

const CAPTCHA_MARKERS = [
  /g-recaptcha|recaptcha\/api/i,
  /hcaptcha\.com|h-captcha/i,
  /challenges\.cloudflare\.com|cf-turnstile|cf-chl-/i,
  /verify you are human/i,
  /are you a robot/i,
  /checking your browser before accessing/i,
  /<title>\s*just a moment\.\.\.\s*<\/title>/i,
  /altcha/i,
];

const LOGIN_WALL_MARKERS = [
  /sign in to view/i,
  /log in to continue/i,
  /please sign in to continue/i,
  /authwall/i,
];

export function stripHtmlToVisibleText(html: string): string {
  const withoutScripts = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ');
  const spaced = withoutScripts
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|br)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  return sanitizeUntrustedText(spaced)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class GuardedContactFetcher {
  private readonly lastDomainFetchAt = new Map<string, number>();
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly domainCooldownMs: number;

  constructor(
    private readonly policyGuard: PolicyGuard,
    options?: {
      fetchFn?: FetchLike;
      timeoutMs?: number;
      maxBytes?: number;
      domainCooldownMs?: number;
    },
  ) {
    this.fetchFn = options?.fetchFn ?? (fetch as unknown as FetchLike);
    this.timeoutMs = options?.timeoutMs ?? 8_000;
    this.maxBytes = options?.maxBytes ?? 512 * 1024;
    this.domainCooldownMs = options?.domainCooldownMs ?? 400;
  }

  async fetchPage(rawUrl: string, allowedHosts?: readonly string[]): Promise<GuardedFetchResult> {
    let parsed: URL;
    try {
      parsed = this.policyGuard.assertAllowedUrl(rawUrl, allowedHosts);
      this.policyGuard.assertToolRateLimit('contacts.fetch', 30);
    } catch (err) {
      return {
        ok: false,
        url: rawUrl,
        blockedReason: 'policy_blocked',
        message: err instanceof Error ? err.message : String(err),
      };
    }

    const host = parsed.hostname.toLowerCase();
    const lastTs = this.lastDomainFetchAt.get(host);
    if (lastTs !== undefined && this.domainCooldownMs > 0) {
      const elapsed = Date.now() - lastTs;
      if (elapsed < this.domainCooldownMs) {
        await new Promise((r) => setTimeout(r, this.domainCooldownMs - elapsed));
      }
    }
    this.lastDomainFetchAt.set(host, Date.now());

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(parsed.toString(), {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'jobpilot-contact-discovery/0.1 (respectful-single-page-fetch)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        },
      });

      const finalUrl = res.url || parsed.toString();
      try {
        this.policyGuard.assertAllowedUrl(finalUrl, allowedHosts);
      } catch (err) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'policy_blocked',
          message: err instanceof Error ? err.message : String(err),
        };
      }

      if (res.status === 429) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'rate_limit',
          statusCode: 429,
          message: `Rate-limited (HTTP 429) at ${finalUrl}; stopping without retry.`,
        };
      }

      const contentLength = Number(res.headers?.get('content-length') ?? 0);
      if (Number.isFinite(contentLength) && contentLength > this.maxBytes) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'too_large',
          statusCode: res.status,
          message: `Page exceeded ${this.maxBytes} byte limit.`,
        };
      }

      const rawBody = await res.text();
      if (Buffer.byteLength(rawBody, 'utf8') > this.maxBytes) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'too_large',
          statusCode: res.status,
          message: `Page body exceeded ${this.maxBytes} byte limit.`,
        };
      }

      if (CAPTCHA_MARKERS.some((re) => re.test(rawBody))) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'captcha',
          statusCode: res.status,
          message: `CAPTCHA / anti-bot challenge detected at ${finalUrl}; stopped immediately.`,
        };
      }

      if (
        res.status === 401 ||
        /\/login(?:\?|$)/i.test(finalUrl) ||
        LOGIN_WALL_MARKERS.some((re) => re.test(rawBody))
      ) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'login_wall',
          statusCode: res.status,
          message: `Login wall detected at ${finalUrl}; stopped without bypassing.`,
        };
      }

      if (res.status === 403) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'captcha',
          statusCode: 403,
          message: `Access denied / challenge (HTTP 403) at ${finalUrl}; stopped without bypassing.`,
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          url: finalUrl,
          blockedReason: 'http_error',
          statusCode: res.status,
          message: `HTTP ${res.status} fetching ${finalUrl}`,
        };
      }

      const text = stripHtmlToVisibleText(rawBody);
      return {
        ok: true,
        url: finalUrl,
        statusCode: res.status,
        html: rawBody,
        text,
        wrappedText: wrapUntrustedData('company_page', text.slice(0, 12_000)),
      };
    } catch (err) {
      return {
        ok: false,
        url: parsed.toString(),
        blockedReason: 'network_error',
        message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
