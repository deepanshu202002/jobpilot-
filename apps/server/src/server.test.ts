import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { profilePreferencesSchema } from '@jobpilot/shared';
import { resetPasscode } from './auth.js';
import { createApp } from './app.js';
import { createServerContext, type ServerContext } from './context.js';

describe('@jobpilot/server', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  async function setupTestApp(): Promise<{
    app: ReturnType<typeof createApp>['app'];
    ctx: ServerContext;
    passcode: string;
  }> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-srv-'));
    const config = loadConfig({ homeOverride: tmpDir });
    config.ollamaBaseUrl = 'http://127.0.0.1:1/v1';
    const ctx = await createServerContext(config, {
      disableKeytar: true,
      disableFileLogs: true,
    });
    // Keep route integration tests deterministic and isolated from local Ollama daemon
    ctx.repos.providers.upsert({
      id: 'ollama',
      name: 'Ollama (Test Stub)',
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'llama3.1:8b',
      embeddingModel: null,
      priority: 1,
      enabled: false,
      localOnly: true,
      rpmLimit: 120,
      dailyLimit: 5000,
    });
    // Keep route integration tests offline/deterministic (no live Remotive network calls on POST /api/runs)
    ctx.repos.profile.upsertProfile({
      fullName: 'Test User',
      email: 'test@example.com',
      phone: '',
      location: 'Remote',
      links: {},
      preferences: profilePreferencesSchema.parse({
        targetRoles: ['AI Engineer'],
        locations: ['Remote'],
        enabledSources: ['greenhouse'],
      }),
    });
    const { app } = createApp(ctx);
    ctx.approvalManager.setOnApproved(async () => {
      // Tested directly in @jobpilot/apply e2e suite
    });
    const passcode = resetPasscode(ctx.repos.settings, ctx.repos.sessions);

    cleanups.push(async () => {
      ctx.scheduler.stopAll();
      ctx.stopRun?.();
      await ctx.waitForActiveRun?.();
      ctx.dbHandle.close();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
    });

    return { app, ctx, passcode };
  }

  it('requires authentication for protected routes and sets httpOnly cookie on login', async () => {
    const { app, ctx, passcode } = await setupTestApp();

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const unauth = await request(app).get('/api/providers');
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe('UNAUTHORIZED');

    const badLogin = await request(app)
      .post('/api/auth/login')
      .send({ passcode: 'wrong-passcode' });
    expect(badLogin.status).toBe(401);

    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ passcode });
    expect(login.status).toBe(200);
    expect(login.body.authenticated).toBe(true);
    expect(login.headers['set-cookie']?.[0]).toContain('HttpOnly');

    const providers = await agent.get('/api/providers');
    expect(providers.status).toBe(200);
    expect(providers.body.providers.length).toBeGreaterThanOrEqual(1);
    expect(providers.body.health).toBeDefined();
    expect(providers.body.networkConfig).toBeDefined();

    // Base URL validation blocks Gemini without trailing slash
    const badGemini = await agent.put('/api/providers').send({
      id: 'gemini',
      name: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-2.5-flash',
      priority: 1,
      enabled: true,
      localOnly: false,
      rpmLimit: 15,
      dailyLimit: 1500,
    });
    expect(badGemini.status).toBe(400);

    // Network & proxy config endpoint persists settings cleanly
    const netUpdate = await agent.put('/api/providers/network').send({
      proxyUrl: null,
      noProxy: 'localhost,127.0.0.1',
      preferIpv4: true,
      connectTimeoutMs: 8000,
      totalTimeoutMs: 45000,
    });
    expect(netUpdate.status).toBe(200);
    expect(netUpdate.body.networkConfig.preferIpv4).toBe(true);

    // Secrets saved via API must never be echoed back
    const putProvider = await agent.put('/api/providers').send({
      id: 'groq',
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile',
      priority: 2,
      enabled: true,
      localOnly: false,
      apiKey: 'gsk_super_secret_123',
      rpmLimit: 30,
      dailyLimit: 1000,
    });
    expect(putProvider.status).toBe(200);
    expect(JSON.stringify(putProvider.body)).not.toContain('gsk_super_secret_123');
    expect(putProvider.body.provider.hasApiKey).toBe(true);

    // Updating model/priority without re-sending apiKey updates model and preserves key
    const updateProvider = await agent.put('/api/providers').send({
      id: 'groq',
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.1-8b-instant',
      priority: 0,
      enabled: true,
      localOnly: false,
      rpmLimit: 30,
      dailyLimit: 1000,
    });
    expect(updateProvider.status).toBe(200);
    expect(updateProvider.body.provider.model).toBe('llama-3.1-8b-instant');
    expect(updateProvider.body.provider.priority).toBe(0);
    expect(updateProvider.body.provider.hasApiKey).toBe(true);

    // CSRF check blocks mismatched Origin
    const csrfBlocked = await agent
      .post('/api/runs')
      .set('Origin', 'https://evil.example.com')
      .set('Host', '127.0.0.1:4310');
    expect(csrfBlocked.status).toBe(403);

    const runRes = await agent.post('/api/runs').send({ sources: ['greenhouse'] });
    expect(runRes.status).toBe(202);
    expect(runRes.body.runId).toBeTruthy();
    expect(runRes.body.sources).toEqual(['greenhouse']);

    const stopRes = await agent.post('/api/runs/stop');
    expect(stopRes.status).toBe(200);
    expect(typeof stopRes.body.stopped).toBe('boolean');
    await ctx.waitForActiveRun?.();

    const metrics = await agent.get('/api/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.body.jobsByStatus).toBeDefined();

    // Facts CRUD
    const factRes = await agent.post('/api/facts').send({
      kind: 'experience',
      text: 'Designed distributed RAG retrieval at Acme Corp (2024)',
      structured: { company: 'Acme Corp' },
    });
    expect(factRes.status).toBe(201);
    const factId = factRes.body.fact.id as string;

    const factsList = await agent.get('/api/facts');
    expect(factsList.status).toBe(200);
    expect(factsList.body.facts.some((f: { id: string }) => f.id === factId)).toBe(true);

    // Upload validation rejects fake PDF magic bytes
    const fakePdf = await agent
      .post('/api/resumes')
      .field('roleTag', 'AI Engineer')
      .attach('file', Buffer.from('NOT_A_REAL_PDF'), 'spoofed.pdf');
    expect(fakePdf.status).toBe(400);

    // Sources & Jobs API
    const sourcesRes = await agent.get('/api/sources');
    expect(sourcesRes.status).toBe(200);
    expect(sourcesRes.body.sources.length).toBeGreaterThanOrEqual(5);

    const cfgRes = await agent.put('/api/sources/config').send({
      greenhouseBoards: ['acme'],
      leverSites: [],
      ashbyBoards: [],
      adzunaQueries: [],
    });
    expect(cfgRes.status).toBe(200);

    const seededJob = ctx.repos.jobs.upsertByDedupeHash({
      source: 'greenhouse',
      externalId: 'j-101',
      url: 'https://boards.greenhouse.io/acme/jobs/101',
      company: 'Acme AI',
      title: 'AI Engineer',
      location: 'Remote',
      remote: true,
      description: 'Build production TypeScript and LLM agents with RAG.',
      dedupeHash: 'srv-test-hash-1',
    });

    const jobsList = await agent.get('/api/jobs?source=greenhouse,lever');
    expect(jobsList.status).toBe(200);
    expect(jobsList.body.total).toBe(1);

    const skipRes = await agent.post(`/api/jobs/${seededJob.job.id}/skip`);
    expect(skipRes.status).toBe(200);
    expect(skipRes.body.job.status).toBe('skipped');

    // Approvals & Connections API
    const reqApp = await agent.post(`/api/jobs/${seededJob.job.id}/request-approval`);
    expect(reqApp.status).toBe(201);
    const approvalId = reqApp.body.approval.id as string;

    const appList = await agent.get('/api/approvals?status=pending');
    expect(appList.status).toBe(200);
    expect(appList.body.approvals.some((a: { id: string }) => a.id === approvalId)).toBe(true);

    const decideRes = await agent
      .post(`/api/approvals/${approvalId}/decide`)
      .send({ decision: 'approved' });
    expect(decideRes.status).toBe(200);
    expect(decideRes.body.approval.status).toBe('approved');

    const connRes = await agent.get('/api/connections');
    expect(connRes.status).toBe(200);
    expect(connRes.body.telegram).toBeDefined();

    // Answer Bank CRUD & Applications list
    const ansCreate = await agent.post('/api/answers').send({
      questionText: 'Are you authorized to work in the US?',
      answerText: 'Yes',
      factIds: [],
    });
    expect(ansCreate.status).toBe(201);
    const ansList = await agent.get('/api/answers');
    expect(ansList.status).toBe(200);
    expect(ansList.body.answers.length).toBe(1);

    const appsList = await agent.get('/api/applications');
    expect(appsList.status).toBe(200);

    // Templates, Outreach, and Emails tracking API
    const tplRes = await agent.post('/api/templates').send({
      roleTag: 'AI Engineer',
      subjectTemplate: 'Hello {{company}}',
      bodyTemplate: 'Applying for {{title}}: {{facts}}',
    });
    expect(tplRes.status).toBe(201);

    const outRes = await agent
      .post(`/api/jobs/${seededJob.job.id}/outreach`)
      .send({ toEmail: 'recruiter@acme.ai', templateId: tplRes.body.template.id });
    expect(outRes.status).toBe(201);
    expect(outRes.body.outreach.status).toBe('drafted');

    const emailsRes = await agent.get('/api/emails');
    expect(emailsRes.status).toBe(200);
    expect(emailsRes.body.dailySummary).toContain('jobpilot Daily Summary');

    // Contacts, suppression, outreach edit/approval/send guard, and document preview
    const manualContact = await agent.post('/api/contacts').send({
      companyName: 'Acme AI',
      jobId: seededJob.job.id,
      email: 'talent@acme.ai',
      name: 'Alice',
    });
    expect(manualContact.status).toBe(201);
    expect(manualContact.body.contact.sourceUrl).toBe('manual://user-entered');

    const jobContacts = await agent.get(`/api/jobs/${seededJob.job.id}/contacts`);
    expect(jobContacts.status).toBe(200);
    expect(
      jobContacts.body.contacts.some((c: { email: string }) => c.email === 'talent@acme.ai'),
    ).toBe(true);

    const outId = outRes.body.outreach.id as string;
    const patchOut = await agent.patch(`/api/outreach/${outId}`).send({
      subject: 'Updated Application for AI Engineer',
      body: 'Hi Team, sharing my distributed RAG retrieval work at Acme Corp (2024).',
    });
    expect(patchOut.status).toBe(200);
    expect(patchOut.body.outreach.subject).toBe('Updated Application for AI Engineer');

    const reqOutApp = await agent.post(`/api/outreach/${outId}/request-approval`).send({});
    expect(reqOutApp.status).toBe(200);
    expect(reqOutApp.body.outreach.status).toBe('pending_approval');

    const decideOut = await agent
      .post(`/api/outreach/${outId}/decide`)
      .send({ decision: 'approved' });
    expect(decideOut.status).toBe(200);
    expect(decideOut.body.outreach.status).toBe('approved');

    // Sending is blocked by default draft-only mode
    const blockedSend = await agent.post(`/api/outreach/${outId}/send`).send({});
    expect(blockedSend.status).toBe(403);

    // Suppression CRUD
    const supAdd = await agent.post('/api/suppression').send({
      emailOrDomain: 'spam@example.org',
      reason: 'user_blocked',
    });
    expect(supAdd.status).toBe(201);
    const supList = await agent.get('/api/suppression');
    expect(supList.status).toBe(200);
    expect(supList.body.entries).toHaveLength(1);
    const supDel = await agent.delete(`/api/suppression/${supAdd.body.entry.id}`);
    expect(supDel.status).toBe(200);
  });
});
