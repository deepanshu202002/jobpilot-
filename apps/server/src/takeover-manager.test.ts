import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { PolicyGuard, loadConfig } from '@jobpilot/core';
import { GuardedBrowserToolbox } from '@jobpilot/apply';
import { createApp } from './app.js';
import { createServerContext } from './context.js';

describe('Phase 4: Async Human Takeover & Continuation Flow', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('pauses task when security wall triggers takeover, queues notification, and resumes when completed', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-takeover-'));
    tempDirs.push(tmp);
    const cfg = loadConfig({ homeOverride: tmp });
    const ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });

    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`
        <html><body>
          <h2>Verify you are human</h2>
          <div class="g-recaptcha" data-sitekey="mock-key"></div>
          <form><input type="password" /><button>Sign in</button></form>
        </body></html>
      `);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const toolbox = new GuardedBrowserToolbox({
        browserManager: ctx.browserManager,
        policyGuard: new PolicyGuard({ allowLocalhostForTests: true }),
        allowedHosts: ['127.0.0.1'],
        sleepFn: async () => undefined,
      });

      const task = ctx.repos.agent.createTask({
        kind: 'scraping',
        status: 'running',
        goalText: 'Fetch today jobs on Naukri',
      });

      const snap = await toolbox.inspectPage(`http://127.0.0.1:${port}/jobs`, { headless: true });
      expect(snap.securityWall.kind).toBe('captcha');

      const session = await ctx.takeoverManager.requestTakeover({
        provider: 'naukri',
        reason: 'captcha',
        targetUrl: snap.url,
        taskId: task.id,
        detail: snap.securityWall.detail,
      });
      expect(session.status).toBe('waiting_for_human');

      const pausedTask = ctx.repos.agent.getTask(task.id);
      expect(pausedTask?.status).toBe('session_needed');
      expect((pausedTask?.cursor as { takeoverId?: string })?.takeoverId).toBe(session.id);

      const naukriConn = ctx.repos.connections.get('naukri');
      expect(naukriConn?.status).toBe('needs_attention');

      const alerts = ctx.repos.agent.listDueNotifications(10);
      expect(alerts.some((a) => a.eventType === 'session_needed')).toBe(true);

      // User completes human takeover via Dashboard
      const completed = await ctx.takeoverManager.completeTakeover(session.id, 'completed');
      expect(completed.session.status).toBe('completed');
      expect(completed.resumedTaskIds).toContain(task.id);

      const resumedTask = ctx.repos.agent.getTask(task.id);
      expect(resumedTask?.status).toBe('running');
      expect(ctx.repos.connections.get('naukri')?.status).toBe('connected');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  }, 30_000);

  it('exposes /api/agent/takeovers safely for agent read/request while keeping human resolve dashboard-only', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-takeover-api-'));
    tempDirs.push(tmp);
    const cfg = loadConfig({ homeOverride: tmp });
    const ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    const app = createApp(ctx).app;

    try {
      const { plaintextToken: writeTok } = ctx.repos.agent.createToken({
        label: 'agent-w',
        scopes: ['read', 'write'],
      });

      const reqRes = await request(app)
        .post('/api/agent/takeovers')
        .set('Authorization', `Bearer ${writeTok}`)
        .send({
          idempotencyKey: 'tkv-req-1',
          provider: 'linkedin',
          reason: 'login',
          targetUrl: 'https://www.linkedin.com/login',
        });
      expect(reqRes.status).toBe(201);
      const takeoverId = reqRes.body.session.id as string;

      // Agent token cannot hit dashboard /api/takeovers/:id/resolve directly (cookie auth required)
      const unauthorizedResolve = await request(app)
        .post(`/api/takeovers/${takeoverId}/resolve`)
        .set('Authorization', `Bearer ${writeTok}`)
        .send({ outcome: 'completed' });
      expect(unauthorizedResolve.status).toBe(401);
    } finally {
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });
});
