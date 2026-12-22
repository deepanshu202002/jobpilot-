import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { GOOGLE_CALENDAR_SCOPES } from '@jobpilot/mail';
import { createApp } from './app.js';
import { createServerContext } from './context.js';
import { AccountConnectionManager } from './connections-manager.js';

describe('Phase 2: Account Connection Manager & Auto-Resume', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function makeCtx() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-conn-mgr-'));
    tempDirs.push(tmp);
    const cfg = loadConfig({ homeOverride: tmp });
    const ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ctx.gmailClient.setProxyBridge(undefined);
    return ctx;
  }

  it('tracks OAuth consent URL generation, token expiry/needs_attention, revoke, and task auto-resume', async () => {
    const ctx = await makeCtx();
    try {
      const task = ctx.repos.agent.createTask({
        kind: 'goal',
        status: 'paused',
        blockedReason: 'Gmail OAuth required before triage',
        goalText: 'Check unread recruiter emails',
      });

      const appCfg = {
        clientId: 'cid-123.apps.googleusercontent.com',
        clientSecret: 'csec-xyz',
        redirectUri: 'http://127.0.0.1:4310/api/connections/gmail/oauth-callback',
      };
      // Seed stored Google OAuth app credentials via buildOAuthUrl (encrypted clientSecret)
      ctx.gmailClient.buildOAuthUrl(appCfg.clientId, appCfg.clientSecret, appCfg.redirectUri);

      const started = await ctx.connectionManager.startConnect('google_gmail', {
        resumeTaskId: task.id,
      });
      expect(started.record.status).toBe('pending');
      expect(started.authUrl).toContain('accounts.google.com');
      expect(started.authUrl).toContain('calendar');

      // Simulate OAuth callback saving Gmail-only scopes first -> Calendar shows needs_attention
      ctx.gmailClient.saveOAuthConfig({
        user: 'candidate@example.com',
        clientId: appCfg.clientId,
        clientSecret: appCfg.clientSecret,
        redirectUri: appCfg.redirectUri,
        refreshToken: 'refresh-tok-1',
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      });
      const gmailConnected = await ctx.connectionManager.markConnected('google_gmail', {
        accountLabel: 'candidate@example.com',
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      });
      expect(gmailConnected.resumedTaskIds).toContain(task.id);

      const resumed = ctx.repos.agent.getTask(task.id);
      expect(resumed?.status).toBe('running');
      expect(resumed?.usage?.resumes).toBe(1);

      const notifications = ctx.repos.agent.listDueNotifications(10);
      expect(notifications.some((n) => n.verbatimText.includes('Resuming task'))).toBe(true);

      const calStatus = await ctx.connectionManager.checkStatus('google_calendar');
      expect(calStatus.status).toBe('needs_attention');
      expect(calStatus.lastError).toContain('calendar scopes');

      // Now simulate full scopes + probe expiry
      let probeExpired = false;
      const customMgr = new AccountConnectionManager({
        connectionsRepo: ctx.repos.connections,
        agentRepo: ctx.repos.agent,
        gmailClient: ctx.gmailClient,
        composioPlugin: ctx.composioPlugin,
        auditLogger: ctx.auditLogger,
        eventBus: ctx.eventBus,
        googleProbe: async () =>
          probeExpired ? { ok: false, expired: true, error: 'invalid_grant' } : { ok: true },
      });
      ctx.gmailClient.saveOAuthConfig({
        user: 'candidate@example.com',
        clientId: appCfg.clientId,
        clientSecret: appCfg.clientSecret,
        redirectUri: appCfg.redirectUri,
        refreshToken: 'refresh-tok-2',
        scopes: ['https://www.googleapis.com/auth/gmail.readonly', ...GOOGLE_CALENDAR_SCOPES],
      });
      expect((await customMgr.checkStatus('google_calendar')).status).toBe('connected');

      probeExpired = true;
      const expiredRes = await customMgr.checkStatus('google_gmail');
      expect(expiredRes.status).toBe('expired');
      expect(expiredRes.lastError).toBe('invalid_grant');

      const revoked = await ctx.connectionManager.revoke('google_gmail');
      expect(revoked.status).toBe('not_connected');
      expect(ctx.gmailClient.getOAuthConfig()).toBeNull();
    } finally {
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });

  it('handles browser session login handoff, async watcher resume, and optional composio connector', async () => {
    const ctx = await makeCtx();
    try {
      let naukriLoggedIn = false;
      const mgr = new AccountConnectionManager({
        connectionsRepo: ctx.repos.connections,
        agentRepo: ctx.repos.agent,
        gmailClient: ctx.gmailClient,
        composioPlugin: ctx.composioPlugin,
        auditLogger: ctx.auditLogger,
        eventBus: ctx.eventBus,
        browserSessionProbe: async (provider) =>
          provider === 'naukri' && naukriLoggedIn
            ? { connected: true, label: 'Deepanshu (Naukri)' }
            : { connected: false, reason: 'Login wall active' },
      });

      const task = ctx.repos.agent.createTask({
        kind: 'scraping',
        status: 'session_needed',
        blockedReason: 'Naukri login needed',
      });

      const started = await mgr.startConnect('naukri', { resumeTaskId: task.id });
      expect(started.record.status).toBe('pending');
      expect(started.interactiveUrl).toContain('naukri.com');
      expect(started.instructions).toContain('never typed or stored');

      const stopWatch = mgr.watchUntilConnected('naukri', task.id, {
        intervalMs: 50,
        maxChecks: 10,
      });
      naukriLoggedIn = true;

      await new Promise((r) => setTimeout(r, 140));
      stopWatch();

      const updatedTask = ctx.repos.agent.getTask(task.id);
      expect(updatedTask?.status).toBe('running');
      expect((await mgr.checkStatus('naukri')).status).toBe('connected');

      // Composio stays optional behind Connector
      expect((await mgr.checkStatus('composio')).status).toBe('not_connected');
      ctx.composioPlugin.saveConfig({ enabled: true, apiKey: 'cmp_test_123' });
      expect((await mgr.checkStatus('composio')).status).toBe('connected');
      expect((await mgr.revoke('composio')).status).toBe('not_connected');
    } finally {
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });

  it('exposes /api/agent/connections routes with scoped tokens and idempotency', async () => {
    const ctx = await makeCtx();
    try {
      const app = createApp(ctx).app;
      const { plaintextToken: readTok } = ctx.repos.agent.createToken({
        label: 'read',
        scopes: ['read'],
      });
      const { plaintextToken: writeTok } = ctx.repos.agent.createToken({
        label: 'write',
        scopes: ['read', 'write'],
      });

      const listRes = await request(app)
        .get('/api/agent/connections')
        .set('Authorization', `Bearer ${readTok}`);
      expect(listRes.status).toBe(200);
      expect((listRes.body.connections as Array<{ provider: string }>).length).toBeGreaterThanOrEqual(7);

      const denied = await request(app)
        .post('/api/agent/connections/linkedin/connect')
        .set('Authorization', `Bearer ${readTok}`)
        .send({ idempotencyKey: 'conn-deny-1' });
      expect(denied.status).toBe(403);

      const okRes = await request(app)
        .post('/api/agent/connections/linkedin/connect')
        .set('Authorization', `Bearer ${writeTok}`)
        .send({ idempotencyKey: 'conn-li-1' });
      expect(okRes.status).toBe(200);
      expect(okRes.body.record.status).toBe('pending');
      expect(okRes.body.interactiveUrl).toContain('linkedin.com/login');
    } finally {
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });

  it('connects Gmail & Google Calendar via Composio GoogleProxyBridge, watches completion, and proxies mail/calendar calls', async () => {
    const ctx = await makeCtx();
    try {
      let gmailAuthorized = false;
      let calendarAuthorized = false;
      const proxyCalls: Array<{ toolkit: string; endpoint: string; method: string }> = [];

      ctx.gmailClient.setProxyBridge({
        isAvailable: () => true,
        isToolkitConnected: async (toolkit) => ({
          connected: toolkit === 'gmail' ? gmailAuthorized : calendarAuthorized,
          accountLabel:
            toolkit === 'gmail' && gmailAuthorized
              ? 'composio.user@gmail.com'
              : calendarAuthorized
                ? 'composio:googlecalendar'
                : null,
        }),
        authorizeToolkit: async (toolkit) => ({
          connectionId: `conn_${toolkit}`,
          redirectUrl: `https://connect.composio.dev/oauth/${toolkit}`,
        }),
        revokeToolkit: async (toolkit) => {
          if (toolkit === 'gmail') gmailAuthorized = false;
          else calendarAuthorized = false;
        },
        proxyExecute: async (params) => {
          proxyCalls.push({
            toolkit: params.toolkit,
            endpoint: params.endpoint,
            method: params.method,
          });
          if (params.endpoint.includes('/users/me/profile')) {
            return { status: 200, data: { emailAddress: 'composio.user@gmail.com' } };
          }
          if (params.endpoint.includes('/users/me/drafts')) {
            return { status: 200, data: { id: 'draft_cmp_1' } };
          }
          if (params.endpoint.includes('/users/me/messages/send')) {
            return { status: 200, data: { id: 'msg_cmp_sent_1', threadId: 'thr_1' } };
          }
          if (params.endpoint.includes('/calendars/primary/events') && params.method === 'GET') {
            return {
              status: 200,
              data: {
                items: [
                  {
                    id: 'cal_evt_1',
                    summary: 'AI Engineer Interview',
                    start: { dateTime: '2026-12-20T10:00:00.000Z' },
                    end: { dateTime: '2026-12-20T10:45:00.000Z' },
                  },
                ],
              },
            };
          }
          return { status: 200, data: {} };
        },
      });

      const app = createApp(ctx).app;
      const { plaintextToken: writeTok } = ctx.repos.agent.createToken({
        label: 'composio-tester',
        scopes: ['read', 'write'],
      });

      const startRes = await request(app)
        .post('/api/agent/connections/google_gmail/connect')
        .set('Authorization', `Bearer ${writeTok}`)
        .send({ idempotencyKey: 'cmp-gmail-1' });

      expect(startRes.status).toBe(200);
      expect(startRes.body.record.status).toBe('pending');
      expect(startRes.body.authUrl).toBe('https://connect.composio.dev/oauth/gmail');

      // Flip authorized state upstream and trigger status/watcher completion
      gmailAuthorized = true;
      calendarAuthorized = true;

      const statusRes = await request(app)
        .post('/api/agent/connections/google_gmail/check')
        .set('Authorization', `Bearer ${writeTok}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.connection.status).toBe('connected');
      expect(statusRes.body.connection.accountLabel).toBe('composio.user@gmail.com');

      expect(ctx.gmailClient.getConnectionStatus().mode).toBe('composio');
      const testRes = await ctx.gmailClient.testConnection();
      expect(testRes.ok).toBe(true);
      expect(testRes.mode).toBe('composio');

      const draftId = await ctx.gmailClient.createDraft({
        to: 'recruiter@example.com',
        subject: 'Application',
        body: 'Hello from Composio Gmail!',
      });
      expect(draftId).toBe('draft_cmp_1');

      const sent = await ctx.gmailClient.sendEmail({
        to: 'recruiter@example.com',
        subject: 'Application',
        body: 'Sent via Composio Gmail!',
      });
      expect(sent.messageId).toBe('msg_cmp_sent_1');
      expect(sent.transport).toBe('gmail_api');

      const calStatus = await ctx.connectionManager.checkStatus('google_calendar');
      expect(calStatus.status).toBe('connected');
      expect(ctx.calendarClient.isConnected()).toBe(true);
      const events = await ctx.calendarClient.listEvents();
      expect(events).toHaveLength(1);
      expect(events[0]?.summary).toBe('AI Engineer Interview');
      expect(proxyCalls.some((c) => c.toolkit === 'gmail' && c.endpoint.includes('/drafts'))).toBe(true);
      expect(proxyCalls.some((c) => c.toolkit === 'googlecalendar')).toBe(true);
    } finally {
      ctx.connectionManager.stopAllWatchers();
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });
});
