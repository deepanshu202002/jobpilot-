export type JobTextFieldKind = 'title' | 'company' | 'location' | 'snippet';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g;

const BADGE_PHRASES_RE =
  /(?:\(\s*(?:Verified\s+job|Viewed|Easy\s+Apply|Promoted|Actively\s+recruiting|Be\s+an\s+early\s+applicant)\s*\)|\[\s*(?:Verified\s+job|Promoted|Easy\s+Apply)\s*\]|\b(?:Verified\s+job|with\s+verification|Actively\s+recruiting|Be\s+an\s+early\s+applicant|Early\s+applicant)\b|(?:^|\s)[•|·-]\s*(?:Promoted|Easy\s+Apply)\b|\b(?:Promoted|Easy\s+Apply)\b(?=\s|$))/gi;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'gh_src',
  'ref',
  'source',
  'trackingid',
  'refid',
  'ebp',
  'alternatechannel',
  'isjobsearch',
]);

export function canonicalizeJobUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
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

export function stripBadgePhrases(text: string): string {
  return (
    text
      // Separate glued badge text like "(Verified job)AWS" or "Engineerwith verification"
      .replace(/\)\s*([A-Za-z0-9])/g, ') $1')
      .replace(/([a-z0-9])(with\s+verification|verified\s+job|easy\s+apply|promoted)\b/gi, '$1 $2')
      .replace(/([a-z0-9])(\(\s*(?:Verified\s+job|Promoted|Easy\s+Apply)\s*\))/gi, '$1 $2')
      .replace(BADGE_PHRASES_RE, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s|·•\-–—,:;]+|[\s|·•\-–—,:;]+$/g, '')
      .trim()
  );
}

/**
 * Collapses duplicated halves created by visible + visually-hidden accessibility DOM nodes
 * (for example "Applied Scientist IIApplied Scientist II" or "AWS Cloud Engineer AWS Cloud Engineer").
 */
export function collapseDuplicatedHalf(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s.length < 6) return s;

  // 1. Direct concatenation "XYXY" -> "X"
  if (s.length % 2 === 0) {
    const mid = s.length / 2;
    const left = s.slice(0, mid).trim();
    const right = s.slice(mid).trim();
    if (left.length >= 3 && left.toLowerCase() === right.toLowerCase()) {
      return left;
    }
  }

  // 2. Separator-joined duplication "X X", "X · X", "X - X", "X | X"
  const sepMatch = s.match(/^(.{3,}?)\s*(?:\s+|[|·•\-–—]\s*)\1$/i);
  if (sepMatch?.[1]) {
    const half = sepMatch[1].trim();
    if (half.length >= 3 && s.slice(0, half.length).toLowerCase() === half.toLowerCase()) {
      const rest = s
        .slice(half.length)
        .replace(/^[\s|·•\-–—]+/, '')
        .trim();
      if (rest.toLowerCase() === half.toLowerCase()) {
        return half;
      }
    }
  }

  return s;
}

/**
 * Normalizes a scraped job field (title, company, location, or snippet):
 * - removes control and zero-width characters
 * - strips portal badge phrases ("Verified job", "with verification", "Promoted", etc.)
 * - collapses duplicated halves ("XYXY" -> "X") before and after badge stripping
 * - fixes missing boundary spaces without splitting technical CamelCase (PostgreSQL, GitHub, DevOps)
 */
