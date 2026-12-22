import { z } from 'zod';
import {
  canonicalizeJobUrl,
  cleanJobFieldText,
  formatFriendlyPostedDate,
} from './job-normalization.js';

export const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export const digestCountEntrySchema = z.object({
  label: z.string(),
  count: z.number().int().nonnegative(),
});
export type DigestCountEntry = z.infer<typeof digestCountEntrySchema>;

export const digestSummarySchema = z.object({
  found: z.number().int().nonnegative(),
  sourcesCount: z.number().int().nonnegative(),
  newTotal: z.number().int().nonnegative(),
  newToday: z.number().int().nonnegative(),
  newEarlier: z.number().int().nonnegative(),
  passedGate: z.number().int().nonnegative(),
  aboveThreshold: z.number().int().nonnegative(),
  reviewBandCount: z.number().int().nonnegative(),
  applyThreshold: z.number().int().min(0).max(100),
  reviewThreshold: z.number().int().min(0).max(100),
  roleBreakdown: z.array(digestCountEntrySchema).default([]),
  seniorityBreakdown: z.array(digestCountEntrySchema).default([]),
  workModeBreakdown: z.array(digestCountEntrySchema).default([]),
  sourceBreakdown: z.array(digestCountEntrySchema).default([]),
  freshnessToday: z.number().int().nonnegative(),
  freshnessLast3Days: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  topRejectionReasons: z.array(digestCountEntrySchema).default([]),
  unverifiedCount: z.number().int().nonnegative().optional(),
  warnings: z.array(z.string()).default([]),
  modeLabel: z.string().optional(),
});
export type DigestSummary = z.infer<typeof digestSummarySchema>;

export const digestPickItemSchema = z.object({
  itemNumber: z.number().int().positive(),
  jobId: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remote: z.boolean(),
  source: z.string(),
  url: z.string(),
  score: z.number().nullable(),
  band: z.enum(['apply', 'review']),
  postedFriendly: z.string(),
  roleFamily: z.string().default('general'),
  seniority: z.string().default('unknown'),
  experienceText: z.string().optional(),
  keySkills: z.array(z.string()).optional(),
});
export type DigestPickItem = z.infer<typeof digestPickItemSchema>;

