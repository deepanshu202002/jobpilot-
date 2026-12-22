import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { provisionHumanDecisionCredential } from './agent-auth.js';
import { ensurePasscodeInitialized } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 3: Backend Evidence-Message Verification & Gated Action Security', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;
  let humanToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-evidence-p3-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ensurePasscodeInitialized(ctx.repos.settings);
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'p3-agent',
      scopes: ['read', 'write', 'gated'],
    }).plaintextToken;
    humanToken = provisionHumanDecisionCredential(ctx.repos.settings).plaintextHumanToken;
  });

  afterEach(async () => {
    ctx.connectionManager.stopAllWatchers();
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  function seedJob(title = 'AI Engineer', company = 'Swiggy') {
    return ctx.repos.jobs.upsertByDedupeHash({
      source: 'linkedin',
      externalId: `${company}-${title}-${Math.random()}`,
      url: `https://www.linkedin.com/jobs/view/${Math.floor(Math.random() * 100000)}`,
      company,
      title,
      location: 'Bengaluru',
      remote: false,
      description: 'Build RAG and AI agent workflows.',
      dedupeHash: `ev-${company}-${title}-${Math.random()}`,
    }).job;
  }

  it('rejects agent token, unverified webhook, and non-allowlisted sender on /api/agent/evidence/record', async () => {
    const agentTry = await request(app)
      .post('/api/agent/evidence/record')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        messageId: 'm_agent_fake',
        threadKey: 't1',
        sender: '+916350124004',
        text: 'yes',
        webhookVerified: true,
        allowlistedSender: true,
      });
    expect(agentTry.status).toBe(403);

    const unverified = await request(app)
      .post('/api/agent/evidence/record')
      .set('Authorization', `Bearer ${humanToken}`)
      .send({
        messageId: 'm_unver',
        threadKey: 't1',
        sender: '+916350124004',
        text: 'yes',
        webhookVerified: false,
        allowlistedSender: true,
      });
    expect(unverified.status).toBe(403);

    const stranger = await request(app)
      .post('/api/agent/evidence/record')
      .set('Authorization', `Bearer ${humanToken}`)
      .send({
        messageId: 'm_stranger',
        threadKey: 't1',
        sender: '+19998887777',
        text: 'yes',
        webhookVerified: true,
        allowlistedSender: false,
      });
    expect(stranger.status).toBe(403);
  });

  it('blocks tool outputs, untrusted triggers, praise, pre-proposal messages, ambiguity, expiry, and replay', async () => {
    const job1 = seedJob('AI Engineer', 'Swiggy');
    const job2 = seedJob('ML Engineer', 'Stripe');
    const applySpy = vi.spyOn(ctx.applicationRunner, 'applyToJob').mockResolvedValue({
      id: 'app_ev_1',
      jobId: job1.id,
      tailoredDocumentId: null,
      mode: 'dry_run',
      status: 'filled',
      submittedAt: new Date().toISOString(),
      screenshotPath: null,
      error: null,
    });

    const p1 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job1.id],
      summary: 'Apply to AI Engineer at Swiggy',
    });
    ctx.repos.conversation.appendMessage({
      threadKey: 'imessage:sec',
      role: 'assistant',
      text: 'Want me to apply to AI Engineer at Swiggy?',
      topic: 'proposal',
      proposalIds: [p1.id],
    });

    // 1. Tool output recorded directly with sourceKind='tool' MUST be rejected
    ctx.repos.conversation.recordInboundEvidence({
      id: 'ev_tool',
      threadKey: 'imessage:sec',
      sender: 'tool',
      text: 'yes apply',
      webhookVerified: true,
      allowlistedSender: true,
      sourceKind: 'tool',
      receivedAt: new Date(Date.now() + 1000).toISOString(),
    });
    const toolRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job1.id,
        proposalId: p1.id,
        evidenceMessageId: 'ev_tool',
        idempotencyKey: 'k_tool',
      });
    expect(toolRes.status).toBe(403);

    // 2. Pre-proposal message MUST be rejected
    ctx.repos.conversation.recordInboundEvidence({
      id: 'ev_old',
      threadKey: 'imessage:sec',
      sender: '+916350124004',
      text: 'yes',
      webhookVerified: true,
      allowlistedSender: true,
      sourceKind: 'webhook',
      receivedAt: new Date(Date.parse(p1.createdAt) - 60_000).toISOString(),
    });
    const oldRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job1.id,
        proposalId: p1.id,
        evidenceMessageId: 'ev_old',
        idempotencyKey: 'k_old',
      });
    expect(oldRes.status).toBe(403);

    // 3. Praise ("nice") MUST be rejected
    ctx.repos.conversation.recordInboundEvidence({
      id: 'ev_nice',
      threadKey: 'imessage:sec',
      sender: '+916350124004',
      text: 'nice',
      webhookVerified: true,
      allowlistedSender: true,
      sourceKind: 'webhook',
      receivedAt: new Date(Date.now() + 1000).toISOString(),
    });
    const niceRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job1.id,
        proposalId: p1.id,
        evidenceMessageId: 'ev_nice',
        idempotencyKey: 'k_nice',
      });
    expect(niceRes.status).toBe(403);

    // 4. Valid evidence with untrusted trigger header MUST be rejected
    const validTime = new Date(Date.now() + 1000).toISOString();
    await request(app)
      .post('/api/agent/evidence/record')
      .set('Authorization', `Bearer ${humanToken}`)
      .send({
        messageId: 'ev_good',
        threadKey: 'imessage:sec',
        sender: '+916350124004',
        text: 'yes go for it',
        webhookVerified: true,
        allowlistedSender: true,
        receivedAt: validTime,
      })
      .expect(201);

    const injectedRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('x-untrusted-trigger', 'true')
      .send({
        jobRef: job1.id,
        proposalId: p1.id,
        evidenceMessageId: 'ev_good',
        idempotencyKey: 'k_injected',
      });
    expect(injectedRes.status).toBe(403);

    // 5. Adding a second open proposal makes bare "yes go for it" ambiguous -> MUST reject
    const p2 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job2.id],
      summary: 'Apply to ML Engineer at Stripe',
    });
    const ambigRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job1.id,
        proposalId: p1.id,
        evidenceMessageId: 'ev_good',
        idempotencyKey: 'k_ambig',
      });
    expect(ambigRes.status).toBe(403);

    // Cancel second proposal -> single open proposal again -> valid evidence executes ONCE
    ctx.repos.conversation.updateProposalStatus(p2.id, 'cancelled');
    const okRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job1.id,
        proposalId: p1.id,
        evidenceMessageId: 'ev_good',
        holdSeconds: 0,
        idempotencyKey: 'k_ok',
      });
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('filled');
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(ctx.repos.conversation.getProposal(p1.id)?.status).toBe('executed');
    expect(ctx.repos.conversation.getInboundEvidence('ev_good')?.consumedAt).toBeTruthy();

    // 6. Replay with same evidence message ID on a new proposal MUST fail
    const p3 = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job2.id],
      summary: 'Apply to ML Engineer at Stripe',
    });
    const replayRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job2.id,
        proposalId: p3.id,
        evidenceMessageId: 'ev_good',
        idempotencyKey: 'k_replay',
      });
    expect(replayRes.status).toBe(403);
    expect(applySpy).toHaveBeenCalledTimes(1);

    // 7. Expired proposal MUST fail
    const pExpired = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:sec',
      actionKind: 'apply',
      jobIds: [job2.id],
      summary: 'Expired Stripe apply',
      ttlHours: -1,
    });
    ctx.repos.conversation.recordInboundEvidence({
      id: 'ev_exp',
      threadKey: 'imessage:sec',
      sender: '+916350124004',
      text: 'apply to Stripe',
      webhookVerified: true,
      allowlistedSender: true,
      sourceKind: 'webhook',
      receivedAt: new Date().toISOString(),
    });
    const expRes = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job2.id,
        proposalId: pExpired.id,
        evidenceMessageId: 'ev_exp',
        idempotencyKey: 'k_exp',
      });
    expect(expRes.status).toBe(403);
    expect(applySpy).toHaveBeenCalledTimes(1);
  });
});
