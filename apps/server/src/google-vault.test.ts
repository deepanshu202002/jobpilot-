import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { ensurePasscodeInitialized, resetPasscode } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';

describe('F7: Global Google Vault & Advanced Site Logins API', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-gvault-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'gvault-agent',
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

  it('stores, masks, reveals with passcode, tests, removes, and forgets global Google login cleanly', async () => {
    const passcode =
      ensurePasscodeInitialized(ctx.repos.settings) ??
      resetPasscode(ctx.repos.settings, ctx.repos.sessions);
    const agent = request.agent(app);
    const loginRes = await agent.post('/api/auth/login').send({ passcode });
    expect(loginRes.status).toBe(200);

    // Initially empty
    const initGet = await agent.get('/api/credentials/google');
    expect(initGet.status).toBe(200);
    expect(initGet.body.googleAccount).toBeNull();
    expect(initGet.body.googleSessionPolicy).toBe('keep_session');

    // Save Google email + password with zero URL/domain required
    const googlePass = 'GoogleTestPass#42!';
    const putRes = await agent.put('/api/credentials/google').send({
      email: 'jobseeker.test@gmail.com',
      password: googlePass,
    });
    expect(putRes.status).toBe(200);
    expect(putRes.body.googleAccount.saved).toBe(true);
    expect(putRes.body.googleAccount.emailMasked).toContain('@gmail.com');
    expect(putRes.body.googleAccount.hasPassword).toBe(true);
    expect(JSON.stringify(putRes.body)).not.toContain(googlePass);
    expect(JSON.stringify(putRes.body)).not.toContain('jobseeker.test@gmail.com');

    // Excluded from "Other site logins (advanced)" list
    const listOther = await agent.get('/api/credentials');
    expect(listOther.status).toBe(200);
    expect(listOther.body.credentials).toHaveLength(0);

    // Reveal requires passcode & writes audit entry
    const badReveal = await agent.post('/api/credentials/google_account/reveal').send({
      passcode: 'wrong-passcode',
    });
    expect(badReveal.status).toBe(403);

    const okReveal = await agent.post('/api/credentials/google_account/reveal').send({
      passcode,
    });
    expect(okReveal.status).toBe(200);
    expect(okReveal.body.username).toBe('jobseeker.test@gmail.com');
    expect(okReveal.body.password).toBe(googlePass);

    // Advanced site login works WITHOUT loginUrl (optional URL)
    const advPass = 'PortalPass#99!';
    const advSave = await agent.post('/api/credentials').send({
      siteKey: 'acme-careers',
      label: 'Acme Careers',
      domain: 'careers.acme.io',
      username: 'jobseeker.test@gmail.com',
      password: advPass,
      authType: 'password',
    });
    expect(advSave.status).toBe(201);
    expect(advSave.body.credential.domain).toBe('careers.acme.io');
    expect(advSave.body.credential.loginUrl).toBe('');
    expect(JSON.stringify(advSave.body)).not.toContain(advPass);

    // Agent API can NEVER read plaintext passwords or delete via untrusted trigger
    const agentInjForget = await request(app)
      .post('/api/agent/credentials/forget-google')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('x-untrusted-trigger', 'true')
      .send({ idempotencyKey: 'forget-inj-1' });
    expect(agentInjForget.status).toBe(403);

    // Legitimate "forget my Google password" removes it cleanly & writes audit entry
    const forgetRes = await request(app)
      .post('/api/agent/credentials/forget-google')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ idempotencyKey: 'forget-ok-1' });
    expect(forgetRes.status).toBe(200);
    expect(forgetRes.body.removed).toBe(true);

    const afterGet = await agent.get('/api/credentials/google');
    expect(afterGet.body.googleAccount).toBeNull();

    const audits = ctx.dbHandle.sqlite
      .prepare('SELECT action, payload_json FROM audit_log')
      .all() as Array<{ action: string; payload_json: string }>;
    expect(audits.some((a) => a.action === 'credential.google_saved')).toBe(true);
    expect(audits.some((a) => a.action === 'credential.google_removed')).toBe(true);
    expect(JSON.stringify(audits)).not.toContain(googlePass);
  });
});