export const digestRecordSchema = z.object({
  id: z.string(),
  runId: z.string().nullable(),
  kind: z.enum(['run', 'daily', 'filtered']).default('run'),
  summary: digestSummarySchema,
  items: z.array(digestPickItemSchema),
  messages: z.array(z.string()),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type DigestRecord = z.infer<typeof digestRecordSchema>;

/**
 * Strips any raw markdown markers or accidental UUIDs from outbound phone messages.
 */
export function sanitizePlainPhoneText(text: string): string {
  return text
    .replace(RAW_UUID_RE, '[id]')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function containsRawUuid(text: string): boolean {
  RAW_UUID_RE.lastIndex = 0;
  return RAW_UUID_RE.test(text);
}

export function humanizeRoleFamily(raw: string | null | undefined): string {
  const key = (raw ?? '').trim().toLowerCase();
  const map: Record<string, string> = {
    ai_ml: 'AI Engineer',
    ai: 'AI Engineer',
    ml: 'ML Engineer',
    fullstack: 'Full-stack',
    full_stack: 'Full-stack',
    backend: 'Backend',
    frontend: 'Frontend',
    data: 'Data Analyst',
    devops_cloud: 'DevOps/Cloud',
    product: 'Product',
    software: 'Software Eng',
    general: 'General Tech',
    unknown: 'General Tech',
  };
  return map[key] ?? (raw ? raw.replace(/_/g, ' ') : 'General Tech');
}

export function humanizeRejectionReason(rawGateOrReason: string | null | undefined): string {
  const lower = (rawGateOrReason ?? '').toLowerCase();
  if (/seniority|too senior|level/.test(lower)) return 'too senior';
  if (/years|experience/.test(lower)) return 'years mismatch';
  if (/location|city|relocat|country|onsite/.test(lower)) return 'wrong location';
  if (/work_auth|authorization|visa|sponsorship/.test(lower)) return 'work auth';
  if (/employment|contract|intern|part_time/.test(lower)) return 'wrong employment type';
  if (/excluded_title|excluded|negative/.test(lower)) return 'excluded title';
  if (/blocked_company|blocked/.test(lower)) return 'blocked company';
  if (/must_have|missing.*skill/.test(lower)) return 'missing key skills';
  if (/truncated|insufficient jd/.test(lower)) return 'short JD';
  return 'below score bar';
}

function formatCountList(entries: readonly DigestCountEntry[], max = 3): string {
  return entries
    .filter((e) => e.count > 0)
    .slice(0, max)
    .map((e) => `${e.count} ${e.label}`)
    .join(', ');
}

function truncateClean(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

function formatPickLine(pick: DigestPickItem, maxTitleLen = 36, maxCompanyLen = 22): string {
  const title = truncateClean(cleanJobFieldText(pick.title, 'title') || pick.title, maxTitleLen);
  const company = truncateClean(
    cleanJobFieldText(pick.company, 'company') || pick.company,
    maxCompanyLen,
  );
  const loc = pick.remote
    ? 'Remote'
    : truncateClean(cleanJobFieldText(pick.location, 'location') || 'Remote', 18);
  const scorePart = pick.score !== null ? `, ${Math.round(pick.score)}` : '';
  const senPart =
    pick.seniority && pick.seniority !== 'unknown'
      ? ` [${pick.seniority}]`
      : pick.experienceText
        ? ` [${pick.experienceText}]`
        : '';
  const skillsPart =
    pick.keySkills && pick.keySkills.length > 0
      ? ` (${pick.keySkills.slice(0, 2).join('/')})`
      : '';
  return `${pick.itemNumber}. ${title}${senPart} - ${company}, ${loc}${scorePart}${skillsPart}, ${pick.postedFriendly}`;
}

/**
 * Deterministically renders plain-text digest message(s) from backend counts and picks.
 * Guarantees each message stays under ~700 characters, splits into at most 2 ordered
 * messages when needed, uses zero markdown, and never leaks raw UUIDs.
 */
export function renderDigestMessages(
  summary: DigestSummary,
  picks: readonly DigestPickItem[],
  options?: { maxCharsPerMessage?: number; topPicksCount?: number },
): string[] {
  const maxChars = Math.max(350, Math.min(800, options?.maxCharsPerMessage ?? 700));
  const topN = Math.max(1, Math.min(5, options?.topPicksCount ?? 5));

  const newSplit =
    summary.newTotal > 0
      ? `${summary.newTotal} new (${summary.newToday} today, ${summary.newEarlier} earlier)`
      : '0 new';
  const line1 = `Found ${summary.found.toLocaleString('en-US')} jobs from ${summary.sourcesCount} source${summary.sourcesCount === 1 ? '' : 's'} (${newSplit}).`;
  const line2 = `After filters: ${summary.passedGate} fit. ${summary.aboveThreshold} above your bar of ${summary.applyThreshold} (${summary.reviewBandCount} in review ${summary.reviewThreshold}-${Math.max(summary.reviewThreshold, summary.applyThreshold - 1)}).`;

  const breakdownParts: string[] = [];
  const rolesStr = formatCountList(summary.roleBreakdown, 3);
  if (rolesStr) breakdownParts.push(`Roles: ${rolesStr}`);
  const senStr = formatCountList(summary.seniorityBreakdown, 2);
  if (senStr) breakdownParts.push(`Level: ${senStr}`);
  const modeStr = formatCountList(summary.workModeBreakdown, 2);
  if (modeStr) breakdownParts.push(`Mode: ${modeStr}`);
  const srcStr = formatCountList(summary.sourceBreakdown, 2);
  if (srcStr) breakdownParts.push(`Sources: ${srcStr}`);
  if (summary.freshnessToday > 0 || summary.freshnessLast3Days > 0) {
    breakdownParts.push(
      `Posted: ${summary.freshnessToday} today, ${summary.freshnessLast3Days} last 3d`,
    );
  }
  const line3 = breakdownParts.length > 0 ? `${breakdownParts.join('. ')}.` : '';

  const line4 =
    summary.rejectedCount > 0
      ? `Rejected ${summary.rejectedCount}${
          summary.topRejectionReasons.length > 0
            ? `: ${summary.topRejectionReasons
                .slice(0, 2)
                .map((r) => `${r.label} (${r.count})`)
                .join(', ')}`
            : ''
        }.`
      : '';

  const unverifiedLine =
    (summary.unverifiedCount ?? 0) > 0
      ? `Unverified experience (missing years/level): ${summary.unverifiedCount} held out of approvals.`
      : '';

  const warningLine =
    summary.warnings.length > 0
      ? truncateClean(`Warning: ${summary.warnings.slice(0, 2).join('; ')}.`, 160)
      : '';

  const modeHeader = summary.modeLabel ? truncateClean(`Mode: ${summary.modeLabel}.`, 110) : '';
  const summaryLines = [line1, line2, line3, line4, unverifiedLine, warningLine, modeHeader].filter(
    Boolean,
  );

  const visiblePicks = picks.slice(0, topN);
  const pickLines =
    visiblePicks.length > 0
      ? ['Top picks:', ...visiblePicks.map((p) => formatPickLine(p))]
      : ['No roles passed your filters in this run.'];

  const firstRoleLabel = summary.roleBreakdown[0]?.label;
  const replyHint =
    visiblePicks.length > 0
      ? `Reply: "details 1${visiblePicks.length > 1 ? ' and 2' : ''}", "tailor ${visiblePicks.length > 1 ? `the top ${Math.min(5, visiblePicks.length)}` : '1'}", or ${
          firstRoleLabel ? `"only ${firstRoleLabel}"` : '"only remote"'
        }.`
      : 'Reply: "status" or ask to adjust filters or sources.';

  const fullSingle = sanitizePlainPhoneText([...summaryLines, ...pickLines, replyHint].join('\n'));
  if (fullSingle.length <= maxChars) {
    return [fullSingle];
  }

  // Split cleanly into 2 ordered messages <= maxChars each
  const compactBreakdown = [
    rolesStr ? `Roles: ${rolesStr}` : '',
    summary.freshnessToday > 0 || summary.freshnessLast3Days > 0
      ? `Posted: ${summary.freshnessToday} today, ${summary.freshnessLast3Days} last 3d`
      : '',
    modeStr ? `Mode: ${modeStr}` : '',
  ]
    .filter(Boolean)
    .join('. ');

  const msg1Candidates = [
    line1,
    line2,
    compactBreakdown ? `${compactBreakdown}.` : '',
    line4,
    warningLine,
  ].filter(Boolean);
  let msg1 = sanitizePlainPhoneText(msg1Candidates.join('\n'));
  if (msg1.length > maxChars) {
    msg1 = truncateClean(
      sanitizePlainPhoneText([line1, line2, line4 || warningLine].filter(Boolean).join('\n')),
      maxChars,
    );
  }

  const buildMsg2 = (maxPicks: number, titleLen: number, companyLen: number): string => {
    const subset = visiblePicks.slice(0, maxPicks);
    const lines = [
      'Top picks:',
      ...subset.map((p) => formatPickLine(p, titleLen, companyLen)),
      replyHint,
    ];
    return sanitizePlainPhoneText(lines.join('\n'));
  };

  let msg2 = buildMsg2(visiblePicks.length, 34, 20);
  if (msg2.length > maxChars) {
    msg2 = buildMsg2(visiblePicks.length, 26, 16);
  }
  if (msg2.length > maxChars && visiblePicks.length > 3) {
    msg2 = buildMsg2(Math.min(4, visiblePicks.length), 24, 15);
  }
  if (msg2.length > maxChars) {
    msg2 = truncateClean(msg2, maxChars);
  }

  return [msg1, msg2];
}

export function computeFriendlyDigestPostedLabel(
  postedAt: string | null | undefined,
  sourcePostedText: string | null | undefined,
  timeZone?: string,
  nowMs?: number,
): string {
  return formatFriendlyPostedDate(postedAt, sourcePostedText, timeZone, nowMs);
}

export interface JobDetailCardData {
  itemNumber?: number | null;
  title: string;
  company: string;
  location: string;
  workType: string;
  postedFriendly: string;
  source: string;
  score: number | null;
  band?: string | null;
  reasons: readonly string[];
  matchesLine: string;
  missingLine: string;
  resumeName: string;
  url: string;
}

/**
 * Renders a concise plain-text Details card for a single job (one message per job).
 */
export function renderJobDetailCard(card: JobDetailCardData): string {
  const cleanTitle = cleanJobFieldText(card.title, 'title') || card.title;
  const cleanCompany = cleanJobFieldText(card.company, 'company') || card.company;
  const cleanLocation = cleanJobFieldText(card.location, 'location') || 'See posting';
  const refPrefix = card.itemNumber ? `${card.itemNumber}. ` : '';
  const scoreStr =
    card.score !== null
      ? `${Math.round(card.score)}/100${card.band ? ` (${card.band})` : ''}`
      : 'unscored';
  const topReasons = card.reasons
    .map((r) => cleanJobFieldText(r, 'snippet'))
    .filter(Boolean)
    .slice(0, 3);
  const nextStepHint = card.itemNumber
    ? `Next: "apply to ${card.itemNumber}", "tailor ${card.itemNumber}", or "skip ${card.itemNumber}"`
    : 'Next: Open Dashboard Approvals or ask to tailor/apply.';

  const lines = [
    `${refPrefix}${cleanTitle} - ${cleanCompany}`,
    `${cleanLocation} (${card.workType}) | ${card.postedFriendly} | ${card.source}`,
    `Score: ${scoreStr}`,
    topReasons.length > 0 ? `Why: ${truncateClean(topReasons.join('; '), 220)}` : '',
    `Matches: ${truncateClean(card.matchesLine || 'Relevant role alignment', 180)}`,
    `Missing: ${truncateClean(card.missingLine || 'None noted', 180)}`,
    `Resume: ${truncateClean(card.resumeName || 'Default Resume', 80)}`,
    `Link: ${card.url}`,
    nextStepHint,
  ].filter(Boolean);

  return sanitizePlainPhoneText(lines.join('\n'));
}

export interface GroundingContext {
  allowedUrls: readonly string[];
  allowedNumbers: readonly string[];
  allowedTitles?: readonly string[];
}

export interface OutgoingVerificationResult {
  ok: boolean;
  violations: string[];
  foundUrls: string[];
  unverifiedUrls: string[];
  unverifiedNumbers: string[];
}

const EXTRACT_URL_RE = /https?:\/\/[^\s<>()]+/gi;
const EXTRACT_NUMBER_RE = /\b\d+(?:\.\d+)?\b/g;

/**
 * Extracts grounded numbers, canonical URLs, and cleaned titles from arbitrary backend JSON payloads
 * so post-generation verification proves the agent did not invent counts, scores, or links.
 */
export function collectGroundingFromBackendPayloads(
  payloads: readonly unknown[],
): GroundingContext {
  const urls = new Set<string>();
  const numbers = new Set<string>(['1', '2', '3', '4', '5', '15']);
  const titles = new Set<string>();

  const walk = (node: unknown, keyHint?: string): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'number' && Number.isFinite(node)) {
      numbers.add(String(node));
      numbers.add(String(Math.round(node)));
      return;
    }
    if (typeof node === 'string') {
      const urlMatches = node.match(EXTRACT_URL_RE);
      if (urlMatches) {
        for (const raw of urlMatches) {
          const cleaned = raw.replace(/[.,;:!?)\]]+$/, '');
          urls.add(canonicalizeJobUrl(cleaned).toLowerCase());
          urls.add(cleaned.toLowerCase());
        }
      }
      const numMatches = node.match(EXTRACT_NUMBER_RE);
      if (numMatches) {
        for (const n of numMatches) numbers.add(n);
      }
      if (keyHint && /title/i.test(keyHint)) {
        const cleanTitle = cleanJobFieldText(node, 'title');
        if (cleanTitle) titles.add(cleanTitle.toLowerCase());
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyHint);
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, k);
      }
    }
  };

  for (const p of payloads) {
    walk(p);
  }

  return {
    allowedUrls: Array.from(urls),
    allowedNumbers: Array.from(numbers),
    allowedTitles: Array.from(titles),
  };
}

