import crypto from 'node:crypto';
import type { CompanyContextFact } from '@jobpilot/shared';
import { sanitizeUntrustedText } from '@jobpilot/core';
import { stripHtmlToVisibleText } from './guarded-fetcher.js';

export interface ExtractedLiteralContact {
  email: string;
  sourceUrl: string;
  sourceSnippet: string;
  fromMailto: boolean;
}

const EMAIL_REGEX = /\b([a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,253}\.[a-zA-Z]{2,24})\b/g;
const MAILTO_REGEX = /href\s*=\s*["']mailto:([^"'?#\s>]+)/gi;

const IGNORED_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'sentry.io',
  'ingest.sentry.io',
  'wixpress.com',
  'w3.org',
  'schema.org',
]);

const ASSET_EXTENSION_REGEX = /\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|woff2?|ttf|eot|pdf)$/i;

function isPlausibleEmail(raw: string): boolean {
  const email = raw.trim().toLowerCase();
  if (!email.includes('@') || email.length > 254) return false;
  if (ASSET_EXTENSION_REGEX.test(email)) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain || local.startsWith('.') || local.endsWith('.')) return false;
  if (IGNORED_DOMAINS.has(domain)) return false;
  if (/^\d+x\d+$/i.test(local)) return false;
  return true;
}

function extractSnippetAround(text: string, needle: string, radius = 110): string {
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx === -1) {
    return sanitizeUntrustedText(text.slice(0, 180));
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + needle.length + radius);
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  return sanitizeUntrustedText(`${prefix}${slice}${suffix}`);
}

/**
 * Extracts ONLY literal email addresses appearing in HTML/text, recording exact surrounding snippet.
 * Never invents, guesses, or permutes addresses from names.
 */
export function extractLiteralEmailsFromContent(params: {
  text?: string;
  html?: string;
  sourceUrl: string;
}): ExtractedLiteralContact[] {
  const seen = new Map<string, ExtractedLiteralContact>();
  const visibleText = params.text ?? (params.html ? stripHtmlToVisibleText(params.html) : '');

  if (params.html) {
    let m: RegExpExecArray | null;
    MAILTO_REGEX.lastIndex = 0;
    while ((m = MAILTO_REGEX.exec(params.html)) !== null) {
      const candidate = decodeURIComponent(m[1] ?? '')
        .trim()
        .toLowerCase();
      if (!isPlausibleEmail(candidate)) continue;
      if (!seen.has(candidate)) {
        seen.set(candidate, {
          email: candidate,
          sourceUrl: params.sourceUrl,
          sourceSnippet: extractSnippetAround(visibleText || params.html, candidate),
          fromMailto: true,
        });
      }
    }
  }

  if (visibleText) {
    let m: RegExpExecArray | null;
    EMAIL_REGEX.lastIndex = 0;
    while ((m = EMAIL_REGEX.exec(visibleText)) !== null) {
      const candidate = (m[1] ?? '').trim().toLowerCase();
      if (!isPlausibleEmail(candidate)) continue;
      if (!seen.has(candidate)) {
        seen.set(candidate, {
          email: candidate,
          sourceUrl: params.sourceUrl,
          sourceSnippet: extractSnippetAround(visibleText, candidate),
          fromMailto: false,
        });
      }
    }
  }

  return Array.from(seen.values());
}

/**
 * Extracts concise, sourced factual snippets from official company pages (About / Careers).
 */
export function extractCompanyContextFacts(params: {
  text: string;
  sourceUrl: string;
  fetchedAt?: string;
  maxFacts?: number;
}): CompanyContextFact[] {
  const fetchedAt = params.fetchedAt ?? new Date().toISOString();
  const maxFacts = params.maxFacts ?? 4;
  const clean = sanitizeUntrustedText(params.text);
  const candidates = clean
    .split(/(?:\n+|(?<=[.!?])\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 40 && s.length <= 280)
    .filter(
      (s) => !/cookie|privacy policy|terms of service|all rights reserved|accept all/i.test(s),
    );

  const facts: CompanyContextFact[] = [];
  const seenNorm = new Set<string>();
  for (const line of candidates) {
    const norm = line.toLowerCase();
    if (seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    const id = `cf_${crypto.createHash('sha1').update(`${params.sourceUrl}:${norm}`).digest('hex').slice(0, 10)}`;
    facts.push({
      id,
      text: line,
      sourceUrl: params.sourceUrl,
      fetchedAt,
    });
    if (facts.length >= maxFacts) break;
  }
  return facts;
}