export function cleanJobFieldText(raw: string | null | undefined, kind: JobTextFieldKind): string {
  if (!raw) return '';
  let text = String(raw).replace(CONTROL_CHARS_RE, ' ');

  if (kind === 'snippet') {
    text = text
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    text = stripBadgePhrases(text);
    // Avoid duplicating identical leading header in snippets
    const firstSentenceSplit = text.split(/(?<=[.!?])\s+|\n/);
    if (firstSentenceSplit.length === 1) {
      text = collapseDuplicatedHalf(text);
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  text = text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Remove leading/trailing quotes or dangling separators before badge/half checks
  text = collapseDuplicatedHalf(text);
  text = stripBadgePhrases(text);
  text = collapseDuplicatedHalf(text);
  text = stripBadgePhrases(text);

  if (kind === 'location') {
    // Collapse duplicated city tokens like "Bengaluru, Bengaluru"
    const parts = text
      .split(',')
      .map((p) => collapseDuplicatedHalf(p.trim()))
      .filter(Boolean);
    const deduped: string[] = [];
    for (const part of parts) {
      if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
        deduped.push(part);
      }
    }
    text = deduped.join(', ');
  }

  return text.replace(/\s+/g, ' ').trim();
}

export function normalizeDedupePart(value: string): string {
  return cleanJobFieldText(value, 'title')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sha256HexUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + k[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  return h.map((v) => v.toString(16).padStart(8, '0')).join('');
}

export function normCompanyForFingerprint(company: string): string {
  return cleanJobFieldText(company, 'company')
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|inc|llc|technologies|solutions|systems)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normTitleForFingerprint(title: string): string {
  return cleanJobFieldText(title, 'title')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+[-–—]\s+[a-z\s]+$/i, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normLocationForFingerprint(location: string | null | undefined): string {
  if (!location) return '';
  const cleaned = cleanJobFieldText(location, 'location')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === 'see posting' || cleaned === 'unspecified' || cleaned === 'unknown') return '';
  return cleaned;
}

export function locationsMatchForDedupe(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const na = normLocationForFingerprint(a);
  const nb = normLocationForFingerprint(b);
  if (!na || !nb) return true;
  return na === nb || na.includes(nb) || nb.includes(na);
}

/**
 * Single unified fingerprint across the entire codebase:
 * sha256(company_norm|title_norm|location_norm) with no spaces around '|'.
 */
export function computeJobFingerprint(
  company: string,
  title: string,
  location?: string | null,
): string {
  const key = [
    normCompanyForFingerprint(company),
    normTitleForFingerprint(title),
    normLocationForFingerprint(location),
  ].join('|');
  return sha256HexUtf8(key);
}

export function computeCleanDedupeHash(
  company: string,
  title: string,
  location: string,
  url: string,
): string {
  const cleanCompany = cleanJobFieldText(company, 'company');
  const cleanTitle = cleanJobFieldText(title, 'title');
  const cleanLocation = cleanJobFieldText(location, 'location');
  const canonical = canonicalizeJobUrl(url);
  const key = [
    normalizeDedupePart(cleanCompany),
    normalizeDedupePart(cleanTitle),
    normalizeDedupePart(cleanLocation),
    canonical.toLowerCase(),
  ].join('|');
  return sha256HexUtf8(key);
}

const MIN_PLAUSIBLE_POSTED_MS = Date.parse('2020-01-01T00:00:00.000Z');
const MAX_FUTURE_DRIFT_MS = 48 * 3_600_000;

export function isPlausiblePostedTimestamp(tsMs: number, nowMs = Date.now()): boolean {
  return (
    Number.isFinite(tsMs) && tsMs >= MIN_PLAUSIBLE_POSTED_MS && tsMs <= nowMs + MAX_FUTURE_DRIFT_MS
  );
}

/**
 * Parses a source's posted date text or timestamp strictly.
 * Unlike legacy fallback behavior, missing or unparseable dates yield postedAt: null
 * instead of pretending the job was posted today.
 */
export function parsePostedDateWithText(
  rawText: string | null | undefined,
  nowMs = Date.now(),
): { postedAt: string | null; sourcePostedText: string | null } {
  const clean = rawText
    ? String(rawText).replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim()
    : '';
  if (!clean) {
    return { postedAt: null, sourcePostedText: null };
  }

  // Reject pure placeholder words without a date
  const lower = clean.toLowerCase();

  // Direct ISO or epoch timestamp first
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(clean)) {
    const parsed = Date.parse(clean);
    if (isPlausiblePostedTimestamp(parsed, nowMs)) {
      return {
        postedAt: new Date(parsed).toISOString(),
        sourcePostedText: clean.slice(0, 64),
      };
    }
  }
  if (/^\d{10,13}$/.test(clean)) {
    const num = Number(clean);
    const ms = clean.length === 10 ? num * 1000 : num;
    if (isPlausiblePostedTimestamp(ms, nowMs)) {
      return {
        postedAt: new Date(ms).toISOString(),
        sourcePostedText: clean,
      };
    }
  }

  // Relative phrases ("just now", "today", "few hours ago", "yesterday", "2 days ago", "30+ days ago")
  const justNowMatch = lower.match(
    /\b(just\s+now|posted\s+today|today|few\s+hours\s+ago|few\s+minutes\s+ago)\b/i,
  );
  if (justNowMatch) {
    return {
      postedAt: new Date(nowMs).toISOString(),
      sourcePostedText:
        clean.match(
          /\b(just\s+now|posted\s+today|today|few\s+hours\s+ago|few\s+minutes\s+ago)\b/i,
        )?.[0] ?? 'today',
    };
  }

  const yesterdayMatch = lower.match(/\byesterday\b/);
  if (yesterdayMatch) {
    return {
      postedAt: new Date(nowMs - 86_400_000).toISOString(),
      sourcePostedText: 'yesterday',
    };
  }

  const relMatch = clean.match(/(\d+)\s*\+?\s*(minute|min|hour|hr|day|week|wk|month|mo)s?\s*ago/i);
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = (relMatch[2] ?? 'day').toLowerCase();
    const multMs = unit.startsWith('min')
      ? 60_000
      : unit.startsWith('h')
        ? 3_600_000
        : unit.startsWith('w')
          ? 7 * 86_400_000
          : unit.startsWith('mo')
            ? 30 * 86_400_000
            : 86_400_000;
    const computedMs = nowMs - qty * multMs;
    if (isPlausiblePostedTimestamp(computedMs, nowMs)) {
      return {
        postedAt: new Date(computedMs).toISOString(),
        sourcePostedText: relMatch[0].trim(),
      };
    }
  }

  // "Posted 4 Dec 2026" or "4 Dec 2026"
  const monthDateMatch = clean.match(
    /\b(?:posted\s+(?:on\s+)?)?(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\b/i,
  );
  if (monthDateMatch?.[1]) {
    const parsed = Date.parse(`${monthDateMatch[1]} UTC`);
    if (isPlausiblePostedTimestamp(parsed, nowMs)) {
      return {
        postedAt: new Date(parsed).toISOString(),
        sourcePostedText: monthDateMatch[0].trim(),
      };
    }
  }

  // General HTTP/RSS date strings if short and date-like
  if (clean.length <= 48 && /\b\d{4}\b/.test(clean)) {
    const parsed = Date.parse(clean);
    if (isPlausiblePostedTimestamp(parsed, nowMs)) {
      return {
        postedAt: new Date(parsed).toISOString(),
        sourcePostedText: clean,
      };
    }
  }

  return { postedAt: null, sourcePostedText: null };
}

function calendarDayKey(tsMs: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(tsMs));
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(tsMs));
  }
}

