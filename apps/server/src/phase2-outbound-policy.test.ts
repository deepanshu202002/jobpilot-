import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APPLY_SCORE_THRESHOLD,
  DEFAULT_DAILY_PROACTIVE_CAP,
  DEFAULT_REVIEW_SCORE_THRESHOLD,
  resolveMatchingThresholds,
} from '@jobpilot/shared';
import { loadConfig } from '@jobpilot/core';
import { computeRubricSubScores } from '@jobpilot/matching';
import { createApp } from './app.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 2: Outbound Policy, Strict Apply Threshold & Proactive Daily Caps', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-phase2-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    app = createApp(ctx).app;
  });

  afterEach(async () => {
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('keeps default thresholds strict so score=68 falls in review band (not apply queue)', () => {
    const resolved = resolveMatchingThresholds(undefined);
    expect(resolved.applyThreshold).toBe(DEFAULT_APPLY_SCORE_THRESHOLD);
    expect(resolved.applyThreshold).toBe(75);
    expect(resolved.reviewThreshold).toBe(DEFAULT_REVIEW_SCORE_THRESHOLD);
    expect(resolved.dailyProactiveCap).toBe(DEFAULT_DAILY_PROACTIVE_CAP);

    const inverted = resolveMatchingThresholds({ scoreThreshold: 60, reviewThreshold: 70 });
    expect(inverted.applyThreshold).toBe(60);
    expect(inverted.reviewThreshold).toBe(60);

    const now = new Date().toISOString();
    const job = {
      id: 'job_68',
      source: 'linkedin',
      externalId: 'li-68',
      url: 'https://www.linkedin.com/jobs/view/68',
      company: 'Acme',
      title: 'Backend Engineer',
      location: 'Bengaluru',
      remote: false,
      description:
        'Design, build, and scale reliable Python backend APIs and distributed services using FastAPI, PostgreSQL, and Redis in cloud production environments.',
      salaryText: null,
      postedAt: now,
      sourcePostedText: 'today',
      fetchedAt: now,
      dedupeHash: 'h68',
      status: 'new' as const,
      searchQuery: null,
    };
    const sub = computeRubricSubScores({
      job,
      requirements: {
        minYears: 1,
        maxYears: 3,
        seniority: 'junior',
        employmentType: 'full_time',
        roleFamily: 'backend',
        mustHaveSkills: ['Python'],
        niceToHaveSkills: [],
        bonusSkills: [],
        responsibilities: [],
        education: null,
        location: 'Bengaluru',
        remote: 'onsite',
        workAuthorization: null,
        freshersAllowed: true,
        evidence: {},
        confidence: 0.7,
        extractionSource: 'deterministic',
      },
      candidate: {
        fullTimeMonths: 18,
        internshipMonths: 0,
        projectCount: 1,
        monthsByRoleFamily: { backend: 18 },
        fullTimeYears: 1.5,
        internshipYears: 0,
        effectiveYears: 1.5,
        skills: ['Python'],
      },
      preferences: null,
      requirementTable: [
        {
          requirement: 'Python',
          category: 'must_skill',
          matchedFactIds: ['f1'],
          status: 'matched',
          confidence: 0.9,
          evidence: 'Built Python service',
        },
        {
          requirement: 'Backend',
          category: 'role',
          matchedFactIds: ['f1'],
          status: 'matched',
          confidence: 0.9,
          evidence: 'Backend Developer',
        },
        {
          requirement: 'Exp',
          category: 'experience',
          matchedFactIds: ['f1'],
          status: 'matched',
          confidence: 0.9,
          evidence: '1.5y',
        },
        {
          requirement: 'API Architecture',
          category: 'domain',
          matchedFactIds: ['f1'],
          status: 'matched',
          confidence: 0.9,
          evidence: 'REST APIs',
        },
      ],
      resumeCoverageScore: 10,
      resumeReason: 'Default resume',
      unknownWarningsCount: 3, // Triggers cap at 68
    });
    expect(sub.finalScore).toBe(68);
    expect(sub.decision).toBe('review');
  });

  it('never enqueues per-job approval_needed notifications to iMessage and disables Inkbox per-job approval pushes', async () => {
    const now = new Date().toISOString();
    const job = ctx.repos.jobs.upsertByDedupeHash({
      source: 'linkedin',
      externalId: 'li-88',
      url: 'https://www.linkedin.com/jobs/view/88',
      company: 'Swiggy',
      title: 'Applied Scientist II',
      location: 'Bengaluru',
      remote: false,
      description: 'ML & LLM work',
      postedAt: now,
      dedupeHash: 'hash_li_88',
      status: 'scored',
    }).job;

    ctx.inkboxChannel.saveConfig({
      enabled: true,
      apiKey: 'ApiKey_dummy',
      agentHandle: 'jobpilot-test',
      recipientPhone: '+15551234567',
    });

    const approval = await ctx.approvalManager.requestApproval({
      job,
      score: null,
      resume: null,
      notifyChannel: false,
    });
    expect(approval.status).toBe('pending');
    expect(ctx.repos.jobs.getById(job.id)?.status).toBe('pending_approval');

    // Direct call to InkboxChannel.sendApprovalRequest must also stay suppressed on iMessage
    const inkboxRef = await ctx.inkboxChannel.sendApprovalRequest({
      approvalId: approval.id,
      job,
      score: null,
      resume: null,
      tailoredDocumentId: null,
      resumePdfPath: null,
      coverLetterPdfPath: null,
      previewBaseUrl: null,
    });
    expect(inkboxRef).toBeNull();

    // No approval_needed iMessage push enqueued
    const due = ctx.repos.agent.listDueNotifications(20);
    expect(due.some((n) => n.eventType === 'approval_needed')).toBe(false);
  });

  it('emits at most one run_completed notification without raw UUIDs and enforces dailyProactiveCap in /api/agent/notifications', async () => {
    const runId = 'run-12345678-9abc-def0-1234-56789abcdef0';
    ctx.eventBus.emit({
      type: 'run.finished',
      ts: new Date().toISOString(),
      runId,
      status: 'completed',
      stats: { discovered: 42, aboveThreshold: 5 },
    });
    // Duplicate completion signal must dedupe cleanly
    ctx.eventBus.emit({
      type: 'run.finished',
      ts: new Date().toISOString(),
      runId,
      status: 'completed',
      stats: { discovered: 42, aboveThreshold: 5 },
    });

    const due = ctx.repos.agent.listDueNotifications(20);
    expect(due).toHaveLength(1);
    expect(due[0]!.eventType).toBe('task_completed');
    expect(due[0]!.verbatimText).not.toContain(runId);
    expect(due[0]!.verbatimText).toContain('Found 42 jobs');

    // Configure dailyProactiveCap = 1 in profile preferences
    ctx.repos.profile.upsertProfile({
      fullName: 'Test User',
      email: 'test@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
      preferences: {
        ...resolveMatchingThresholds(undefined),
        targetRoles: ['AI Engineer'],
        roleResumeMap: {},
        locations: ['Bengaluru'],
        remotePreference: 'any',
        seniority: ['entry', 'mid'],
        yearsOfExperience: 2,
        maxYearsGap: 1,
        countInternshipsAsExperience: false,
        countProjectsAsExperience: false,
        roleSynonyms: {},
        excludedTitleKeywords: [],
        employmentTypes: ['full_time'],
        maxJobAgeDays: 30,
        scraperSlowMode: false,
        scraperActiveHoursStart: null,
        scraperActiveHoursEnd: null,
        minSalary: null,
        salaryCurrency: 'USD',
        dealBreakers: [],
        blockedCompanies: [],
        workAuthorization: '',
        scoreThreshold: 75,
        reviewThreshold: 55,
        borderlineBand: 8,
        dailyProactiveCap: 1,
        dailyApplicationCap: 10,
        dailyOutreachCap: 5,
        scheduleCron: 'interval:45m',
        approvalExpiryHours: 48,
        liveMode: false,
        autoApplyEnabled: false,
        autoApplyMinScore: 85,
        localOnlyMode: false,
        enabledSources: ['remotive'],
      },
    });

    const { plaintextToken: readToken } = ctx.repos.agent.createToken({
      label: 'poller',
      scopes: ['read'],
    });

    // First poll sees the 1 pending digest
    const res1 = await request(app)
      .get('/api/agent/notifications')
      .set('Authorization', `Bearer ${readToken}`);
    expect(res1.status).toBe(200);
    expect(res1.body.notifications).toHaveLength(1);
    expect(res1.body.capReached).toBe(false);

    // Mark it delivered, then enqueue another run digest -> backend enforces daily cap=1
    ctx.repos.agent.markNotificationsDelivered([due[0]!.id]);
    ctx.repos.agent.enqueueNotification({
      eventType: 'task_completed',
      dedupeKey: 'run_completed:second-run',
      verbatimText: 'Second run finished (10 discovered, 2 matched).',
      metadata: {},
    });

    const res2 = await request(app)
      .get('/api/agent/notifications')
      .set('Authorization', `Bearer ${readToken}`);
    expect(res2.status).toBe(200);
    expect(res2.body.capReached).toBe(true);
    expect(res2.body.deliveredLast24h).toBe(1);
    expect(res2.body.notifications).toHaveLength(0);
  });
});
