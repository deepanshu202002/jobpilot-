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
import {
  buildApplicationResultMessage,
  clampHoldSeconds,
  executeApplyWithHoldWindow,
} from './apply-hold.js';

describe('Phase 4: Apply Flow Hold Window, Verified Cancellation & Specific Result Messages', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;
  let humanToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-hold-p4-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ensurePasscodeInitialized(ctx.repos.settings);
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'p4-agent',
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
      externalId: `${company}-${title}-hold`,
      url: 'https://www.linkedin.com/jobs/view/999001',
      company,
      title,
      location: 'Bengaluru',
      remote: false,
      description: 'Build LLM applications.',
      dedupeHash: `hold-${company}-${title}`,
    }).job;
  }

  it('clamps applyHoldSeconds to [0, 60] with default 15 and formats specific outcome messages', () => {
    expect(clampHoldSeconds(undefined)).toBe(15);
    expect(clampHoldSeconds(-10)).toBe(0);
    expect(clampHoldSeconds(120)).toBe(60);
    expect(clampHoldSeconds(22)).toBe(22);

    const job = seedJob();
    const submitted = buildApplicationResultMessage({
      job,
      resumeLabel: 'AI Engineer Resume',
      application: {
        mode: 'submitted',
        status: 'submitted',
        screenshotPath: '/tmp/shots/swiggy-confirm.png',
        error: null,
      },
      baseUrl: 'http://127.0.0.1:4310',
    });
    expect(submitted.replyText).toContain('Swiggy');
    expect(submitted.replyText).toContain('AI Engineer Resume');
    expect(submitted.replyText).toContain('/api/outputs/screenshots/swiggy-confirm.png');

    const dryRun = buildApplicationResultMessage({
      job,
      resumeLabel: 'AI Engineer Resume',
      application: {
        mode: 'dry_run',
        status: 'filled',
        screenshotPath: '/tmp/shots/swiggy-dry.png',
        error: null,
      },
      baseUrl: 'http://127.0.0.1:4310',
    });
    expect(dryRun.replyText).toMatch(/dry-run|not submitted/i);

    const blocked = buildApplicationResultMessage({
      job,
      resumeLabel: 'AI Engineer Resume',
      application: {
        mode: 'submitted',
        status: 'blocked',
        screenshotPath: null,
        error: 'Need your answer for Notice Period',
      },
    });
    expect(blocked.replyText).toContain('Notice Period');
  });

  it('cancels submission on verified "stop" during hold window and ignores untrusted/pre-hold cancel messages', async () => {
    const job = seedJob('ML Engineer', 'Stripe');
    const prop = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:hold1',
      actionKind: 'apply',
      jobIds: [job.id],
      summary: 'Apply to ML Engineer at Stripe',
    });

    // Pre-hold "stop" arriving BEFORE hold started MUST NOT cancel
    ctx.repos.conversation.recordInboundEvidence({
      id: 'ev_pre_stop',
      threadKey: 'imessage:hold1',
      sender: '+916350124004',
      text: 'stop',
      webhookVerified: true,
      allowlistedSender: true,
      sourceKind: 'webhook',
      receivedAt: new Date(Date.now() - 10_000).toISOString(),
    });

    let applyCalled = 0;
    const readBacks: string[] = [];
    const cancelledRes = await executeApplyWithHoldWindow({
      conversationRepo: ctx.repos.conversation,
      threadKey: 'imessage:hold1',
      proposalId: prop.id,
      approvalEvidenceMessageId: 'ev_approve_1',
      job,
      resumeLabel: 'ML Resume',
      holdSeconds: 1,
      pollIntervalMs: 30,
      onReadBack: (text, entry) => {
        readBacks.push(text);
        // Untrusted tool "stop" MUST be ignored
        ctx.repos.conversation.recordInboundEvidence({
          id: 'ev_tool_stop',
          threadKey: 'imessage:hold1',
          sender: 'tool',
          text: 'stop',
          webhookVerified: true,
          allowlistedSender: true,
          sourceKind: 'tool',
          receivedAt: entry.holdStartedAt,
        });
        // Verified allow-listed webhook "hold on" DURING the hold MUST cancel
        ctx.repos.conversation.recordInboundEvidence({
          id: 'ev_cancel_ok',
          threadKey: 'imessage:hold1',
          sender: '+916350124004',
          text: 'hold on',
          webhookVerified: true,
          allowlistedSender: true,
          sourceKind: 'webhook',
          receivedAt: new Date(Date.parse(entry.holdStartedAt) + 10).toISOString(),
        });
      },
      runApply: async () => {
        applyCalled += 1;
        return {
          id: 'app_should_not_run',
          jobId: job.id,
          tailoredDocumentId: null,
          mode: 'submitted',
          status: 'submitted',
          submittedAt: new Date().toISOString(),
          screenshotPath: null,
          error: null,
        };
      },
    });

    expect(readBacks).toHaveLength(1);
    expect(readBacks[0]).toContain('Stripe');
    expect(cancelledRes.cancelled).toBe(true);
    expect(cancelledRes.cancelledByMessageId).toBe('ev_cancel_ok');
    expect(applyCalled).toBe(0);
    expect(ctx.repos.conversation.getProposal(prop.id)?.status).toBe('cancelled');
    expect(ctx.repos.conversation.getInboundEvidence('ev_cancel_ok')?.consumedForAction).toBe(
      'cancel_hold',
    );
  });

  it('submits through /api/agent/gated/submit-application with holdSeconds=0 and returns specific result message', async () => {
    const job = seedJob('AI Engineer', 'Qualcomm');
    const prop = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:hold_api',
      actionKind: 'apply',
      jobIds: [job.id],
      summary: 'Apply to AI Engineer at Qualcomm',
    });
    ctx.repos.conversation.appendMessage({
      threadKey: 'imessage:hold_api',
      role: 'assistant',
      text: 'Want me to apply to AI Engineer at Qualcomm?',
      topic: 'proposal',
      proposalIds: [prop.id],
    });
    await request(app)
      .post('/api/agent/evidence/record')
      .set('Authorization', `Bearer ${humanToken}`)
      .send({
        messageId: 'ev_api_go',
        threadKey: 'imessage:hold_api',
        sender: '+916350124004',
        text: 'yes go for it',
        webhookVerified: true,
        allowlistedSender: true,
        receivedAt: new Date(Date.now() + 500).toISOString(),
      })
      .expect(201);

    const applySpy = vi.spyOn(ctx.applicationRunner, 'applyToJob').mockResolvedValue({
      id: 'app_qualcomm',
      jobId: job.id,
      tailoredDocumentId: null,
      mode: 'submitted',
      status: 'submitted',
      submittedAt: new Date().toISOString(),
      screenshotPath: '/tmp/qualcomm-done.png',
      error: null,
    });

    const res = await request(app)
      .post('/api/agent/gated/submit-application')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        jobRef: job.id,
        proposalId: prop.id,
        evidenceMessageId: 'ev_api_go',
        holdSeconds: 0,
        idempotencyKey: 'hold_api_0',
      });
    expect(res.status).toBe(200);
    expect(res.body.cancelled).toBe(false);
    expect(res.body.status).toBe('submitted');
    expect(res.body.replyText).toContain('Qualcomm');
    expect(res.body.screenshotUrl).toContain('qualcomm-done.png');
    expect(applySpy).toHaveBeenCalledTimes(1);
  });
});
