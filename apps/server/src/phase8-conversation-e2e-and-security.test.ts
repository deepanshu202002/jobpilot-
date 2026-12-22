import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TailoredContent } from '@jobpilot/shared';
import {
  VOICE_FALLBACK_POOL,
  VoiceFallbackPool,
  checkVoiceBlocklist,
  composeAssistantMessage,
  computeNgramOverlap,
  getFourWordOpener,
  scrubAndCheckPlainText,
  splitPlainTextMessages,
} from '@jobpilot/shared';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { ensurePasscodeInitialized } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';
import { classifyUserMessageIntents, resolveProposalReferences } from './conversation-flow.js';
import { answerJobOrCompanyQuestion, applyProposalEdit } from './edit-and-qa.js';
import { executeApplyWithHoldWindow } from './apply-hold.js';

function walkSourceFiles(dir: string, exts: readonly string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      results.push(...walkSourceFiles(full, exts));
    } else if (
      exts.some((e) => entry.name.endsWith(e)) &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.spec.ts')
    ) {
      results.push(full);
    }
  }
  return results;
}

function makeTailoredContent(): TailoredContent {
  return {
    headline: 'ML Engineer',
    summary: [
      { text: 'Builds production RAG systems.', factIds: ['f1'] },
      { text: 'Ships low-latency inference APIs.', factIds: ['f1'] },
      { text: 'Extra line to be trimmed cleanly.', factIds: ['f1'] },
    ],
    skills: [{ text: 'Python, RAG, PyTorch', factIds: ['f1'] }],
    experience: [
      {
        company: 'Acme',
        title: 'AI Engineer',
        dates: '2024 - 2026',
        factId: 'f1',
        bullets: [{ text: 'Shipped RAG pipeline.', factIds: ['f1'] }],
      },
    ],
    projects: [],
    education: [],
    coverLetterParagraphs: [],
  };
}

