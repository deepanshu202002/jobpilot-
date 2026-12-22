import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { ensurePasscodeInitialized } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';
import {
  classifyUserMessageIntents,
  resolveProposalReferences,
} from './conversation-flow.js';

describe('Phase 2: Proposals, Conversation State, Multi-Intent Classifier & Reference Resolution', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-conv-p2-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ensurePasscodeInitialized(ctx.repos.settings);
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'p2-agent',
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

  it('persists proposals (default 24h expiry), tracks conversation state, and expires stale proposals', async () => {
    const createRes = await request(app)
      .post('/api/agent/conversation/proposals')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        threadKey: 'imessage:t1',
        actionKind: 'apply',
        jobIds: ['job_swiggy'],
        resumeId: 'res_ai',
        answers: { 'Notice Period': 'Immediate' },
        summary: 'Apply to AI Engineer at Swiggy with AI resume',
      });
    expect(createRes.status).toBe(201);
    const prop = createRes.body.proposal;
    expect(prop.status).toBe('open');
    expect(prop.jobIds).toEqual(['job_swiggy']);
    expect(prop.resumeId).toBe('res_ai');
    const ttlMs = Date.parse(prop.expiresAt) - Date.parse(prop.createdAt);
    expect(ttlMs).toBeGreaterThan(23 * 3600_000);
    expect(ttlMs).toBeLessThanOrEqual(24 * 3600_000 + 5000);

    // Log assistant message referencing that proposal
    await request(app)
      .post('/api/agent/conversation/messages')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        threadKey: 'imessage:t1',
        role: 'assistant',
        text: 'Found AI Engineer at Swiggy. Want me to apply with your AI resume?',
        topic: 'proposal',
        proposalIds: [prop.id],
        lastShownItems: [
          { number: 1, jobId: 'job_swiggy', title: 'AI Engineer', company: 'Swiggy', proposalId: prop.id },
        ],
      });

    const stateRes = await request(app)
      .get('/api/agent/conversation/state?threadKey=imessage:t1')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(stateRes.status).toBe(200);
    expect(stateRes.body.openProposals).toHaveLength(1);
    expect(stateRes.body.recentMessages).toHaveLength(1);
    expect(stateRes.body.state.lastAssistantTopic).toBe('proposal');
    expect(stateRes.body.state.activeProposalIds).toEqual([prop.id]);

    // Expiring stale proposals removes them from openProposals
    const expiredCount = ctx.repos.conversation.expireStaleProposals(
      new Date(Date.now() + 25 * 3600_000).toISOString(),
    );
    expect(expiredCount).toBe(1);
    expect(ctx.repos.conversation.listOpenProposals('imessage:t1')).toHaveLength(0);
  });

  it('enforces strict ambiguity rules on bare yes/ok/go, rejects praise as approval, and resolves multi-intent references', async () => {
    const p1 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:t2',
      actionKind: 'apply',
      jobIds: ['job_1'],
      summary: 'Apply to AI Engineer at Swiggy',
    });
    const p2 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:t2',
      actionKind: 'apply',
      jobIds: ['job_2'],
      summary: 'Apply to ML Engineer at Stripe',
    });

    // 1. Praise / small talk NEVER approves
    for (const praise of ['nice', 'cool', 'awesome!', 'thanks']) {
      const cls = await classifyUserMessageIntents({
        message: praise,
        openProposals: [p1],
        lastAssistantTopic: 'proposal',
      });
      expect(cls.intents[0]?.intent).toBe('small_talk');
      const res = resolveProposalReferences({
        message: praise,
        intent: cls.intents[0]!,
        openProposals: [p1],
        lastAssistantTopic: 'proposal',
      });
      expect(res.status).toBe('not_approval');
    }

    // 2. Bare "yes" with ONE open proposal AND topic=proposal -> RESOLVED
    const yesSingleCls = await classifyUserMessageIntents({
      message: 'yes go for it',
      openProposals: [p1],
      lastAssistantTopic: 'proposal',
    });
    expect(yesSingleCls.intents[0]?.intent).toBe('approve');
    const yesSingleRes = resolveProposalReferences({
      message: 'yes go for it',
      intent: yesSingleCls.intents[0]!,
      openProposals: [p1],
      lastAssistantTopic: 'proposal',
      lastAssistantProposalIds: [p1.id],
    });
    expect(yesSingleRes.status).toBe('resolved');
    expect(yesSingleRes.proposalIds).toEqual([p1.id]);

    // 3. Bare "yes" after a QUESTION (not about the proposal) -> CLARIFY
    const yesAfterQ = resolveProposalReferences({
      message: 'yes',
      intent: yesSingleCls.intents[0]!,
      openProposals: [p1],
      lastAssistantTopic: 'question',
      lastAssistantProposalIds: [],
    });
    expect(yesAfterQ.status).toBe('clarify');

    // 4. Bare "yes" with TWO open proposals -> CLARIFY
    const yesMulti = resolveProposalReferences({
      message: 'yes',
      intent: yesSingleCls.intents[0]!,
      openProposals: [p1, p2],
      lastAssistantTopic: 'proposal',
      lastAssistantProposalIds: [p1.id, p2.id],
    });
    expect(yesMulti.status).toBe('clarify');
    expect(yesMulti.clarifyingQuestion).toMatch(/both/i);

    // 5. Explicit multi-intent message ("skip the first one and apply to Swiggy with the ML resume")
    const multiCls = await classifyUserMessageIntents({
      message: 'skip the first one and apply to Swiggy with the ML resume',
      openProposals: [p1, p2],
      lastAssistantTopic: 'proposal',
    });
    const intentKinds = multiCls.intents.map((i) => i.intent);
    expect(intentKinds).toContain('skip');
    expect(intentKinds).toContain('modify');
    expect(intentKinds).toContain('approve');
    expect(multiCls.intents.find((i) => i.intent === 'modify')?.resumeHint).toMatch(/ML/i);

    // Company reference resolves accurately
    const swiggyRes = resolveProposalReferences({
      message: 'apply to the Swiggy one',
      intent: {
        intent: 'approve',
        confidence: 0.9,
        references: [],
        isBareAffirmative: false,
      },
      openProposals: [p1, p2],
      lastShownItems: [
        { number: 1, jobId: 'job_1', title: 'AI Engineer', company: 'Swiggy', proposalId: p1.id },
        { number: 2, jobId: 'job_2', title: 'ML Engineer', company: 'Stripe', proposalId: p2.id },
      ],
    });
    expect(swiggyRes.status).toBe('resolved');
    expect(swiggyRes.proposalIds).toEqual([p1.id]);

    // First two resolves both
    const firstTwoRes = resolveProposalReferences({
      message: 'apply to the first two',
      intent: {
        intent: 'approve',
        confidence: 0.9,
        references: ['first_two'],
        isBareAffirmative: false,
      },
      openProposals: [p1, p2],
    });
    expect(firstTwoRes.status).toBe('resolved');
    expect(firstTwoRes.proposalIds).toEqual([p1.id, p2.id]);
  });

  it('exposes /api/agent/conversation/classify returning intents and ambiguity resolutions', async () => {
    const p1 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:primary',
      actionKind: 'apply',
      jobIds: ['job_a'],
      summary: 'Apply to Backend Engineer at Stripe',
    });
    ctx.repos.conversation.appendMessage({
      threadKey: 'imessage:primary',
      role: 'assistant',
      text: 'Want me to apply to Backend Engineer at Stripe?',
      topic: 'proposal',
      proposalIds: [p1.id],
    });

    const res = await request(app)
      .post('/api/agent/conversation/classify')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        threadKey: 'imessage:primary',
        message: 'yes',
        useLlm: false,
      });
    expect(res.status).toBe(200);
    expect(res.body.intents[0].intent).toBe('approve');
    expect(res.body.resolutions[0].resolution.status).toBe('resolved');
    expect(res.body.resolutions[0].resolution.proposalIds).toEqual([p1.id]);
  });
});
