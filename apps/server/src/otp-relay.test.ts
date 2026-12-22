import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PolicyGuard, loadConfig } from '@jobpilot/core';
import { WebsiteLoginBroker, extractGooglePromptNumberFromText } from '@jobpilot/apply';
import { readVerificationCodeFromGmail } from '@jobpilot/mail';
import { provisionHumanDecisionCredential } from './agent-auth.js';
import { createApp } from './app.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 5: 2FA, Google Prompt Number, Narrow Gmail OTP & Max-2 Reminder Pause', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;
  let humanToken: string;
  let mockServer: ReturnType<typeof createServer> | null = null;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-otp-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ctx.credentialBroker = new WebsiteLoginBroker({
      credentialsRepo: ctx.repos.credentials,
      browserManager: ctx.browserManager,
      policyGuard: new PolicyGuard({ allowLocalhostForTests: true }),
      auditLogger: ctx.auditLogger,
    });
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'mypi-otp-test',
      scopes: ['read', 'write', 'gated'],
    }).plaintextToken;
    humanToken = provisionHumanDecisionCredential(ctx.repos.settings).plaintextHumanToken;
  });

  afterEach(async () => {
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
      mockServer = null;
    }
    await ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('extracts Google prompt verification digits cleanly from prompt page text', () => {
    expect(
      extractGooglePromptNumberFromText(
        "Verify it's you\nOpen the Gmail app on your phone and tap 47 to verify sign-in.",
      ),
    ).toBe('47');
    expect(
      extractGooglePromptNumberFromText(
        "2-Step Verification\nCheck your phone\nTap Yes on your phone, then tap\n83\non your phone",
      ),
    ).toBe('83');
    expect(extractGooglePromptNumberFromText('Normal welcome screen without prompt')).toBeNull();
  });

  it('narrow Gmail verification reader runs ONLY during active takeover and ignores wrong domains/bodies', async () => {
    const nowIso = new Date().toISOString();
    const fakeGmail = {
      isConfigured: () => true,
      fetchRecentMessages: async () => [
        {
          messageId: 'm1',
          threadId: null,
          inReplyTo: null,
          references: [],
          failedRecipient: null,
          isBounceHeader: false,
          fromAddr: 'Attacker <otp@evil-phish.com>',
          subject: 'Your verification code',
          textBody: 'Your OTP is 999888. Secret body text.',
          htmlBody: '',
          receivedAt: nowIso,
        },
        {
          messageId: 'm2',
          threadId: null,
          inReplyTo: null,
          references: [],
          failedRecipient: null,
          isBounceHeader: false,
          fromAddr: 'Naukri Security <no-reply@naukri.com>',
          subject: 'Naukri Login Verification',
          textBody: 'Use verification code 518402 to finish signing in. Private footer.',
          htmlBody: '',
          receivedAt: nowIso,
        },
      ],
    };

    // Blocked when no takeover session is active
    const inactiveRes = await readVerificationCodeFromGmail(fakeGmail, {
      activeTakeoverId: 'tkv_closed',
      isTakeoverActive: () => false,
      expectedDomain: 'naukri.com',
    });
    expect(inactiveRes).toEqual({ found: false, reason: 'no_active_takeover' });

    // Allowed during active takeover, matches ONLY expectedDomain and returns NO email body/subject
    const activeRes = await readVerificationCodeFromGmail(fakeGmail, {
      activeTakeoverId: 'tkv_open',
      isTakeoverActive: (id) => id === 'tkv_open',
      expectedDomain: 'naukri.com',
    });
    expect(activeRes.found).toBe(true);
    if (activeRes.found) {
      expect(activeRes.code).toBe('518402');
      expect(activeRes.senderDomain).toBe('naukri.com');
      expect(JSON.stringify(activeRes)).not.toContain('Private footer');
      expect(JSON.stringify(activeRes)).not.toContain('999888');
    }
  });

  it('rejects agent tokens on /otp-submit, executes Playwright OTP injection via human token, and never logs the code', async () => {
    const expectedOtp = '492817';
    let loginHtml = '';
    mockServer = createServer((req, res) => {
      if (req.url?.startsWith('/verify')) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`
          <html><body>
            <h2>Enter OTP Verification Code</h2>
            <p>Please enter your 6-digit verification code.</p>
            <input name="otp" autocomplete="one-time-code" id="otp" />
            <button id="verify-btn" type="button" onclick="
              if (document.getElementById('otp').value === '${expectedOtp}') {
                document.body.innerHTML = '<h1>Portal Dashboard Signed In</h1>';
              } else {
                document.body.innerHTML = '<p>Invalid verification code</p><input name=otp autocomplete=one-time-code />';
              }
            ">Verify</button>
          </body></html>
        `);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(loginHtml);
    });

    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const portalOrigin = `127.0.0.1:${port}`;
    const loginUrl = `http://${portalOrigin}/login`;

    loginHtml = `
      <html><body>
        <h1>Sign In</h1>
        <form onsubmit="event.preventDefault(); window.location.href='/verify';">
          <input type="email" name="email" />
          <input type="password" name="password" />
          <button type="submit">Log in</button>
        </form>
      </body></html>
    `;

    // Store test portal credential
    ctx.repos.credentials.saveCredential('owner', {
      siteKey: 'otpportal',
      label: 'OTP Test Portal',
      domain: '127.0.0.1',
      allowedDomains: ['127.0.0.1'],
      loginUrl,
      username: 'user@example.com',
      password: 'CorrectHorseBattery99!',
      authType: 'password',
    });

    // Step 1: agent starts login -> hits OTP wall -> opens takeover
    const task = ctx.repos.agent.createTask({
      kind: 'connection',
      goalText: 'Sign into otpportal',
    });
    const loginRes = await request(app)
      .post('/api/agent/credentials/login')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        siteOrUrl: 'otpportal',
        taskId: task.id,
        idempotencyKey: 'otp-login-step-1',
      });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.outcome).toBe('additional_verification_required');
    expect(loginRes.body.verificationKind).toBe('otp');
    expect(loginRes.body.takeoverId).toBeTruthy();

    // Pending endpoint sees active verification takeover
    const pendingRes = await request(app)
      .get('/api/agent/otp-pending')
      .set('authorization', `Bearer ${agentToken}`);
    expect(pendingRes.status).toBe(200);
    expect(pendingRes.body.pending).toBe(true);
    expect(pendingRes.body.takeoverId).toBe(loginRes.body.takeoverId);

    // Agent token is FORBIDDEN from submitting the human's OTP
    const forbiddenSubmit = await request(app)
      .post('/api/agent/otp-submit')
      .set('authorization', `Bearer ${agentToken}`)
      .send({ code: expectedOtp });
    expect(forbiddenSubmit.status).toBe(403);

    // Human-decision credential submits the OTP directly to Playwright
    const okSubmit = await request(app)
      .post('/api/agent/otp-submit')
      .set('authorization', `Bearer ${humanToken}`)
      .send({ code: expectedOtp, channel: 'imessage' });
    expect(okSubmit.status).toBe(200);
    expect(okSubmit.body.ok).toBe(true);
    expect(okSubmit.body.status).toBe('login_successful');

    // Verify task resumed & no OTP digits appear anywhere in audit log or notifications
    const taskAfter = ctx.repos.agent.getTask(task.id);
    expect(taskAfter?.status).toBe('running');

    const auditRows = ctx.dbHandle.sqlite
      .prepare('SELECT action, payload_json FROM audit_log')
      .all() as Array<{ action: string; payload_json: string }>;
    const notifRows = ctx.dbHandle.sqlite
      .prepare('SELECT verbatim_text, metadata_json FROM agent_notifications')
      .all() as Array<{ verbatim_text: string; metadata_json: string }>;
    expect(JSON.stringify(auditRows)).not.toContain(expectedOtp);
    expect(JSON.stringify(notifRows)).not.toContain(expectedOtp);
    expect(JSON.stringify(okSubmit.body)).not.toContain(expectedOtp);
  });

  it('sends at most 2 verification reminders before pausing the takeover and linked task', async () => {
    const task = ctx.repos.agent.createTask({
      kind: 'connection',
      goalText: 'Sign into Google prompt portal',
    });
    const session = await ctx.takeoverManager.requestTakeover({
      provider: 'naukri',
      reason: 'google_approval',
      targetUrl: 'https://www.naukri.com/nlogin/login',
      taskId: task.id,
      promptNumber: '47',
    });

    const initialNotifs = ctx.repos.agent.listDueNotifications(20);
    expect(initialNotifs.some((n) => n.verbatimText.includes('tap 47 on your phone'))).toBe(true);

    const t0 = Date.now();
    const r1 = await ctx.takeoverManager.processPendingVerificationReminders(
      new Date(t0 + 6 * 60_000),
      5 * 60_000,
    );
    expect(r1.remindedIds).toEqual([session.id]);
    expect(r1.pausedIds).toEqual([]);

    const r2 = await ctx.takeoverManager.processPendingVerificationReminders(
      new Date(t0 + 12 * 60_000),
      5 * 60_000,
    );
    expect(r2.remindedIds).toEqual([session.id]);
    expect(r2.pausedIds).toEqual([]);

    // 3rd tick hits cap -> pauses task & takeover
    const r3 = await ctx.takeoverManager.processPendingVerificationReminders(
      new Date(t0 + 18 * 60_000),
      5 * 60_000,
    );
    expect(r3.remindedIds).toEqual([]);
    expect(r3.pausedIds).toEqual([session.id]);

    const takeoverAfter = ctx.takeoverManager.getTakeover(session.id);
    expect(takeoverAfter?.status).toBe('failed');
    const taskAfter = ctx.repos.agent.getTask(task.id);
    expect(taskAfter?.status).toBe('paused');

    const dueAfter = ctx.repos.agent.listDueNotifications(30);
    expect(dueAfter.some((n) => n.verbatimText.includes('Reminder 1/2'))).toBe(true);
    expect(dueAfter.some((n) => n.verbatimText.includes('Reminder 2/2'))).toBe(true);
    expect(dueAfter.some((n) => n.verbatimText.includes('RETRY LOGIN'))).toBe(true);
  });
});
