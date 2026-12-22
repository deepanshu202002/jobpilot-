import {
  containsRawUuid,
  sanitizePlainPhoneText,
  verifyOutgoingReply,
  type GroundingContext,
} from './digest.js';

export type VoiceSlot =
  | 'ack_fast'
  | 'ack_long'
  | 'ack_search'
  | 'ack_apply'
  | 'ack_edit'
  | 'progress'
  | 'result_submitted'
  | 'result_dry_run'
  | 'result_failed'
  | 'result_skipped'
  | 'clarify'
  | 'hold_readback'
  | 'hold_cancelled'
  | 'goodbye_done';

export interface VoiceFallbackEntry {
  id: string;
  slot: VoiceSlot;
  template: string;
}

/**
 * 84 distinct, warm, concise, plain-text slotted phrasings (6 per slot across 14 slots).
 * Used when the fast voice LLM times out (~2s), errors, or repeats recent assistant phrasing.
 * Never includes corporate filler, markdown, UUIDs, or confirmation codes.
 */
export const VOICE_FALLBACK_POOL: readonly VoiceFallbackEntry[] = [
  // ack_fast (6) — compatible with natural quick-ack wording
  { id: 'af_1', slot: 'ack_fast', template: 'Give me a moment, looking into that.' },
  { id: 'af_2', slot: 'ack_fast', template: 'Sure thing, pulling that up now.' },
  { id: 'af_3', slot: 'ack_fast', template: 'Working on it, back in a bit.' },
  { id: 'af_4', slot: 'ack_fast', template: 'Checking on that for you now.' },
  { id: 'af_5', slot: 'ack_fast', template: 'Let me grab the details on that.' },
  { id: 'af_6', slot: 'ack_fast', template: 'On it right now, give me a second.' },

  // ack_long (6)
  { id: 'al_1', slot: 'ack_long', template: 'Taking a quick look, this one might take a minute.' },
  { id: 'al_2', slot: 'ack_long', template: 'Got it, running this in the background and will text once it wraps.' },
  { id: 'al_3', slot: 'ack_long', template: 'On that now. I will ping you as soon as there is news.' },
  { id: 'al_4', slot: 'ack_long', template: 'Starting this up — hang tight for a short update.' },
  { id: 'al_5', slot: 'ack_long', template: 'Working through that now, no need to keep checking.' },
  { id: 'al_6', slot: 'ack_long', template: 'I am on this. Will send back the short version once finished.' },

  // ack_search (6)
  { id: 'as_1', slot: 'ack_search', template: 'Scanning your sources for {query} now.' },
  { id: 'as_2', slot: 'ack_search', template: 'Pulling fresh listings for {query}, give me a bit.' },
  { id: 'as_3', slot: 'ack_search', template: 'Looking through jobs for {query} and ranking the strongest ones.' },
  { id: 'as_4', slot: 'ack_search', template: 'Checking what came in today for {query}.' },
  { id: 'as_5', slot: 'ack_search', template: 'Kicking off a fresh search for {query}.' },
  { id: 'as_6', slot: 'ack_search', template: 'Hunting for solid {query} matches right now.' },

  // ack_apply (6)
  { id: 'aa_1', slot: 'ack_apply', template: 'Lining up your {title} application at {company}.' },
  { id: 'aa_2', slot: 'ack_apply', template: 'Prepping everything for {company} ({title}) now.' },
  { id: 'aa_3', slot: 'ack_apply', template: 'Got it, heading to {company} for the {title} role.' },
  { id: 'aa_4', slot: 'ack_apply', template: 'Getting {title} at {company} ready with {resume}.' },
  { id: 'aa_5', slot: 'ack_apply', template: 'Opening {company} for {title} in the background.' },
  { id: 'aa_6', slot: 'ack_apply', template: 'Putting your {title} submission together for {company}.' },

  // ack_edit (6)
  { id: 'ae_1', slot: 'ack_edit', template: 'Making that tweak for {company} now.' },
  { id: 'ae_2', slot: 'ack_edit', template: 'Updating your {title} draft with those edits.' },
  { id: 'ae_3', slot: 'ack_edit', template: 'Reworking the {company} resume based on what you said.' },
  { id: 'ae_4', slot: 'ack_edit', template: 'Sure, tightening that draft up for {title}.' },
  { id: 'ae_5', slot: 'ack_edit', template: 'Switching that around for {company}, one moment.' },
  { id: 'ae_6', slot: 'ack_edit', template: 'Refreshing the {title} tailored copy now.' },

  // progress (6)
  { id: 'pr_1', slot: 'progress', template: 'Still going on {task} — halfway through.' },
  { id: 'pr_2', slot: 'progress', template: 'Quick update: {task} is still moving along.' },
  { id: 'pr_3', slot: 'progress', template: 'Making steady progress on {task}, almost there.' },
  { id: 'pr_4', slot: 'progress', template: '{task} is taking a touch longer than usual, still running.' },
  { id: 'pr_5', slot: 'progress', template: 'Still crunching through {task}; I will share the result shortly.' },
  { id: 'pr_6', slot: 'progress', template: 'Checking in — {task} is actively running right now.' },

  // result_submitted (6)
  { id: 'rs_1', slot: 'result_submitted', template: 'Done. Sent {title} to {company} with {resume}.{link}' },
  { id: 'rs_2', slot: 'result_submitted', template: 'All set — your {title} application went to {company} using {resume}.{link}' },
  { id: 'rs_3', slot: 'result_submitted', template: 'Submitted to {company} for {title} ({resume}).{link}' },
  { id: 'rs_4', slot: 'result_submitted', template: 'Wrapped up {company}: {title} is in with {resume}.{link}' },
  { id: 'rs_5', slot: 'result_submitted', template: 'Your {title} application is now in at {company} using {resume}.{link}' },
  { id: 'rs_6', slot: 'result_submitted', template: 'Just submitted {title} at {company} with {resume}.{link}' },

  // result_dry_run (6)
  { id: 'rd_1', slot: 'result_dry_run', template: 'Saved a dry-run preview for {title} at {company} with {resume}. Nothing submitted.{link}' },
  { id: 'rd_2', slot: 'result_dry_run', template: 'Live mode is off, so I prepared a preview for {title} at {company} ({resume}) without sending.{link}' },
  { id: 'rd_3', slot: 'result_dry_run', template: 'Filled a test draft for {company} ({title}) using {resume}. Not submitted.{link}' },
  { id: 'rd_4', slot: 'result_dry_run', template: 'Preview ready for {title} at {company} with {resume}; kept it unsubmitted.{link}' },
  { id: 'rd_5', slot: 'result_dry_run', template: 'Did a dry run on {title} at {company} ({resume}). Nothing went out yet.{link}' },
  { id: 'rd_6', slot: 'result_dry_run', template: 'Staged the {company} draft for {title} with {resume}. Live submit is off.{link}' },

  // result_failed (6)
  { id: 'rf_1', slot: 'result_failed', template: 'Could not finish {title} at {company}: {reason}.' },
  { id: 'rf_2', slot: 'result_failed', template: 'Hit a snag on {company} ({title}): {reason}.' },
  { id: 'rf_3', slot: 'result_failed', template: '{title} at {company} stopped before finishing — {reason}.' },
  { id: 'rf_4', slot: 'result_failed', template: 'Ran into an issue with {company}: {reason}.' },
  { id: 'rf_5', slot: 'result_failed', template: 'No luck submitting {title} to {company} yet ({reason}).' },
  { id: 'rf_6', slot: 'result_failed', template: 'Paused {title} at {company} because {reason}.' },

  // result_skipped (6)
  { id: 'sk_1', slot: 'result_skipped', template: 'Skipped {title} at {company}.' },
  { id: 'sk_2', slot: 'result_skipped', template: 'Crossing {company} ({title}) off your list.' },
  { id: 'sk_3', slot: 'result_skipped', template: 'Got it, dropped {title} at {company}.' },
  { id: 'sk_4', slot: 'result_skipped', template: 'Passing on {title} at {company} for you.' },
  { id: 'sk_5', slot: 'result_skipped', template: 'Marked {company} ({title}) as skipped.' },
  { id: 'sk_6', slot: 'result_skipped', template: 'Okay, leaving {title} at {company} out.' },

  // clarify (6)
  { id: 'cl_1', slot: 'clarify', template: 'Quick check — which one did you mean: {options}?' },
  { id: 'cl_2', slot: 'clarify', template: 'Before I act, do you want {options}?' },
  { id: 'cl_3', slot: 'clarify', template: 'Just to be sure: should I go with {options}?' },
  { id: 'cl_4', slot: 'clarify', template: 'A couple things are open right now. Did you mean {options}?' },
  { id: 'cl_5', slot: 'clarify', template: 'Confirming which role you had in mind: {options}?' },
  { id: 'cl_6', slot: 'clarify', template: 'Want me to apply to {options}, or were you referring to something else?' },

  // hold_readback (6)
  { id: 'hr_1', slot: 'hold_readback', template: 'About to send {title} at {company} with {resume} in {seconds}s. Say stop if you want me to wait.' },
  { id: 'hr_2', slot: 'hold_readback', template: 'Sending {title} to {company} ({resume}) in {seconds} seconds. Tell me to hold on if anything looks off.' },
  { id: 'hr_3', slot: 'hold_readback', template: 'Ready to submit {title} at {company} with {resume}. Waiting {seconds}s in case you want to cancel.' },
  { id: 'hr_4', slot: 'hold_readback', template: 'Heading to final submit for {title} at {company} ({resume}) in {seconds}s — say wait to pause.' },
  { id: 'hr_5', slot: 'hold_readback', template: 'One quick pause ({seconds}s) before sending {title} at {company} using {resume}. Reply hold on to stop.' },
  { id: 'hr_6', slot: 'hold_readback', template: 'Submitting {title} to {company} with {resume} in {seconds}s unless you tell me to hold.' },

  // hold_cancelled (6)
  { id: 'hc_1', slot: 'hold_cancelled', template: 'Held off on {title} at {company}. Nothing was submitted.' },
  { id: 'hc_2', slot: 'hold_cancelled', template: 'Stopped in time — did not send {title} to {company}.' },
  { id: 'hc_3', slot: 'hold_cancelled', template: 'Cancelled the submit for {company} ({title}). Everything is still waiting.' },
  { id: 'hc_4', slot: 'hold_cancelled', template: 'Paused {title} at {company}. Nothing went out.' },
  { id: 'hc_5', slot: 'hold_cancelled', template: 'Good catch, stopped before sending {title} at {company}.' },
  { id: 'hc_6', slot: 'hold_cancelled', template: 'Backed out of submitting {title} to {company}; let me know when you want changes or to send.' },

  // goodbye_done (6)
  { id: 'gd_1', slot: 'goodbye_done', template: 'All caught up for now. Text anytime.' },
  { id: 'gd_2', slot: 'goodbye_done', template: 'Nothing else pending on my end — ping me whenever.' },
  { id: 'gd_3', slot: 'goodbye_done', template: 'You are all set. I will keep an eye on new roles.' },
  { id: 'gd_4', slot: 'goodbye_done', template: 'Done for now. Reach out when you want the next batch.' },
  { id: 'gd_5', slot: 'goodbye_done', template: 'That wraps things up here. Catch you later.' },
  { id: 'gd_6', slot: 'goodbye_done', template: 'Quiet for now — I will message if something strong pops up.' },
];

