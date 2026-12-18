import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  containsRawUuid,
  parsedResumeSchema,
  verifyOutgoingReply,
  collectGroundingFromBackendPayloads,
} from '@jobpilot/shared';
import { loadConfig } from '@jobpilot/core';
import { provisionHumanDecisionCredential } from './agent-auth.js';
import { createApp } from './app.js';
import { createServerContext, type ServerContext } from './context.js';
import { buildAndPersistRunDigest } from './digest-service.js';

describe('Phase 4: Digest Replies, Detail Cards, Low-Risk Undo & YES Code Security', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let agentToken: string;
  let humanToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-phase4-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    app = createApp(ctx).app;
    for (const p of ctx.repos.providers.list()) {
      ctx.repos.providers.upsert({ ...p, enabled: false });
    }
    agentToken = ctx.repos.agent.createToken({
      label: 'mypi-test',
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
    ctx.repos.profile.createResume({
      label: 'AI Resume',
      roleTag: 'ai_ml',
      filename: 'ai-resume.pdf',
      filePath: path.join(tmpHome, 'ai-resume.pdf'),
      isDefault: true,
      parsed: parsedResumeSchema.parse({
        skills: ['Python', 'FastAPI', 'PyTorch'],
        experiences: [],
        projects: [],
        education: [],
      }),
    });
    ctx.repos.profile.createFact({
      kind: 'experience',
      text: 'Built Python FastAPI RAG agent pipeline at Acme Labs.',
      structured: {
        company: 'Acme Labs',
        title: 'AI Engineer',
        startDate: '2024',
        endDate: 'Present',
      },
      provenanceSource: 'user_confirmed',
      provenanceChannel: 'dashboard',
    });
    ctx.repos.profile.createFact({
      kind: 'skill',
      text: 'Python, FastAPI, PyTorch',
      structured: {},
      provenanceSource: 'user_confirmed',
      provenanceChannel: 'dashboard',
    });
  });

  afterEach(async () => {
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  function seedRankedJobs() {
    const nowIso = new Date().toISOString();
    const specs = [
      {
        idx: 1,
        title: 'AI Engineer',
        company: 'Swiggy',
        remote: false,
        location: 'Bengaluru',
        score: 86,
      },
      {
        idx: 2,
        title: 'ML Platform Engineer',
        company: 'Lakshya',
        remote: true,
        location: 'Remote',
        score: 82,
      },
      {
        idx: 3,
        title: 'Full-stack Engineer',
        company: 'Stripe',
        remote: true,
        location: 'Remote',
        score: 79,
      },
      {
        idx: 4,
        title: 'Backend Engineer',
        company: 'Acme',
        remote: false,
        location: 'Pune',
        score: 76,
      },
      {
        idx: 5,
        title: 'Data Analyst',
        company: 'Flipkart',
        remote: false,
        location: 'Bengaluru',
        score: 68,
        band: 'review' as const,
      },
      {
        idx: 6,
        title: 'DevOps Engineer',
        company: 'Postman',
        remote: true,
        location: 'Remote',
        score: 65,
        band: 'review' as const,
      },
    ];
    for (const s of specs) {
      const { job } = ctx.repos.jobs.upsertByDedupeHash({
        source: 'linkedin',
        externalId: `p4_${s.idx}`,
        url: `https://www.linkedin.com/jobs/view/900${s.idx}`,
        company: s.company,
        title: s.title,
        location: s.location,
        remote: s.remote,
        description: 'Build production AI APIs with Python, FastAPI, Docker, and cloud tools.',
        postedAt: nowIso,
        sourcePostedText: 'today',
        fetchedAt: nowIso,
        dedupeHash: `p4_hash_${s.idx}`,
        status: s.band === 'review' ? 'below_threshold' : 'scored',
      });
      ctx.repos.jobs.addScore({
        jobId: job.id,
        resumeId: null,
        score: s.score,
        reasons: ['Strong Python and FastAPI match', 'Relevant backend project delivery'],
        hardMismatches: [],
        model: 'test',
        requirements: {
          minYears: 1,
          maxYears: 3,
          seniority: 'mid',
          employmentType: 'full_time',
          roleFamily: s.idx <= 2 ? 'ai_ml' : 'software',
          mustHaveSkills: ['Python', 'Kubernetes'],
          niceToHaveSkills: [],
          bonusSkills: [],
          responsibilities: [],
          education: null,
          location: s.location,
          remote: s.remote ? 'remote' : 'onsite',
          workAuthorization: null,
          freshersAllowed: true,
          evidence: {},
          confidence: 0.9,
          extractionSource: 'deterministic',
        },
        requirementTable: [
          {
            requirement: 'Python',
            category: 'must_skill',
            matchedFactIds: ['f1'],
            status: 'matched',
            confidence: 0.9,
            evidence: 'Python',
          },
          {
            requirement: 'Kubernetes',
            category: 'must_skill',
            matchedFactIds: [],
            status: 'missing',
            confidence: 0.9,
            evidence: '',
          },
        ],
        subScores: {
          roleFit: 26,
          skillsCoverage: 24,
          experienceFit: 22,
          domainFit: 12,
          rawTotal: s.score,
          finalScore: s.score,
          capsApplied: [],
          decision: s.band === 'review' ? 'review' : 'apply',
          borderlineSecondPass: false,
          disagreementFlag: false,
          resumeReason: 'AI Resume',
          confidence: 0.9,
          matchTier: 'direct',
        },
      });
    }
    return buildAndPersistRunDigest({ repos: ctx.repos, kind: 'daily' }).digest;
  }

  it('serves Details cards (max 3), filters (onlyRemote, show more, why), clarification on missing/expired, and undoable skip/filter writes', async () => {
    const digest = seedRankedJobs();

    // 1. Details for "1 and 2"
    const d12 = await request(app)
      .get('/api/agent/digest/items?itemNumbers=1,2&view=cards')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(d12.status).toBe(200);
    expect(d12.body.cardsText).toHaveLength(2);
    expect(d12.body.cardsText[0]).toContain('AI Engineer - Swiggy');
    expect(d12.body.cardsText[0]).toContain('Matches:');
    expect(d12.body.cardsText[0]).toContain('Missing: Kubernetes');
    expect(d12.body.cardsText[0]).toContain('Resume: AI Resume');
    expect(d12.body.cardsText[0]).toContain('https://www.linkedin.com/jobs/view/9001');
    expect(containsRawUuid(d12.body.cardsText[0])).toBe(false);

    // Max 3 Details cards cap unless allowMore=true
    const dCap = await request(app)
      .get('/api/agent/digest/items?itemNumbers=1,2,3,4,5&view=cards')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(dCap.body.cardsText).toHaveLength(3);
    expect(dCap.body.truncatedTo3Cards).toBe(true);

    // 2. "only remote" & "show more" (offset=5) & "why is 2 a match?"
    const remoteRes = await request(app)
      .get('/api/agent/digest/items?onlyRemote=true&view=list')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(remoteRes.body.items.every((i: { remote: boolean }) => i.remote)).toBe(true);

    const moreRes = await request(app)
      .get('/api/agent/digest/items?offset=5&limit=5&view=list')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(moreRes.body.items).toHaveLength(1);
    expect(moreRes.body.items[0].itemNumber).toBe(6);

    const whyRes = await request(app)
      .get('/api/agent/digest/items?itemNumbers=2&view=why')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(whyRes.body.whyText).toContain('Matched: Python');
    expect(whyRes.body.whyText).toContain('Missing: Kubernetes');

    // Out-of-range ref asks one short clarifying question
    const missingRes = await request(app)
      .get('/api/agent/digest/items?itemNumbers=99&view=cards')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(missingRes.body.status).toBe('item_not_found');
    expect(missingRes.body.clarification).toMatch(/numbers 1-6/i);

    // 3. Skip #4 + undo skip #4
    const skipRes = await request(app)
      .post('/api/agent/jobs/4/skip')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ digestId: digest.id });
    expect(skipRes.status).toBe(200);
    expect(skipRes.body.replyText).toContain('undo skip 4');
    expect(ctx.repos.jobs.getById(digest.items[3]!.jobId)?.status).toBe('skipped');

    const undoSkip = await request(app)
      .post('/api/agent/jobs/4/skip')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ digestId: digest.id, undo: true });
    expect(undoSkip.status).toBe(200);
    expect(ctx.repos.jobs.getById(digest.items[3]!.jobId)?.status).toBe('scored');

    // 4. Filter change + undo filter
    const fRes = await request(app)
      .post('/api/agent/preferences/filter')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ remotePreference: 'remote_only' });
    expect(fRes.status).toBe(200);
    expect(ctx.repos.profile.getProfile()?.preferences.remotePreference).toBe('remote_only');

    await request(app)
      .post('/api/agent/preferences/filter')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ undo: true });
    expect(ctx.repos.profile.getProfile()?.preferences.remotePreference).toBe('any');
  });

  it('issues 4-digit YES confirmation for "apply to 1", rejects agent token on /human-confirm, and executes once with human credential', async () => {
    seedRankedJobs();

    // User says "apply to 1" -> prepare_application with itemNumber=1
    const prepRes = await request(app)
      .post('/api/agent/applications/prepare')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ itemNumber: 1, idempotencyKey: 'prep_item_1' });
    expect(prepRes.status).toBe(200);
    expect(prepRes.body.status).toBe('pending_confirmation');
    // Plaintext confirmation code NEVER exposed to LLM tool result
    expect(prepRes.body.code).toBeUndefined();

    const notif = ctx.repos.agent
      .listDueNotifications(20)
      .find((n) => n.eventType === 'approval_needed' && n.metadata.confirmCode === true);
    expect(notif).toBeTruthy();
    expect(notif!.verbatimText).toMatch(/Reply YES \d{4} within 15 minutes/i);
    expect(containsRawUuid(notif!.verbatimText)).toBe(false);
    const code = notif!.verbatimText.match(/Reply YES (\d{4})/i)![1]!;

    // Stub actual Playwright navigation inside offline sandbox while exercising full real /human-confirm code path
    const applySpy = vi.spyOn(ctx.applicationRunner, 'applyToJob').mockResolvedValue({
      id: 'app_mock_1',
      jobId: 'job_1',
      tailoredDocumentId: null,
      mode: 'dry_run',
      status: 'filled',
      submittedAt: null,
      screenshotPath: null,
      error: null,
    });

    // Security check: agent's OWN token (with read,write,gated) CANNOT confirm /human-confirm!
    const agentTry = await request(app)
      .post('/api/agent/human-confirm')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ confirmationCode: code, channel: 'imessage' });
    expect(agentTry.status).toBe(403);
    expect(applySpy).not.toHaveBeenCalled();

    // Deterministic human-decision credential CAN confirm YES <code> cleanly
    const humanRes = await request(app)
      .post('/api/agent/human-confirm')
      .set('Authorization', `Bearer ${humanToken}`)
      .send({ confirmationCode: code, channel: 'imessage' });
    expect(humanRes.status).toBe(200);
    expect(humanRes.body.ok).toBe(true);
    expect(humanRes.body.kind).toBe('application');
    expect(humanRes.body.replyText).toContain('Swiggy');
    expect(applySpy).toHaveBeenCalledTimes(1);

    // Replay of the exact same YES <code> MUST fail with 403
    const replay = await request(app)
      .post('/api/agent/human-confirm')
      .set('Authorization', `Bearer ${humanToken}`)
      .send({ confirmationCode: code, channel: 'imessage' });
    expect(replay.status).toBe(403);
    expect(applySpy).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('catches hallucinated URLs, invented scores/counts, and leaked UUIDs in verifyOutgoingReply', () => {
    const grounding = collectGroundingFromBackendPayloads([
      {
        title: 'AI Engineer',
        score: 86,
        url: 'https://www.linkedin.com/jobs/view/9001',
      },
    ]);
    const valid = verifyOutgoingReply(
      '1. AI Engineer - Swiggy, score 86, link: https://www.linkedin.com/jobs/view/9001',
      grounding,
    );
    expect(valid.ok).toBe(true);

    const hallucinated = verifyOutgoingReply(
      '1. Fake CTO Role - FakeCo, score 99, link: https://evil.example/phish, id 12345678-1234-1234-1234-123456789abc',
      grounding,
    );
    expect(hallucinated.ok).toBe(false);
    expect(hallucinated.violations).toContain('raw_uuid_leaked');
    expect(hallucinated.unverifiedUrls).toContain('https://evil.example/phish');
    expect(hallucinated.unverifiedNumbers).toContain('99');
    expect(hallucinated.violations).toContain('unverified_title:fake cto role');
  });
});
