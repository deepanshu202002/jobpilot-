import { z } from 'zod';

export const stage2ScoreSchema = z
  .object({
    fit: z.number().min(0).max(10),
    family: z.enum(['ai_ml', 'swe', 'data', 'apm', 'devops', 'other']),
    must_have_gaps: z.array(z.string()),
    evidence: z
      .array(
        z.object({
          quote: z.string().min(1),
          why: z.string().min(1),
        }),
      )
      .min(2),
    red_flags: z.array(z.string()).default([]),
  })
  .strict();

export type Stage2ScoreOutput = z.infer<typeof stage2ScoreSchema>;

export function squashForQuoteMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripResumeContactDetails(resumeText: string): string {
  return resumeText
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/(?:\+?\d[\d\s\-()]{7,}\d)/g, '[phone]')
    .replace(/https?:\/\/\S+/gi, '[link]');
}

export function truncateJdOnSentenceBoundary(jdText: string, maxChars = 6000): string {
  if (jdText.length <= maxChars) return jdText;
  const slice = jdText.slice(0, maxChars);
  const lastDot = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('\n'));
  return lastDot > maxChars * 0.6 ? slice.slice(0, lastDot + 1).trim() : slice.trim();
}

/**
 * Validates Stage-2 LLM JSON output and verifies at least two verbatim quotes
 * (>= 12 chars each) exist character-for-character in the squashed JD text.
 */
export function validateStage2Score(rawOutput: unknown, jdText: string): Stage2ScoreOutput | null {
  const parsed = stage2ScoreSchema.safeParse(rawOutput);
  if (!parsed.success) return null;
  if (!Number.isFinite(parsed.data.fit)) return null;

  const normJd = squashForQuoteMatch(jdText);
  if (parsed.data.evidence.length < 2) return null;
  for (const item of parsed.data.evidence) {
    const normQuote = squashForQuoteMatch(item.quote);
    if (normQuote.length < 12) return null;
    if (!normJd.includes(normQuote)) return null;
  }
  return parsed.data;
}

export function classifyStage2Fit(
  fit: number,
  applyThreshold = 7.0,
  queueThreshold = 5.0,
): { nextStatus: 'scored' | 'queued' | 'rejected'; rejectReason: string | null } {
  if (fit >= applyThreshold) return { nextStatus: 'scored', rejectReason: null };
  if (fit >= queueThreshold) return { nextStatus: 'queued', rejectReason: null };
  return { nextStatus: 'rejected', rejectReason: 'low_fit' };
}

export async function scoreWithQuoteRetry(params: {
  jdText: string;
  maxRetries?: number;
  applyThreshold?: number;
  queueThreshold?: number;
  runModel: (attempt: number) => Promise<unknown>;
}): Promise<{
  verdict: 'pass' | 'queue' | 'reject' | 'invalid';
  nextStatus: 'scored' | 'queued' | 'rejected' | 'needs_human';
  rejectReason: string | null;
  score: Stage2ScoreOutput | null;
}> {
  const maxRetries = params.maxRetries ?? 1;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const raw = await params.runModel(attempt);
    const valid = validateStage2Score(raw, params.jdText);
    if (valid) {
      const cls = classifyStage2Fit(
        valid.fit,
        params.applyThreshold ?? 7.0,
        params.queueThreshold ?? 5.0,
      );
      return {
        verdict:
          cls.nextStatus === 'scored' ? 'pass' : cls.nextStatus === 'queued' ? 'queue' : 'reject',
        nextStatus: cls.nextStatus,
        rejectReason: cls.rejectReason,
        score: valid,
      };
    }
  }
  return {
    verdict: 'invalid',
    nextStatus: 'needs_human',
    rejectReason: 'quote_validation_failed',
    score: null,
  };
}