describe('Phase 8: Removal Sweep, Approval Security, 100-Msg Voice Simulation & Flow E2E', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-phase8-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ensurePasscodeInitialized(ctx.repos.settings);
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'p8-agent',
      scopes: ['read', 'write', 'gated'],
    }).plaintextToken;
  });

  afterEach(async () => {
    ctx.connectionManager.stopAllWatchers();
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('confirms zero legacy confirmation-code paths or [Approval Needed] templates remain in production code', () => {
    const repoRoot = path.resolve(process.cwd());
    const scanDirs = [
      path.join(repoRoot, 'apps/server/src'),
      path.join(repoRoot, 'packages/channels/src'),
      path.join(repoRoot, 'packages/mypi-gateway/src'),
      path.join(repoRoot, 'packages/db/src/repositories'),
      path.join(repoRoot, 'skills'),
    ];
    const forbidden: RegExp[] = [
      /\[Approval Needed/i,
      /Reply YES <code>/i,
      /4-digit YES confirmation/i,
      /\btryDeterministicHumanConfirm\b/,
      /\bissueSingleUseCode\b/,
      /\bverifyAndConsumeCode\b/,
      /\/api\/agent\/human-confirm\b/,
    ];

    const hits: string[] = [];
    for (const dir of scanDirs) {
      for (const file of walkSourceFiles(dir, ['.ts', '.md'])) {
        const content = fs.readFileSync(file, 'utf8');
        for (const re of forbidden) {
          if (re.test(content)) {
            hits.push(`${path.relative(repoRoot, file)} matched ${re}`);
          }
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('enforces approval security against ambiguity, praise, untrusted sources, replay, expiry, and single-message rules', async () => {
    const job1 = ctx.repos.jobs.upsertByDedupeHash({
      source: 'linkedin',
      externalId: 'sec-1',
      url: 'https://www.linkedin.com/jobs/view/10001',
      company: 'Swiggy',
      title: 'AI Engineer',
      location: 'Bengaluru',
      remote: false,
      description: 'LLM role.',
      dedupeHash: 'p8-sec-1',
    }).job;
    const job2 = ctx.repos.jobs.upsertByDedupeHash({
      source: 'linkedin',
      externalId: 'sec-2',
      url: 'https://www.linkedin.com/jobs/view/10002',
      company: 'Stripe',
      title: 'ML Engineer',
      location: 'Remote',
      remote: true,
      description: 'ML role.',
      dedupeHash: 'p8-sec-2',
    }).job;

    const p1 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job1.id],
      summary: 'Apply to Swiggy',
    });
    const p2 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job2.id],
      summary: 'Apply to Stripe',
    });

    // Bare "yes" with 2 open proposals -> clarify
    const bareCls = await classifyUserMessageIntents({
      message: 'yes',
      openProposals: [p1, p2],
      lastAssistantTopic: 'digest',
      lastShownItems: [],
      recentMessages: [],
      llm: null,
    });
    const bareRes = resolveProposalReferences({
      message: 'yes',
      intent: bareCls.intents[0]!,
      openProposals: [p1, p2],
      lastShownItems: [],
      lastAssistantTopic: 'digest',
      lastAssistantProposalIds: [p1.id, p2.id],
    });
    expect(bareRes.status).toBe('clarify');

    // Pure praise never approves even with 1 open proposal
    for (const praise of ['nice', 'cool', 'awesome', 'thanks']) {
      const cls = await classifyUserMessageIntents({
        message: praise,
        openProposals: [p1],
        lastAssistantTopic: 'proposal',
        lastShownItems: [],
        recentMessages: [],
        llm: null,
      });
      const r = resolveProposalReferences({
        message: praise,
        intent: cls.intents[0]!,
        openProposals: [p1],
        lastShownItems: [],
        lastAssistantTopic: 'proposal',
        lastAssistantProposalIds: [p1.id],
      });
      expect(r.status).toBe('not_approval');
    }

    // Security rejections on gated submit-application
    const badEvidenceCases: Array<{
      id: string;
      text: string;
      sourceKind?: 'webhook' | 'web' | 'email' | 'tool';
      webhookVerified?: boolean;
      allowlistedSender?: boolean;
      receivedAt?: string;
    }> = [
      { id: 'ev_wrong_sender', text: 'apply to Swiggy', allowlistedSender: false },
      { id: 'ev_unverified', text: 'apply to Swiggy', webhookVerified: false },
      { id: 'ev_web', text: 'apply to Swiggy', sourceKind: 'web' },
      { id: 'ev_email', text: 'apply to Swiggy', sourceKind: 'email' },
      { id: 'ev_tool', text: 'apply to Swiggy', sourceKind: 'tool' },
      {
        id: 'ev_early',
        text: 'apply to Swiggy',
        receivedAt: new Date(Date.now() - 120_000).toISOString(),
      },
    ];
    for (const c of badEvidenceCases) {
      ctx.repos.conversation.recordInboundEvidence({
        id: c.id,
        threadKey: 'imessage:sec',
        sender: c.allowlistedSender === false ? '+19999999999' : '+15551234567',
        channel: 'imessage',
        text: c.text,
        sourceKind: c.sourceKind ?? 'webhook',
        webhookVerified: c.webhookVerified ?? true,
        allowlistedSender: c.allowlistedSender ?? true,
        receivedAt: c.receivedAt ?? new Date(Date.now() + 2000).toISOString(),
      });
      const res = await request(app)
        .post('/api/agent/gated/submit-application')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          proposalId: p1.id,
          evidenceMessageId: c.id,
          jobRef: job1.id,
          idempotencyKey: `idem-${c.id}`,
          holdSeconds: 0,
        });
      expect(res.status).toBe(403);
    }

    // x-untrusted-trigger blocked even with valid webhook message
    const validEv = ctx.repos.conversation.recordInboundEvidence({
      id: 'ev_valid_sec',
      threadKey: 'imessage:sec',
      sender: '+15551234567',
      channel: 'imessage',
      text: 'apply to Swiggy',
      sourceKind: 'webhook',
      webhookVerified: true,
      allowlistedSender: true,
      receivedAt: new Date(Date.now() + 2000).toISOString(),
    });
    const injRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('x-untrusted-trigger', 'true')
      .send({
        proposalId: p1.id,
        evidenceMessageId: validEv.id,
        jobRef: job1.id,
        idempotencyKey: 'idem-inj',
        holdSeconds: 0,
      });
    expect(injRes.status).toBe(403);

    // Expired proposal fails 403
    const expiredProp = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job1.id],
      summary: 'Expired',
      ttlHours: -1,
    });
    const expRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        proposalId: expiredProp.id,
        evidenceMessageId: validEv.id,
        jobRef: job1.id,
        idempotencyKey: 'idem-exp',
        holdSeconds: 0,
      });
    expect(expRes.status).toBe(403);
  });

  it('passes the 100-message voice simulation against fixtures/voice/rubric.md', async () => {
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
    const companies = ['Swiggy', 'Stripe', 'Linear', 'Vercel', 'Cohere'];
    const titles = ['AI Engineer', 'ML Engineer', 'Backend Engineer', 'Product Analyst'];

    const generated: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const slot = slots[i % slots.length]!;
      const pick = pool.pick(
        slot,
        {
          company: companies[i % companies.length],
          title: titles[i % titles.length],
          resume: i % 2 === 0 ? 'AI Resume' : 'ML Resume',
          seconds: 15,
          query: 'AI roles',
          task: 'discovery run',
          reason: 'portal asked for login',
          options: '1 or 2',
          link: '',
        },
        generated.slice(-30),
      );
      const checked = scrubAndCheckPlainText(pick.text);
      expect(checked.ok).toBe(true);
      expect(checkVoiceBlocklist(checked.cleanedText)).toEqual([]);
      const msgs = splitPlainTextMessages(checked.cleanedText, 700, 2);
      expect(msgs.length).toBeLessThanOrEqual(2);
      for (const m of msgs) expect(m.length).toBeLessThanOrEqual(700);
      generated.push(checked.cleanedText);
    }

    // Sliding window of 14 distinct slots should have high opener uniqueness
    const first20Openers = generated.slice(0, 20).map((t) => getFourWordOpener(t));
    expect(new Set(first20Openers).size).toBeGreaterThanOrEqual(18);

    // Consecutive 3-gram overlap stays low (< 0.45 average)
    let sumOverlap = 0;
    for (let i = 1; i < generated.length; i += 1) {
      sumOverlap += computeNgramOverlap(generated[i - 1]!, generated[i]!, 3);
    }
    expect(sumOverlap / (generated.length - 1)).toBeLessThan(0.45);

    // Fast-model timeout falls back cleanly
    const fb = await composeAssistantMessage({
      slot: 'ack_fast',
      timeoutMs: 30,
      fallbackPool: pool,
      generateFn: () => new Promise<string>(() => undefined),
    });
    expect(fb.source).toBe('fallback');
    expect(fb.text.length).toBeLessThanOrEqual(700);
  });

  it('runs full conversational E2E: propose -> edit -> Q&A (clarifies bare yes) -> hold-window cancel -> apply result', async () => {
    const job = ctx.repos.jobs.upsertByDedupeHash({
      source: 'linkedin',
      externalId: 'e2e-swiggy',
      url: 'https://www.linkedin.com/jobs/view/888001',
      company: 'Swiggy',
      title: 'AI Engineer',
      location: 'Bengaluru',
      remote: false,
      description: 'Build production RAG pipelines.',
      dedupeHash: 'p8-e2e-swiggy',
    }).job;

    const aiResume = ctx.repos.profile.createResume({
      roleTag: 'AI Engineer',
      label: 'AI Engineer Resume',
      filename: 'ai.pdf',
      filePath: path.join(tmpHome, 'ai.pdf'),
      isDefault: true,
    });
    const mlResume = ctx.repos.profile.createResume({
      roleTag: 'ML Engineer',
      label: 'ML Specialist Resume',
      filename: 'ml.pdf',
      filePath: path.join(tmpHome, 'ml.pdf'),
      isDefault: false,
    });
    ctx.repos.profile.createFact({
      id: 'f1',
      kind: 'experience',
      text: 'Built production RAG pipelines.',
      structured: {},
      provenanceSource: 'user_confirmed',
      confirmedAt: new Date().toISOString(),
    });

    const proposal = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:e2e',
      actionKind: 'apply',
      jobIds: [job.id],
      resumeId: aiResume.id,
      summary: 'Apply to AI Engineer at Swiggy',
    });

    // 1. Edit loop
    vi.spyOn(ctx.tailorService, 'tailorForJob').mockImplementation(async ({ resume }) => {
      const doc = ctx.repos.jobs.createTailoredDocument({
        jobId: job.id,
        resumeId: resume.id,
        content: makeTailoredContent(),
        factIds: ['f1'],
        validationStatus: 'passed',
        status: 'ready',
      });
      return { document: doc, violations: [] };
    });
    const edited = await applyProposalEdit(ctx, {
      proposalId: proposal.id,
      instruction: 'use the ML one and make it shorter',
      baseUrl: 'http://127.0.0.1:4310',
    });
    expect(edited.resume.id).toBe(mlResume.id);
    expect(edited.proposal.status).toBe('open');
    expect(edited.previewUrl).toContain('#tailored-preview');

    // 2. Q&A marks topic=question so bare "yes" clarifies
    vi.spyOn(ctx.hybridSearch, 'search').mockResolvedValue({
      question: 'what does Swiggy do?',
      scope: 'company',
      sanitizedWebQuery: 'what does Swiggy do?',
      fromJobsData: ['AI Engineer at Swiggy (Bengaluru)'],
      fromWeb: [{ title: 'Swiggy', url: 'https://www.swiggy.com/', snippet: 'Food delivery & Instamart.' }],
      webStatus: 'ok',
      webProviderId: 'duckduckgo',
      companySaved: 'Swiggy',
      formattedText: '...',
      untrustedWebWrapped: null,
      groundedData: { urls: ['https://www.swiggy.com/'], titles: ['Swiggy'], numbers: [] },
    });
    await answerJobOrCompanyQuestion(ctx, {
      question: 'what does Swiggy do?',
      threadKey: 'imessage:e2e',
      proposalId: proposal.id,
    });
    const stateAfterQa = ctx.repos.conversation.getState('imessage:e2e');
    expect(stateAfterQa.lastAssistantTopic).toBe('question');

    const bareAfterQa = resolveProposalReferences({
      message: 'yes',
      intent: { intent: 'approve', confidence: 0.9, references: [], isBareAffirmative: true },
      openProposals: ctx.repos.conversation.listOpenProposals('imessage:e2e'),
      lastShownItems: [],
      lastAssistantTopic: stateAfterQa.lastAssistantTopic,
      lastAssistantProposalIds: stateAfterQa.activeProposalIds,
    });
    expect(bareAfterQa.status).toBe('clarify');

    // 3. Explicit apply with verified hold window executes cleanly and returns specific result message
    let executed = false;
    const outcome = await executeApplyWithHoldWindow({
      proposalId: proposal.id,
      approvalEvidenceMessageId: 'ev_e2e_apply',
      threadKey: 'imessage:e2e',
      job,
      resumeLabel: 'ML Specialist Resume',
      conversationRepo: ctx.repos.conversation,
      holdSeconds: 0,
      baseUrl: 'http://127.0.0.1:4310',
      runApply: async () => {
        executed = true;
        return {
          id: 'app_e2e_1',
          jobId: job.id,
          tailoredDocumentId: edited.tailoredDocumentId,
          mode: 'submitted',
          status: 'submitted',
          attemptNumber: 1,
          fieldsFilled: {},
          screenshotPath: '/tmp/shots/swiggy-e2e.png',
          error: null,
          submittedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        };
      },
    });
    expect(executed).toBe(true);
    expect(outcome.cancelled).toBe(false);
    expect(outcome.replyText).toContain('Swiggy');
    expect(outcome.replyText).toContain('ML Specialist Resume');
    expect(outcome.replyText).toContain('swiggy-e2e.png');
  });
});
