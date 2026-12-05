import crypto from 'node:crypto';
import type { PolicyGuard } from '@jobpilot/core';

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'gh_src',
  'ref',
  'source',
]);

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    for (const key of Array.from(u.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
      }
    }
    const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
    u.pathname = cleanPath;
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function normalizeTextPart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeDedupeHash(
  company: string,
  title: string,
  location: string,
  url: string,
): string {
  const canonical = canonicalizeUrl(url);
  const key = [
    normalizeTextPart(company),
    normalizeTextPart(title),
    normalizeTextPart(location),
    canonical.toLowerCase(),
  ].join('|');
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

export function stripHtml(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isWithinHours(dateStr: string | null | undefined, lookbackHours: number): boolean {
  if (!dateStr) return true;
  const ts = Date.parse(dateStr);
  if (Number.isNaN(ts)) return true;
  const cutoff = Date.now() - lookbackHours * 3600 * 1000;
  return ts >= cutoff;
}

export async function fetchJsonWithRetry<T>(
  url: string,
  policyGuard: PolicyGuard,
  allowedHosts: readonly string[],
  options?: { retries?: number; fetchImpl?: typeof fetch },
): Promise<T> {
  policyGuard.assertAllowedUrl(url, allowedHosts);
  const doFetch = options?.fetchImpl ?? fetch;
  const retries = options?.retries ?? 2;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await doFetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'jobpilot/0.1' },
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.status === 429 || resp.status >= 500) {
        throw new Error(`HTTP ${resp.status} from ${url}`);
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} from ${url}`);
      }
      return (await resp.json()) as T;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
