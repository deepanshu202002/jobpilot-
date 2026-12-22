import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { profilePreferencesSchema } from '@jobpilot/shared';
import { createApp } from './app.js';
import { ensurePasscodeInitialized, resetPasscode } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 6 (F9 & F10): Search Profile Learning, Risk-Classed Chat Setters, Undo & Inbound Resume Upload', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-p6-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    app = createApp(ctx).app;
    agentToken = ctx.repos.agent.createToken({
      label: 'p6-agent',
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

  it('reports onboarding gaps and updates/undoes Search Profile fields with risk classification', async () => {
    // Initially missing profile, resume, roles, google login
    const onb1 = await request(app)
      .get('/api/agent/onboarding/status')
      .set('authorization', `Bearer ${agentToken}`);
    expect(onb1.status).toBe(200);
    expect(onb1.body.missingSteps.length).toBeGreaterThanOrEqual(3);

    // Seed profile
    ctx.repos.profile.upsertProfile({
      fullName: 'Deepanshu Moorjani',
      email: 'deep@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
    });

    // Low-risk fields update immediately + support multi-step undo
    const u1 = await request(app)
      .post('/api/agent/search-profile/update')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        targetRoles: ['AI Engineer', 'Full Stack Developer'],
        locations: ['Bengaluru', 'Remote'],
        yearsOfExperience: 1,
        scoreThreshold: 80,
      });
    expect(u1.status).toBe(200);
    expect(u1.body.status).toBe('applied');
    expect(ctx.repos.profile.getProfile()?.preferences.scoreThreshold).toBe(80);
    expect(ctx.repos.profile.getProfile()?.preferences.targetRoles).toEqual([
      'AI Engineer',
      'Full Stack Developer',
    ]);

    const u2 = await request(app)
      .post('/api/agent/search-profile/update')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        excludedTitleKeywords: ['senior', 'staff', 'principal'],
        remotePreference: 'remote_only',
      });
    expect(u2.status).toBe(200);
    expect(ctx.repos.profile.getProfile()?.preferences.remotePreference).toBe('remote_only');

    // Undo reverts u2 while keeping u1
    const undo1 = await request(app)
      .post('/api/agent/search-profile/undo')
      .set('authorization', `Bearer ${agentToken}`)
      .send({});
    expect(undo1.status).toBe(200);
    expect(undo1.body.undone).toBe(true);
    expect(ctx.repos.profile.getProfile()?.preferences.remotePreference).toBe('any');
    expect(ctx.repos.profile.getProfile()?.preferences.scoreThreshold).toBe(80);

    // High-risk threshold relaxation (scoreThreshold < 55) requires confirmation & rejects untrusted triggers
    const untrusted = await request(app)
      .post('/api/agent/search-profile/update')
      .set('authorization', `Bearer ${agentToken}`)
      .set('x-untrusted-trigger', 'true')
      .send({ scoreThreshold: 40 });
    expect(untrusted.status).toBe(403);

    const staged = await request(app)
      .post('/api/agent/search-profile/update')
      .set('authorization', `Bearer ${agentToken}`)
      .send({ scoreThreshold: 40 });
    expect(staged.status).toBe(200);
    expect(staged.body.status).toBe('pending_approval');
    expect(ctx.repos.profile.getProfile()?.preferences.scoreThreshold).toBe(80);
    expect(staged.body.approvalId).toBeTruthy();
    expect(ctx.repos.approvals.getById(staged.body.approvalId)?.status).toBe('pending');
  });

  it('learns explicit Search Profile proposals without silently mutating preferences and exposes them on the dashboard API', async () => {
    ctx.repos.profile.upsertProfile({
      fullName: 'Deepanshu Moorjani',
      email: 'deep@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
      preferences: profilePreferencesSchema.parse({
        targetRoles: ['Backend Engineer'],
        excludedTitleKeywords: [],
      }),
    });

    // Propose adding 'senior' to excludedTitleKeywords (must NOT apply silently!)
    const propRes = await request(app)
      .post('/api/agent/search-profile/proposals')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        field: 'excludedTitleKeywords',
        action: 'add',
        proposedValue: 'senior',
        reason: 'User skipped 3 senior roles noting "too senior"',
        source: 'decision_pattern',
      });
    expect(propRes.status).toBe(201);
    expect(ctx.repos.profile.getProfile()?.preferences.excludedTitleKeywords).toEqual([]);

    // Rejecting leaves Search Profile unchanged
    const propReject = await request(app)
      .post('/api/agent/search-profile/proposals')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        field: 'dealBreakers',
        action: 'add',
        proposedValue: 'Startups',
        reason: 'Skipped one startup',
        source: 'chat',
      });
    expect(propReject.status).toBe(201);

    const rejectRes = await request(app)
      .post(`/api/agent/search-profile/proposals/${propReject.body.proposal.id}/decide`)
      .set('authorization', `Bearer ${agentToken}`)
      .send({ decision: 'rejected' });
    expect(rejectRes.status).toBe(200);
    expect(ctx.repos.profile.getProfile()?.preferences.dealBreakers).toEqual([]);

    // Dashboard sees both and accepts the first one
    const passcode =
      ensurePasscodeInitialized(ctx.repos.settings) ??
      resetPasscode(ctx.repos.settings, ctx.repos.sessions);
    const dash = request.agent(app);
    await dash.post('/api/auth/login').send({ passcode });

    const listDash = await dash.get('/api/profile/learned');
    expect(listDash.status).toBe(200);
    expect(listDash.body.proposals.length).toBeGreaterThanOrEqual(2);

    const acceptDash = await dash
      .post(`/api/profile/learned/${propRes.body.proposal.id}/decide`)
      .send({ decision: 'accepted' });
    expect(acceptDash.status).toBe(200);
    expect(ctx.repos.profile.getProfile()?.preferences.excludedTitleKeywords).toContain('senior');
  });

  it('ingests an inbound PDF resume upload, validates magic bytes, stages facts pending YES confirmation, and sets role tags', async () => {
    const fakePdf = Buffer.from('not really a pdf');
    const badRes = await request(app)
      .post('/api/agent/resumes/inbound')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        filename: 'fake.pdf',
        contentType: 'application/pdf',
        dataBase64: fakePdf.toString('base64'),
      });
    expect(badRes.status).toBe(400);

    // Valid minimal spec-compliant PDF containing candidate text
    const makeValidTestPdf = (lines: string[]): Buffer => {
      const contentOps = lines
        .map((line, i) => `(${line.replace(/[()\\]/g, '\\$&')}) Tj${i < lines.length - 1 ? ' 0 -16 Td' : ''}`)
        .join(' ');
      const stream = `BT /F1 12 Tf 72 720 Td ${contentOps} ET\n`;
      const objs = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 4 0 R >> >> >>\nendobj\n',
        '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
        `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
      ];
      let body = '%PDF-1.4\n';
      const offsets: number[] = [];
      for (const obj of objs) {
        offsets.push(Buffer.byteLength(body, 'utf8'));
        body += obj;
      }
      const xrefPos = Buffer.byteLength(body, 'utf8');
      body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
      for (const off of offsets) {
        body += `${String(off).padStart(10, '0')} 00000 n \n`;
      }
      body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
      return Buffer.from(body, 'utf8');
    };

    const validPdfBuf = makeValidTestPdf([
      'Deepanshu Moorjani',
      'Skills: TypeScript, Python, React, PostgreSQL',
      'Experience: Built JobPilot AI automation and RAG pipelines',
    ]);

    const okRes = await request(app)
      .post('/api/agent/resumes/inbound')
      .set('authorization', `Bearer ${agentToken}`)
      .send({
        filename: 'Deepanshu_CV.pdf',
        contentType: 'application/pdf',
        roleTag: 'AI Engineer',
        dataBase64: validPdfBuf.toString('base64'),
      });
    expect(okRes.status).toBe(201);
    expect(okRes.body.resume.roleTag).toBe('AI Engineer');
    expect(okRes.body.pendingConfirmation).toBe(true);
    expect(okRes.body.replyText).not.toMatch(/YES\s+\d{4}|JP-/i);

    // Extracted facts stay UNCONFIRMED until user confirms through Phase 3 evidence verification
    expect(ctx.repos.profile.listFacts(undefined, { confirmedOnly: true })).toHaveLength(0);

    // Retag resume cleanly
    const retag = await request(app)
      .post(`/api/agent/resumes/${okRes.body.resume.id}/role-tag`)
      .set('authorization', `Bearer ${agentToken}`)
      .send({ roleTag: 'Backend Engineer', isDefault: true });
    expect(retag.status).toBe(200);
    expect(retag.body.resume.roleTag).toBe('Backend Engineer');
    expect(retag.body.resume.isDefault).toBe(true);
  });
});