export const VOICE_BLOCKLIST_PATTERNS: readonly RegExp[] = [
  /\bi have received your request\b/i,
  /\bprocessing your request\b/i,
  /\byour request has been\b/i,
  /\bplease be advised\b/i,
  /\bas an ai\b/i,
  /\bi am an ai language model\b/i,
  /\bthank you for your patience\b/i,
  /\bhow may i assist you today\b/i,
  /\b\[approval needed/i,
  /\breply\s+['"]?yes\s+\d{4}/i,
  /\bconfirmation\s+code\b/i,
];

const STACK_TRACE_RE = /\n\s*at\s+[\w$.<>]+\s*\([^)]*:\d+:\d+\)/;
const WINDOWS_PATH_RE = /[A-Za-z]:\\(?:Users|Program Files|Windows|jobpilot)[^\s"']*/i;
const POSIX_HOME_PATH_RE = /\/(?:Users|home|var\/folders|tmp)\/[^\s"']+/;
const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._-]{20,}|ghp_[A-Za-z0-9]{20,}|ck_[A-Za-z0-9_]{16,})\b/;

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

export function getFourWordOpener(text: string): string {
  const words = normalizeWords(text);
  if (words.length < 4) return words.join(' ');
  return words.slice(0, 4).join(' ');
}

function buildNgrams(words: readonly string[], n = 3): Set<string> {
  const out = new Set<string>();
  if (words.length < n) {
    if (words.length > 0) out.add(words.join(' '));
    return out;
  }
  for (let i = 0; i <= words.length - n; i += 1) {
    out.add(words.slice(i, i + n).join(' '));
  }
  return out;
}

export function computeNgramOverlap(a: string, b: string, n = 3): number {
  const wa = normalizeWords(a);
  const wb = normalizeWords(b);
  if (wa.length === 0 || wb.length === 0) return 0;
  const sa = buildNgrams(wa, n);
  const sb = buildNgrams(wb, n);
  if (sa.size === 0 || sb.size === 0) return 0;
  let shared = 0;
  for (const g of sa) {
    if (sb.has(g)) shared += 1;
  }
  return shared / Math.min(sa.size, sb.size);
}

export interface RepetitionCheckResult {
  repetitive: boolean;
  reason: 'repeated_opener' | 'high_ngram_overlap' | null;
  matchedText: string | null;
  overlapScore: number;
}

export function checkRepetition(
  candidate: string,
  recentAssistantMessages: readonly string[],
  options?: { overlapThreshold?: number; maxHistory?: number },
): RepetitionCheckResult {
  const threshold = options?.overlapThreshold ?? 0.45;
  const history = recentAssistantMessages.slice(-(options?.maxHistory ?? 30));
  const candOpener = getFourWordOpener(candidate);
  let maxOverlap = 0;

  for (const prev of history) {
    const prevOpener = getFourWordOpener(prev);
    if (candOpener.split(' ').length >= 4 && candOpener === prevOpener) {
      return {
        repetitive: true,
        reason: 'repeated_opener',
        matchedText: prev,
        overlapScore: 1,
      };
    }
    const overlap = computeNgramOverlap(candidate, prev, 3);
    if (overlap > maxOverlap) maxOverlap = overlap;
    if (overlap >= threshold) {
      return {
        repetitive: true,
        reason: 'high_ngram_overlap',
        matchedText: prev,
        overlapScore: overlap,
      };
    }
  }

  return {
    repetitive: false,
    reason: null,
    matchedText: null,
    overlapScore: maxOverlap,
  };
}

export function checkVoiceBlocklist(text: string): string[] {
  const hits: string[] = [];
  for (const re of VOICE_BLOCKLIST_PATTERNS) {
    if (re.test(text)) {
      hits.push(re.source);
    }
  }
  return hits;
}

export interface PlainTextSafetyResult {
  ok: boolean;
  cleanedText: string;
  issues: string[];
}

/**
 * Strips markdown, accidental UUIDs, stack traces, local file paths, and secret tokens,
 * and reports any issues found so callers can regenerate or fall back safely.
 */
export function scrubAndCheckPlainText(text: string): PlainTextSafetyResult {
  const issues: string[] = [];
  if (containsRawUuid(text)) issues.push('raw_uuid');
  if (STACK_TRACE_RE.test(text)) issues.push('stack_trace');
  if (WINDOWS_PATH_RE.test(text) || POSIX_HOME_PATH_RE.test(text)) issues.push('local_path');
  if (SECRET_TOKEN_RE.test(text)) issues.push('secret_token');
  if (/\*\*|__|```|^#{1,6}\s/m.test(text)) issues.push('markdown');
  const blockHits = checkVoiceBlocklist(text);
  for (const h of blockHits) issues.push(`blocklist:${h}`);

  // Preserve valid URLs before running UUID redaction so clickable links stay intact.
  const savedUrls: string[] = [];
  let protectedText = text.replace(/https?:\/\/[^\s)>"']+/g, (url) => {
    const token = `\u0000JPURL${savedUrls.length}\u0000`;
    savedUrls.push(url);
    return token;
  });

  protectedText = protectedText
    .replace(STACK_TRACE_RE, '')
    .replace(WINDOWS_PATH_RE, '[path]')
    .replace(POSIX_HOME_PATH_RE, '[path]')
    .replace(SECRET_TOKEN_RE, '[redacted]')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\|(?:\s*:?-{2,}:?\s*\|)+/g, '');

  let cleaned = sanitizePlainPhoneText(protectedText);
  savedUrls.forEach((url, idx) => {
    cleaned = cleaned.replace(`\u0000JPURL${idx}\u0000`, url);
  });

  return {
    ok: issues.length === 0,
    cleanedText: cleaned.trim(),
    issues,
  };
}

/**
 * Splits plain text into at most `maxMessages` messages (default 2), each <= `maxChars` (default 700).
 */
export function splitPlainTextMessages(
  text: string,
  maxChars = 700,
  maxMessages = 2,
): string[] {
  const clean = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const hardCap = maxChars * maxMessages;
  const trimmed =
    clean.length <= hardCap
      ? clean
      : `${clean.slice(0, Math.max(1, hardCap - 3)).trimEnd()}...`;

  const out: string[] = [];
  let remaining = trimmed;
  while (remaining.length > 0 && out.length < maxMessages) {
    if (remaining.length <= maxChars || out.length === maxMessages - 1) {
      out.push(
        remaining.length <= maxChars
          ? remaining.trim()
          : `${remaining.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`,
      );
      break;
    }
    const window = remaining.slice(0, maxChars);
    let cut = window.lastIndexOf('\n\n');
    if (cut < Math.floor(maxChars * 0.4)) cut = window.lastIndexOf('\n');
    if (cut < Math.floor(maxChars * 0.4)) cut = window.lastIndexOf('. ');
    if (cut < Math.floor(maxChars * 0.4)) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = maxChars;
    const chunk = remaining.slice(0, cut + (window[cut] === '.' ? 1 : 0)).trim();
    if (chunk) out.push(chunk);
    remaining = remaining.slice(cut + (window[cut] === '.' ? 1 : 0)).trim();
  }
  return out.filter(Boolean).slice(0, maxMessages);
}

function renderSlotTemplate(template: string, vars?: Record<string, string | number | undefined>): string {
  return template
    .replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
      const val = vars?.[key];
      return val !== undefined && val !== null ? String(val) : '';
    })
    .replace(/\s+\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Stateful selector over the 84-entry fallback pool guaranteeing zero repeats across
 * the last 20 selections (unless the slot itself is smaller and every entry was used recently).
 */
export class VoiceFallbackPool {
  private readonly recentIds: string[] = [];
  private cursor = 0;

  constructor(
    private readonly entries: readonly VoiceFallbackEntry[] = VOICE_FALLBACK_POOL,
    private readonly noRepeatWindow = 20,
  ) {}

  pick(
    slot: VoiceSlot,
    vars?: Record<string, string | number | undefined>,
    avoidRecentAssistant?: readonly string[],
  ): { id: string; text: string } {
    const candidates = this.entries.filter((e) => e.slot === slot);
    if (candidates.length === 0) {
      throw new Error(`No voice fallback entries configured for slot "${slot}"`);
    }

    const recentSet = new Set(this.recentIds.slice(-this.noRepeatWindow));
    let pool = candidates.filter((c) => !recentSet.has(c.id));
    if (pool.length === 0) {
      // Fallback gracefully when a single slot is called >6 times in 20 picks: choose least recently used.
      pool = [...candidates].sort((a, b) => this.recentIds.indexOf(a.id) - this.recentIds.indexOf(b.id));
    }

    // Prefer a candidate that also avoids repeating the last 30 assistant messages.
    let chosen: VoiceFallbackEntry | null = null;
    if (avoidRecentAssistant && avoidRecentAssistant.length > 0) {
      for (let i = 0; i < pool.length; i += 1) {
        const idx = (this.cursor + i) % pool.length;
        const cand = pool[idx]!;
        const rendered = renderSlotTemplate(cand.template, vars);
        if (!checkRepetition(rendered, avoidRecentAssistant).repetitive) {
          chosen = cand;
          this.cursor = idx + 1;
          break;
        }
      }
    }

    if (!chosen) {
      chosen = pool[this.cursor % pool.length]!;
      this.cursor += 1;
    }

    this.recentIds.push(chosen.id);
    if (this.recentIds.length > Math.max(this.noRepeatWindow * 2, 40)) {
      this.recentIds.splice(0, this.recentIds.length - Math.max(this.noRepeatWindow * 2, 40));
    }

    return {
      id: chosen.id,
      text: renderSlotTemplate(chosen.template, vars),
    };
  }

  getRecentIds(): string[] {
    return [...this.recentIds];
  }
}

export interface ComposeAssistantMessageInput {
  slot: VoiceSlot;
  vars?: Record<string, string | number | undefined>;
  userMessage?: string;
  intent?: string;
  openProposalsSummary?: string[];
  recentTurns?: Array<{ role: 'user' | 'assistant'; text: string }>;
  recentAssistantMessages?: string[];
  voiceGuide?: string;
  facts?: Record<string, unknown>;
  grounding?: GroundingContext;
  fallbackPool?: VoiceFallbackPool;
  generateFn?: (prompt: string, signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
  maxRegenerations?: number;
  maxCharsPerMessage?: number;
  maxMessages?: number;
}

export interface ComposeAssistantMessageResult {
  text: string;
  messages: string[];
  source: 'llm' | 'fallback';
  fallbackId: string | null;
  attempts: number;
  rejectedReasons: string[];
  groundingOk: boolean;
}

function buildVoicePrompt(
  input: ComposeAssistantMessageInput,
  feedback: string | null,
): string {
  const recentTurnsStr = (input.recentTurns ?? [])
    .slice(-10)
    .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.text.slice(0, 220)}`)
    .join('\n');
  const avoidedOpeners = (input.recentAssistantMessages ?? [])
    .slice(-30)
    .map((m) => getFourWordOpener(m))
    .filter(Boolean);
  const uniqueAvoided = Array.from(new Set(avoidedOpeners)).slice(-15);

  return [
    input.voiceGuide?.trim() ||
      'Write a short, warm, natural plain-text iMessage reply. No markdown, no UUIDs, no corporate filler.',
    '',
    `Scenario slot: ${input.slot}`,
    ...(input.intent ? [`Detected intent: ${input.intent}`] : []),
    ...(input.userMessage ? [`Latest user message: ${input.userMessage}`] : []),
    ...(input.openProposalsSummary?.length
      ? [`Open proposals:\n${input.openProposalsSummary.slice(0, 5).map((p) => `- ${p}`).join('\n')}`]
      : []),
    ...(input.facts ? [`Verified backend facts (copy numbers/names/URLs verbatim):\n${JSON.stringify(input.facts)}`] : []),
    ...(recentTurnsStr ? [`Recent conversation:\n${recentTurnsStr}`] : []),
    ...(uniqueAvoided.length > 0
      ? [`Do NOT start with any of these recent openers:\n${uniqueAvoided.join(' | ')}`]
      : []),
    ...(feedback ? [`\nPrevious draft rejected because: ${feedback}. Write a clearly different draft.`] : []),
    '\nReturn ONLY the plain-text reply (under 700 chars).',
  ].join('\n');
}

async function runWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`voice_timeout_${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function composeAssistantMessage(
  input: ComposeAssistantMessageInput,
): Promise<ComposeAssistantMessageResult> {
  const maxAttempts = 1 + (input.maxRegenerations ?? 2);
  const timeoutMs = input.timeoutMs ?? 2_000;
  const maxChars = input.maxCharsPerMessage ?? 700;
  const maxMessages = input.maxMessages ?? 2;
  const recentAssistant = input.recentAssistantMessages ?? [];
  const rejectedReasons: string[] = [];
  let feedback: string | null = null;
  let attempts = 0;

  if (input.generateFn) {
    for (let i = 0; i < maxAttempts; i += 1) {
      attempts += 1;
      let raw = '';
      try {
        const prompt = buildVoicePrompt(input, feedback);
        raw = await runWithTimeout((signal) => input.generateFn!(prompt, signal), timeoutMs);
      } catch (err) {
        rejectedReasons.push(err instanceof Error ? err.message : 'voice_generation_error');
        break;
      }

      const trimmed = raw.trim();
      if (!trimmed) {
        rejectedReasons.push('empty_output');
        feedback = 'output was empty';
        continue;
      }

      const plain = scrubAndCheckPlainText(trimmed);
      if (plain.issues.some((x) => x.startsWith('blocklist:') || x === 'secret_token' || x === 'stack_trace' || x === 'raw_uuid')) {
        const reason = `safety:${plain.issues.join(',')}`;
        rejectedReasons.push(reason);
        feedback = `avoid robotic/unsafe phrasing (${plain.issues.join(', ')})`;
        continue;
      }

      const rep = checkRepetition(plain.cleanedText, recentAssistant);
      if (rep.repetitive) {
        rejectedReasons.push(`repetition:${rep.reason}`);
        feedback =
          rep.reason === 'repeated_opener'
            ? `you repeated an opener ("${getFourWordOpener(plain.cleanedText)}")`
            : 'too similar to a recent message';
        continue;
      }

      if (input.grounding) {
        const g = verifyOutgoingReply(plain.cleanedText, input.grounding);
        if (!g.ok) {
          rejectedReasons.push(`grounding:${g.violations.join(',')}`);
          feedback = `only use verified facts/numbers/URLs (${g.violations.join(', ')})`;
          continue;
        }
      }

      const messages = splitPlainTextMessages(plain.cleanedText, maxChars, maxMessages);
      return {
        text: messages.join('\n\n'),
        messages,
        source: 'llm',
        fallbackId: null,
        attempts,
        rejectedReasons,
        groundingOk: true,
      };
    }
  }

  const pool = input.fallbackPool ?? new VoiceFallbackPool();
  const picked = pool.pick(input.slot, input.vars, recentAssistant);
  const safe = scrubAndCheckPlainText(picked.text);
  const groundingOk = input.grounding ? verifyOutgoingReply(safe.cleanedText, input.grounding).ok : true;
  const messages = splitPlainTextMessages(safe.cleanedText, maxChars, maxMessages);

  return {
    text: messages.join('\n\n'),
    messages,
    source: 'fallback',
    fallbackId: picked.id,
    attempts,
    rejectedReasons,
    groundingOk,
  };
}
