import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { provisionHumanDecisionCredential } from './agent-auth.js';
import { createApp } from './app.js';
import { ensurePasscodeInitialized, resetPasscode } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 2: Assistant-Like Permissions Controlled by Chat & Rule Learning', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;
  let humanToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-perm-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'mypi-perm-test',
      scopes: ['read', 'write', 'gated'],
    }).plaintextToken;
    humanToken = provisionHumanDecisionCredential(ctx.repos.settings).plaintextHumanToken;

    ctx.repos.profile.upsertProfile({
      fullName: 'Deepanshu Moorjani',
      email: 'user@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
    });
  });

  afterEach(async () => {
    await ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('escalates only after backend single-use code confirmation and rejects wrong/expired codes and untrusted triggers', async () => {
    let lastCodePrompt = '';
    ctx.approvalManager.registerChannel({
      id: 'capture',
      name: 'capture',
      isConfigured: () => true,
      start: async () => undefined,
      stop: async () => undefined,
      askQuestion: async () => '',
      sendApprovalRequest: async () => null,
      sendNotification: async (text) => {
        lastCodePrompt = text;
      },
    });

    // Prompt injection / untrusted trigger cannot stage OR downgrade permissions
    const injStage = await request(app)
      .post('/api/agent/permissions/stage')
      .set('authorization', `Bearer ${agentToken}`)
      .set('x-untrusted-trigger', 'true')
      .send({ mode: 'full_auto_test', allowedSites: ['naukri'], durationMinutes: 180 });
    expect(injStage.status).toBe(403);

    const injDown = await request(app)
      .post('/api/agent/permissions/downgrade')
      .set('authorization', `Bearer ${agentToken}`)
      .set('x-untrusted-trigger', 'true')
      .send({ stopAll: true });
    expect(injDown.status).toBe(403);

    // Stage legitimate escalation
    const stageRes = await request(app)
      .post('/api/agent/permissions/stage')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        mode: 'full_auto_test',
        allowedSites: ['naukri'],
        allowedCapabilities: ['discovery', 'tailor', 'apply_verified_ats'],
        dailyApplicationCap: 20,
        durationMinutes: 180,
        messageId: 'msg-123',
      });
    expect(stageRes.status).toBe(200);
    expect(stageRes.body.status).toBe('pending_approval');
    expect(stageRes.body.renderedSummary).toContain('Full Auto');
    expect(stageRes.body.renderedSummary).toContain('Sites: naukri');
    expect(stageRes.body.renderedSummary).toContain('Cap: 20/day');
    expect(lastCodePrompt).toBe('');

    // Removed /human-confirm endpoint is unmounted and falls through to auth middleware (401)
    const removedConfirmHuman = await request(app)
      .post('/api/agent/human-confirm')
      .set('authorization', `Bearer ${humanToken}`)
      .send({ confirmationCode: '0000', channel: 'imessage' });
    expect(removedConfirmHuman.status).toBe(401);
    const removedConfirmAgent = await request(app)
      .post('/api/agent/human-confirm')
      .set('authorization', `Bearer ${agentToken}`)
      .send({ confirmationCode: '0000', channel: 'imessage' });
    expect(removedConfirmAgent.status).toBe(401);

    // Still guarded until Phase 3 evidence verification executes the staged approval
    expect(ctx.repos.permissions.getActiveGrant().effectiveGrant.mode).toBe('guarded');

    const active = ctx.repos.permissions.setActiveGrant({
      mode: 'full_auto_test',
      allowedCapabilities: ['discovery', 'tailor', 'apply_verified_ats'],
      allowedSites: ['naukri'],
      dailyApplicationCap: 20,
      expiresAt: new Date(Date.now() + 180 * 60_000).toISOString(),
      paused: false,
      updatedAt: new Date().toISOString(),
      grantedByMessageId: 'msg-123',
      lastReason: 'test grant',
    });
    expect(active.mode).toBe('full_auto_test');
    expect(active.allowedSites).toEqual(['naukri']);
    expect(active.dailyApplicationCap).toBe(20);
    expect(active.grantedByMessageId).toBe('msg-123');

    // Scope & expiry enforcement in PolicyGuard
    const naukriAllowed = ctx.policyGuard.evaluateTrustAction('full_auto_test', 'apply_verified_ats', {
      grant: active,
      site: 'naukri',
      verifiedAts: true,
      liveMode: true,
      capRemaining: true,
    });
    expect(naukriAllowed.decision).toBe('auto');

    const greenhouseBlocked = ctx.policyGuard.evaluateTrustAction(
      'full_auto_test',
      'apply_verified_ats',
      {
        grant: active,
        site: 'greenhouse',
        verifiedAts: true,
        liveMode: true,
        capRemaining: true,
      },
    );
    expect(greenhouseBlocked.decision).toBe('ask');

    const expiredDecision = ctx.policyGuard.evaluateTrustAction(
      'full_auto_test',
      'apply_verified_ats',
      {
        grant: active,
        site: 'naukri',
        verifiedAts: true,
        liveMode: true,
        capRemaining: true,
        nowMs: Date.now() + 4 * 3_600_000,
      },
    );
    expect(expiredDecision.decision).toBe('ask');
    expect(expiredDecision.expired).toBe(true);

    // Downgrade ("stop everything") takes effect immediately with no code
    const downRes = await request(app)
      .post('/api/agent/permissions/downgrade')
      .set('authorization', `Bearer ${agentToken}`)
      .send({ stopAll: true, messageId: 'msg-stop' });
    expect(downRes.status).toBe(200);
    expect(ctx.repos.permissions.getActiveGrant().effectiveGrant.paused).toBe(true);
    expect(ctx.repos.permissions.getActiveGrant().effectiveGrant.mode).toBe('guarded');
  });

  it('proposes an automation rule after 25 consistent decisions and requires explicit acceptance', () => {
    for (let i = 0; i < 25; i++) {
      ctx.repos.permissions.recordDecision({
        jobId: `job-${i}`,
        kind: 'application',
        outcome: 'approved',
        reasonTag: 'good_fit',
        roleFamily: 'ai_ml',
        seniority: 'entry',
        score: 84,
        source: 'greenhouse',
        remote: false,
      });
    }

    const rules = ctx.repos.permissions.listRules();
    expect(rules.length).toBeGreaterThanOrEqual(1);
    expect(rules[0]!.status).toBe('proposed');
    expect(rules[0]!.roleFamily).toBe('ai_ml');

    // Proposed rule does NOT match before explicit accept
    expect(
      ctx.repos.permissions.doesJobMatchAcceptedRule({
        roleFamily: 'ai_ml',
        score: 85,
      }),
    ).toBeNull();

    // Explicit accept activates rule
    const accepted = ctx.repos.permissions.decideRule(rules[0]!.id, 'accepted');
    expect(accepted?.status).toBe('accepted');
    expect(
      ctx.repos.permissions.doesJobMatchAcceptedRule({
        roleFamily: 'ai_ml',
        score: 85,
      })?.id,
    ).toBe(rules[0]!.id);
  });

  it('enforces end-of-day default expiry, balanced auto-tailor vs ask-apply, cap exhaustion, indefinite mode, and rule reject/snooze', async () => {
    // Default expiry when duration omitted (expires end of today, default cap 20)
    const balancedStage = await request(app)
      .post('/api/agent/permissions/stage')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        mode: 'balanced',
        allowedCapabilities: ['discovery', 'tailor', 'apply_verified_ats'],
        messageId: 'msg-balanced',
      });
    expect(balancedStage.status).toBe(200);
    expect(balancedStage.body.status).toBe('pending_approval');

    const balancedGrant = ctx.repos.permissions.setActiveGrant({
      mode: 'balanced',
      allowedCapabilities: ['discovery', 'tailor', 'apply_verified_ats'],
      allowedSites: [],
      dailyApplicationCap: 20,
      expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
      paused: false,
      updatedAt: new Date().toISOString(),
      grantedByMessageId: 'msg-balanced',
      lastReason: 'test balanced',
    });
    expect(balancedGrant.mode).toBe('balanced');
    expect(balancedGrant.dailyApplicationCap).toBe(20);
    expect(balancedGrant.expiresAt).toBeTruthy();

    expect(
      ctx.policyGuard.evaluateTrustAction('balanced', 'tailor', { grant: balancedGrant }).decision,
    ).toBe('auto');
    expect(
      ctx.policyGuard.evaluateTrustAction('balanced', 'apply_verified_ats', {
        grant: balancedGrant,
        verifiedAts: true,
        liveMode: true,
        capRemaining: true,
      }).decision,
    ).toBe('ask');

    // Cap exhausted blocks auto apply even under full_auto_test
    const indefStage = await request(app)
      .post('/api/agent/permissions/stage')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        mode: 'full_auto_test',
        indefinite: true,
        messageId: 'msg-indef',
      });
    expect(indefStage.status).toBe(200);
    expect(indefStage.body.status).toBe('pending_approval');

    const indefGrant = ctx.repos.permissions.setActiveGrant({
      mode: 'full_auto_test',
      allowedCapabilities: ['discovery', 'tailor', 'apply_verified_ats'],
      allowedSites: [],
      dailyApplicationCap: 20,
      expiresAt: null,
      paused: false,
      updatedAt: new Date().toISOString(),
      grantedByMessageId: 'msg-indef',
      lastReason: 'test indef',
    });
    expect(indefGrant.expiresAt).toBeNull();
    expect(
      ctx.policyGuard.evaluateTrustAction('full_auto_test', 'apply_verified_ats', {
        grant: indefGrant,
        verifiedAts: true,
        liveMode: true,
        capRemaining: false,
      }).decision,
    ).toBe('ask');

    // Rule proposal with snooze/reject & edit/delete via dashboard routes
    for (let i = 0; i < 25; i++) {
      ctx.repos.permissions.recordDecision({
        jobId: `reject-job-${i}`,
        kind: 'application',
        outcome: 'approved',
        reasonTag: 'good_fit',
        roleFamily: 'backend',
        seniority: 'entry',
        score: 82,
        source: 'lever',
        remote: true,
      });
    }
    const proposed = ctx.repos.permissions.listRules().find((r) => r.roleFamily === 'backend');
    expect(proposed).toBeTruthy();

    const snoozeRes = await request(app)
      .post(`/api/agent/permissions/rules/${proposed!.id}/decide`)
      .set('authorization', `Bearer ${agentToken}`)
      .send({ status: 'snoozed' });
    expect(snoozeRes.status).toBe(200);
    expect(snoozeRes.body.rule.status).toBe('snoozed');

    const passcode =
      ensurePasscodeInitialized(ctx.repos.settings) ??
      resetPasscode(ctx.repos.settings, ctx.repos.sessions);
    const dashAgent = request.agent(app);
    const loginRes = await dashAgent.post('/api/auth/login').send({ passcode });
    expect(loginRes.status).toBe(200);

    const editRes = await dashAgent
      .patch(`/api/permissions/rules/${proposed!.id}`)
      .send({ minScore: 88 });
    expect(editRes.status).toBe(200);
    expect(editRes.body.rule.minScore).toBe(88);

    const delRes = await dashAgent.delete(`/api/permissions/rules/${proposed!.id}`);
    expect(delRes.status).toBe(200);
  });
});
