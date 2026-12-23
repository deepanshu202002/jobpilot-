import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeJobUrl,
  cleanJobFieldText,
  collapseDuplicatedHalf,
  computeCleanDedupeHash,
  computeJobFingerprint,
  formatFriendlyPostedDate,
  locationsMatchForDedupe,
  normCompanyForFingerprint,
  normLocationForFingerprint,
  normTitleForFingerprint,
  parsePostedDateWithText,
  stripBadgePhrases,
  validateJobForMessage,
} from '@jobpilot/shared';

export {
  cleanJobFieldText,
  collapseDuplicatedHalf,
  computeJobFingerprint,
  formatFriendlyPostedDate,
  locationsMatchForDedupe,
  normCompanyForFingerprint,
  normLocationForFingerprint,
  normTitleForFingerprint,
  parsePostedDateWithText,
  stripBadgePhrases,
  validateJobForMessage,
};

export function canonicalizeUrl(rawUrl: string): string {
  return canonicalizeJobUrl(rawUrl);
}

export function normalizeTextPart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeRoleSignature(
  company: string,
  title: string,
  location?: string | null,
): string {
  return computeJobFingerprint(company, title, location);
}

export function archiveRawJdHtml(varJdDir: string, rawHtml: string): string {
  fs.mkdirSync(varJdDir, { recursive: true });
  const hash = crypto.createHash('sha256').update(rawHtml, 'utf8').digest('hex');
  const filePath = path.join(varJdDir, `${hash}.html`);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, rawHtml, 'utf8');
  }
  return filePath;
}

export function isCardOnlyWithoutJd(jdText: string | null | undefined): boolean {
  return !jdText || jdText.trim().length < 40;
}

export function computeDedupeHash(
  company: string,
  title: string,
  location: string,
  url: string,
): string {
  return computeCleanDedupeHash(company, title, location, url);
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

/**
 * Parses source posted text / date into { postedAt, sourcePostedText }.
 * Legacy wrapper parseRelativePostedAt() preserves string return for existing callers,
 * while parseSourcePostedDate() returns nullable postedAt for strict validation.
 */
export function parseSourcePostedDate(
  text: string | null | undefined,
  nowMs = Date.now(),
): { postedAt: string | null; sourcePostedText: string | null } {
  return parsePostedDateWithText(text, nowMs);
}

export function parseRelativePostedAt(text: string): string {
  const parsed = parsePostedDateWithText(text);
  return parsed.postedAt ?? new Date().toISOString();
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