/**
 * Formats posted_at into a short user-friendly relative date in the user's timezone
 * ("posted today", "posted yesterday", "posted 2 days ago").
 */
export function formatFriendlyPostedDate(
  postedAt: string | null | undefined,
  sourcePostedText?: string | null,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  nowMs = Date.now(),
): string {
  if (!postedAt) {
    return sourcePostedText ? `posted (${sourcePostedText})` : 'posted date unknown';
  }
  const ts = Date.parse(postedAt);
  if (Number.isNaN(ts)) {
    return sourcePostedText ? `posted (${sourcePostedText})` : 'posted date unknown';
  }

  const todayKey = calendarDayKey(nowMs, timeZone);
  const postedKey = calendarDayKey(ts, timeZone);

  if (postedKey === todayKey) {
    return 'posted today';
  }

  const todayMid = Date.parse(`${todayKey}T00:00:00Z`);
  const postedMid = Date.parse(`${postedKey}T00:00:00Z`);
  const diffDays = Math.round((todayMid - postedMid) / 86_400_000);

  if (diffDays <= 0) {
    return 'posted today';
  }
  if (diffDays === 1) {
    return 'posted yesterday';
  }
  if (diffDays < 30) {
    return `posted ${diffDays} days ago`;
  }
  const label = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
  }).format(new Date(ts));
  return `posted ${label}`;
}

const GENERIC_INVALID_COMPANY_RE =
  /^(?:employer|unknown(?:\s+company)?|n\/?a|none|confidential|company)$/i;
const GENERIC_INVALID_TITLE_RE = /^(?:untitled|job|jobs|career|careers|position|opening|n\/?a)$/i;

export function validateJobForMessage(job: {
  title: string | null | undefined;
  company: string | null | undefined;
  url: string | null | undefined;
  postedAt: string | null | undefined;
  nowMs?: number;
}): { valid: boolean; reason?: string } {
  const title = cleanJobFieldText(job.title, 'title');
  if (title.length < 2 || GENERIC_INVALID_TITLE_RE.test(title)) {
    return { valid: false, reason: 'missing or generic title' };
  }

  const company = cleanJobFieldText(job.company, 'company');
  if (company.length < 2 || GENERIC_INVALID_COMPANY_RE.test(company)) {
    return { valid: false, reason: 'missing or generic company' };
  }

  const rawUrl = (job.url ?? '').trim();
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, reason: 'invalid job URL protocol' };
    }
  } catch {
    return { valid: false, reason: 'missing or invalid job URL' };
  }

  if (!job.postedAt) {
    return { valid: false, reason: 'missing posted date' };
  }
  const postedTs = Date.parse(job.postedAt);
  if (!isPlausiblePostedTimestamp(postedTs, job.nowMs ?? Date.now())) {
    return { valid: false, reason: 'implausible posted date' };
  }

  return { valid: true };
}