/**
 * Post-generation verifier: proves every URL, multi-digit/metric number, and lack of raw UUIDs
 * matches the backend tool results that produced the message.
 */
export function verifyOutgoingReply(
  text: string,
  grounding: GroundingContext,
): OutgoingVerificationResult {
  const violations: string[] = [];
  if (containsRawUuid(text)) {
    violations.push('raw_uuid_leaked');
  }

  const allowedUrlSet = new Set(
    grounding.allowedUrls.flatMap((u) => [u.toLowerCase(), canonicalizeJobUrl(u).toLowerCase()]),
  );
  const foundUrls: string[] = [];
  const unverifiedUrls: string[] = [];
  for (const rawMatch of text.match(EXTRACT_URL_RE) ?? []) {
    const cleaned = rawMatch.replace(/[.,;:!?)\]]+$/, '');
    foundUrls.push(cleaned);
    const norm = canonicalizeJobUrl(cleaned).toLowerCase();
    if (!allowedUrlSet.has(cleaned.toLowerCase()) && !allowedUrlSet.has(norm)) {
      unverifiedUrls.push(cleaned);
      violations.push(`unverified_url:${cleaned}`);
    }
  }

  const allowedNumSet = new Set(grounding.allowedNumbers);
  const unverifiedNumbers: string[] = [];
  // Strip verified URLs before checking numeric tokens so query/path IDs inside verified URLs don't trigger false positives
  let textWithoutUrls = text;
  for (const u of foundUrls) {
    textWithoutUrls = textWithoutUrls.split(u).join(' ');
  }
  const numMatches = textWithoutUrls.match(EXTRACT_NUMBER_RE) ?? [];
  for (const num of numMatches) {
    const numeric = Number(num);
    // Allow tiny conversational list ordinals 1..10 cleanly; verify all scores, counts, years, codes
    if (numeric <= 10 && !num.includes('.')) continue;
    if (!allowedNumSet.has(num)) {
      unverifiedNumbers.push(num);
      violations.push(`unverified_number:${num}`);
    }
  }

  if (grounding.allowedTitles && grounding.allowedTitles.length > 0) {
    const allowedSet = new Set(grounding.allowedTitles.map((t) => t.toLowerCase()));
    const titleLineRe = /^\d+\.\s+(.+?)\s+-\s+/gm;
    let m: RegExpExecArray | null;
    while ((m = titleLineRe.exec(text)) !== null) {
      const mentioned = cleanJobFieldText(m[1] ?? '', 'title')
        .replace(/\.\.\.$/, '')
        .trim()
        .toLowerCase();
      if (
        mentioned.length >= 3 &&
        !Array.from(allowedSet).some(
          (t) => t === mentioned || t.startsWith(mentioned) || mentioned.startsWith(t),
        )
      ) {
        violations.push(`unverified_title:${mentioned}`);
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    foundUrls,
    unverifiedUrls,
    unverifiedNumbers,
  };
}
