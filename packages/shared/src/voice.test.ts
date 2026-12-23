import { describe, expect, it } from 'vitest';
import {
  VOICE_FALLBACK_POOL,
  VoiceFallbackPool,
  checkRepetition,
  checkVoiceBlocklist,
  composeAssistantMessage,
  scrubAndCheckPlainText,
  splitPlainTextMessages,
} from './voice.js';

describe('Phase 6: Assistant Voice Engine', () => {
  it('ships 60+ clean, non-corporate slotted phrasings with zero repeats across last 20 uses', () => {
    expect(VOICE_FALLBACK_POOL.length).toBeGreaterThanOrEqual(60);

    for (const entry of VOICE_FALLBACK_POOL) {
      expect(checkVoiceBlocklist(entry.template)).toEqual([]);
      const checked = scrubAndCheckPlainText(entry.template);
      expect(checked.ok).toBe(true);
    }

    const pool = new VoiceFallbackPool(VOICE_FALLBACK_POOL, 20);
    const slots = [
      'ack_fast',
      'ack_long',
      'ack_search',
      'ack_apply',
      'ack_edit',
      'progress',
      'result_submitted',
      'result_dry_run',
      'result_failed',
      'result_skipped',
      'clarify',
      'hold_readback',
      'hold_cancelled',
      'goodbye_done',
    ] as const;

    const pickedIds: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const slot = slots[i % slots.length]!;
      pickedIds.push(
        pool.pick(slot, {
          company: 'Swiggy',
          title: 'AI Engineer',
          resume: 'ML',
          seconds: 15,
          query: 'AI',
          task: 'scrape',
          reason: 'timeout',
          options: '1 or 2',
          link: '',
        }).id,
      );
    }
    expect(new Set(pickedIds).size).toBe(20);
  });

  it('detects repeated 4-word openers and high 3-gram overlap across last 30 messages', () => {
    const history = [
      'I just found five strong roles matching your stack today.',
      'Swiggy looks great because of the production RAG requirement.',
    ];

    const sameOpener = checkRepetition('I just found five remote backend roles for you.', history);
    expect(sameOpener.repetitive).toBe(true);
    expect(sameOpener.reason).toBe('repeated_opener');

    const highOverlap = checkRepetition(
      'Notice Swiggy looks great because of the production RAG work.',
      history,
    );
    expect(highOverlap.repetitive).toBe(true);
    expect(highOverlap.reason).toBe('high_ngram_overlap');

    const fresh = checkRepetition('Two fresh openings popped up at Stripe.', history);
    expect(fresh.repetitive).toBe(false);
  });

  it('rejects and regenerates up to twice on repetition, blocklist, or unverified facts, then falls back cleanly', async () => {
    let calls = 0;
    const regenerated = await composeAssistantMessage({
      slot: 'result_submitted',
      vars: { title: 'AI Engineer', company: 'Swiggy', resume: 'ML Resume', link: '' },
      recentAssistantMessages: ['I just sent your application to Stripe today.'],
      facts: { company: 'Swiggy', title: 'AI Engineer', score: 84 },
      grounding: {
        allowedUrls: ['https://example.com/ok'],
        allowedNumbers: ['84'],
        allowedTitles: ['AI Engineer'],
      },
      generateFn: async () => {
        calls += 1;
        if (calls === 1) return 'I just sent your application to Swiggy now.';
        if (calls === 2) return 'I have received your request and submitted Swiggy (score 99).';
        return 'Submitted AI Engineer to Swiggy (match 84). https://example.com/ok';
      },
    });
    expect(calls).toBe(3);
    expect(regenerated.source).toBe('llm');
    expect(regenerated.groundingOk).toBe(true);
    expect(regenerated.rejectedReasons.some((r) => r.startsWith('repetition:'))).toBe(true);
    expect(regenerated.rejectedReasons.some((r) => r.startsWith('safety:'))).toBe(true);

    // Timeout triggers immediate fallback pool selection without hanging
    const started = Date.now();
    const timedOut = await composeAssistantMessage({
      slot: 'ack_fast',
      timeoutMs: 40,
      generateFn: () => new Promise<string>(() => undefined),
    });
    expect(Date.now() - started).toBeLessThan(500);
    expect(timedOut.source).toBe('fallback');
    expect(timedOut.fallbackId).toBeTruthy();
  });

  it('scrubs markdown, UUIDs, stack traces, local paths, and secrets while keeping valid URLs and <=700x2 splits', () => {
    const dirty = [
      '**Update** for job 1e068f7e-40c6-43e9-bb2f-1744d9b7051b',
      'Preview: http://127.0.0.1:4310/jobs/1e068f7e-40c6-43e9-bb2f-1744d9b7051b#tailored-preview',
      'Path: C:\\Users\\example\\secret.txt',
      'Token: sk-1234567890abcdefghijklmnop',
      'Error: boom\n    at doWork (E:/jobpilot/index.ts:12:5)',
    ].join('\n');

    const res = scrubAndCheckPlainText(dirty);
    expect(res.ok).toBe(false);
    expect(res.issues).toEqual(
      expect.arrayContaining(['raw_uuid', 'stack_trace', 'local_path', 'secret_token', 'markdown']),
    );
    expect(res.cleanedText).not.toContain('**');
    expect(res.cleanedText).not.toContain('sk-1234567890');
    expect(res.cleanedText).not.toContain('C:\\Users\\example');
    expect(res.cleanedText).not.toContain('at doWork');
    expect(res.cleanedText).toContain(
      'http://127.0.0.1:4310/jobs/1e068f7e-40c6-43e9-bb2f-1744d9b7051b#tailored-preview',
    );

    const longText = `${'Sentence about a strong matching role in Bengaluru. '.repeat(25)}`;
    const parts = splitPlainTextMessages(longText, 700, 2);
    expect(parts.length).toBe(2);
    expect(parts[0]!.length).toBeLessThanOrEqual(700);
    expect(parts[1]!.length).toBeLessThanOrEqual(700);
  });
});
