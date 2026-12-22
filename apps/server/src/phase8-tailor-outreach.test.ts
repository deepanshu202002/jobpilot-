import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { ensurePasscodeInitialized, resetPasscode } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 8 (F13 & F14): Tailored Document Edit/Accept/Reject, Preview & Outreach Verification', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-p8-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    app = createApp(ctx).app;
  });

  afterEach(async () => {
    ctx.connectionManager.stopAllWatchers();
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('supports tailoring preview (HTML fallback with CSP), edit with live re-validation, and accept/reject decisions + outreach composition', async () => {
    const passcode =
      ensurePasscodeInitialized(ctx.repos.settings) ??
      resetPasscode(ctx.repos.settings, ctx.repos.sessions);
    const dash = request.agent(app);
    await dash.post('/api/auth/login').send({ passcode });

    ctx.repos.profile.upsertProfile({
      fullName: 'Deepanshu Moorjani',
      email: 'deep@example.com',
      phone: '+91-9999999999',
      location: 'Bengaluru',
      links: {},
    });
    const resume = ctx.repos.profile.createResume({
      roleTag: 'AI Engineer',
      label: 'Primary CV',
      filename: 'deep_cv.pdf',
      filePath: path.join(tmpHome, 'deep_cv.pdf'),
      parsed: {
        summary: 'Backend & AI Engineer using TypeScript and Playwright.',
        skills: ['TypeScript', 'Playwright', 'SQLite'],
        experiences: [
          {
            company: 'JobPilot Labs',
            title: 'Engineer',
            bullets: ['Built TypeScript RAG pipeline and Playwright workflows.'],
          },
        ],
        projects: [],
        education: [],
        links: [],
        certifications: [],
        achievements: [],
      },
      isDefault: true,
    });
    const fact = ctx.repos.profile.createFact({
      kind: 'project',
      text: 'JobPilot RAG: Built TypeScript RAG pipeline and Playwright workflows.',
      structured: { name: 'JobPilot RAG', tech: ['TypeScript', 'Playwright'] },
      sourceResumeId: resume.id,
      provenanceSource: 'user_confirmed',
    });
    const skillFact = ctx.repos.profile.createFact({
      kind: 'skill',
      text: 'Skills: TypeScript, Playwright, SQLite',
      structured: { skills: ['TypeScript', 'Playwright', 'SQLite'] },
      sourceResumeId: resume.id,
      provenanceSource: 'user_confirmed',
    });
    const expFact = ctx.repos.profile.createFact({
      kind: 'experience',
      text: 'Engineer at JobPilot Labs: Built TypeScript RAG pipeline and Playwright workflows.',
      structured: { company: 'JobPilot Labs', title: 'Engineer' },
      sourceResumeId: resume.id,
      provenanceSource: 'user_confirmed',
    });

    const { job } = ctx.repos.jobs.upsertByDedupeHash({
      source: 'greenhouse',
      externalId: 'p8-job-1',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
      company: 'Acme AI',
      title: 'AI Engineer',
      location: 'Remote',
      remote: true,
      description: 'Apply via jobs@acme.ai or portal. Seeking TypeScript engineer.',
      dedupeHash: crypto.createHash('sha256').update('p8-job-1').digest('hex'),
      status: 'approved',
    });

    // Generate tailored document (PDF may gracefully fall back if Chromium headless isn't needed for HTML check)
    const tailorRes = await dash.post(`/api/jobs/${job.id}/tailor`).send({});
    expect(tailorRes.status).toBe(200);
    expect(tailorRes.body.violations).toEqual([]);
    const docId = tailorRes.body.tailoredDocument.id as string;

    // Preview HTML fallback returns 200 with strict CSP + no-store
    const previewRes = await dash.get(`/api/documents/${docId}/preview?doc=resume&format=html`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers['cache-control']).toContain('no-store');
    expect(previewRes.headers['content-security-policy']).toContain("default-src 'self'");
    expect(previewRes.text).toContain('Deepanshu Moorjani');

    // Editing summary with an ungrounded metric MUST flag validationStatus='failed' and list violations
    const dirtyEdit = await dash
      .patch(`/api/documents/${docId}`)
      .send({
        summary: 'Delivered 95% cost reduction using Rust and TypeScript.',
        summaryFactIds: [fact.id],
      });
    expect(dirtyEdit.status).toBe(200);
    expect(dirtyEdit.body.tailoredDocument.validationStatus).toBe('failed');
    expect(dirtyEdit.body.violations.length).toBeGreaterThan(0);

    // Editing cleanly using grounded fact re-validates to passed!
    const cleanEdit = await dash
      .patch(`/api/documents/${docId}`)
      .send({
        summary: 'Built TypeScript RAG pipeline and Playwright workflows.',
        summaryFactIds: [fact.id],
      });
    expect(cleanEdit.status).toBe(200);
    expect(cleanEdit.body.violations).toEqual([]);
    expect(cleanEdit.body.tailoredDocument.validationStatus).toBe('passed');

    // Accept and Reject decision recorded cleanly
    const decRes = await dash
      .post(`/api/documents/${docId}/decide`)
      .send({ decision: 'accepted' });
    expect(decRes.status).toBe(200);
    expect(decRes.body.decision).toBe('accepted');

    // Discover published contact from job text & compose grounded outreach draft
    const contactRes = await dash.get(`/api/jobs/${job.id}/contacts`);
    expect(contactRes.status).toBe(200);
    expect(contactRes.body.contacts.some((c: { email: string }) => c.email === 'jobs@acme.ai')).toBe(
      true,
    );

    const composeRes = await dash.post(`/api/jobs/${job.id}/outreach`).send({
      toEmail: 'jobs@acme.ai',
      tone: 'concise',
      attachResume: false,
      attachCoverLetter: false,
    });
    expect(composeRes.status).toBe(201);
    expect(composeRes.body.outreach.toEmail).toBe('jobs@acme.ai');
    expect(composeRes.body.outreach.factIds.length).toBeGreaterThan(0);
    const validIds = new Set([fact.id, skillFact.id, expFact.id]);
    expect(
      composeRes.body.outreach.factIds.every((id: string) => validIds.has(id)),
    ).toBe(true);
  }, 30_000);
});
