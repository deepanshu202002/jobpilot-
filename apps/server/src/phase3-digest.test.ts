import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { containsRawUuid, renderDigestMessages, resolveMatchingThresholds } from '@jobpilot/shared';
import { loadConfig } from '@jobpilot/core';
import { createServerContext, type ServerContext } from './context.js';
import { buildAndPersistRunDigest } from './digest-service.js';

describe('Phase 3: Deterministic Backend Run Digest & Expiring Reference Map', () => {
  let tmpHome: string;
  let ctx: ServerContext;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-phase3-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
  });

  afterEach(async () => {
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('builds a compact <=700-char plain-text digest with zero UUIDs from 1,000+ jobs and excludes incomplete rows', () => {
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z');
    const todayIso = '2026-12-18T08:00:00.000Z';
    const twoDaysAgoIso = '2026-12-16T08:00:00.000Z';

    const insertRaw = (opts: {
      idx: number;
      title: string;
      company: string;
      location: string;
      remote: boolean;
      source: string;
      postedAt: string | null;
      status: 'new' | 'scored' | 'rejected_gate' | 'below_threshold' | 'incomplete';
      score?: number;
      decision?: 'apply' | 'review' | 'reject';
      roleFamily?: string;
      seniority?: 'entry' | 'junior' | 'mid' | 'senior';
      gateName?: string;
    }) => {
      const { job } = ctx.repos.jobs.upsertByDedupeHash({
        source: opts.source,
        externalId: `ext_${opts.idx}`,
        url: `https://example.com/${opts.source}/jobs/${opts.idx}`,
        company: opts.company,
        title: opts.title,
        location: opts.location,
        remote: opts.remote,
        description: 'Build production TypeScript and Python services on cloud infrastructure.',
        postedAt: opts.postedAt,
        sourcePostedText:
          opts.postedAt === todayIso ? 'today' : opts.postedAt ? '2 days ago' : null,
        fetchedAt: new Date(nowMs - 60_000).toISOString(),
        dedupeHash: `hash_${opts.idx}`,
        status: opts.status,
      });

      if (opts.score !== undefined) {
        ctx.repos.jobs.addScore({
          jobId: job.id,
          resumeId: null,
          score: opts.score,
          reasons: [],
          hardMismatches: opts.gateName ? [opts.gateName] : [],
          model: 'test-rubric',
          requirements: {
            minYears: 1,
            maxYears: 3,
            seniority: opts.seniority ?? 'mid',
            employmentType: 'full_time',
            roleFamily: opts.roleFamily ?? 'ai_ml',
            mustHaveSkills: ['Python'],
            niceToHaveSkills: [],
            bonusSkills: [],
            responsibilities: [],
            education: null,
            location: opts.location,
            remote: opts.remote ? 'remote' : 'onsite',
            workAuthorization: null,
            freshersAllowed: true,
            evidence: {},
            confidence: 0.9,
            extractionSource: 'deterministic',
          },
          gate: opts.gateName
            ? {
                passed: false,
                gateName: opts.gateName,
                reason: opts.gateName,
                evidence: null,
                unknownWarnings: [],
              }
            : {
                passed: true,
                gateName: null,
                reason: null,
                evidence: null,
                unknownWarnings: [],
              },
          subScores: {
            roleFit: 25,
            skillsCoverage: 25,
            experienceFit: 20,
            domainFit: 12,
            rawTotal: opts.score,
            finalScore: opts.score,
            capsApplied: [],
            decision: opts.decision ?? 'apply',
            borderlineSecondPass: false,
            disagreementFlag: false,
            resumeReason: 'Default resume',
            confidence: 0.9,
            matchTier: 'direct',
          },
        });
      }
      return job;
    };

    const top1 = insertRaw({
      idx: 1,
      title: '(Verified job)AWS Cloud Engineer',
      company: 'Lakshya Software',
      location: 'Remote',
      remote: true,
      source: 'linkedin',
      postedAt: todayIso,
      status: 'scored',
      score: 82,
      decision: 'apply',
      roleFamily: 'devops_cloud',
      seniority: 'mid',
    });
    insertRaw({
      idx: 2,
      title: 'Applied Scientist IIApplied Scientist II',
      company: 'Swiggy',
      location: 'Bengaluru',
      remote: false,
      source: 'naukri',
      postedAt: twoDaysAgoIso,
      status: 'scored',
      score: 79,
      decision: 'apply',
      roleFamily: 'ai_ml',
      seniority: 'mid',
    });
    for (let i = 3; i <= 5; i++) {
      insertRaw({
        idx: i,
        title: `AI Engineer ${i}`,
        company: `TechCo ${i}`,
        location: 'Bengaluru',
        remote: false,
        source: 'greenhouse',
        postedAt: todayIso,
        status: 'below_threshold',
        score: 68,
        decision: 'review',
        roleFamily: 'ai_ml',
        seniority: 'junior',
      });
    }
    for (let i = 6; i <= 15; i++) {
      insertRaw({
        idx: i,
        title: `Incomplete Role ${i}`,
        company: 'GhostCo',
        location: 'Remote',
        remote: true,
        source: 'linkedin',
        postedAt: null,
        status: 'incomplete',
      });
    }
    for (let i = 16; i <= 1020; i++) {
      const gateName =
        i % 3 === 0 ? 'seniority_too_high' : i % 5 === 0 ? 'location_mismatch' : undefined;
      insertRaw({
        idx: i,
        title: `Software Engineer ${i}`,
        company: `Company ${i}`,
        location: i % 2 === 0 ? 'Bengaluru' : 'Austin',
        remote: false,
        source: i % 2 === 0 ? 'naukri' : 'remotive',
        postedAt: twoDaysAgoIso,
        status: gateName ? 'rejected_gate' : 'new',
        score: gateName ? 40 : undefined,
        decision: gateName ? 'reject' : undefined,
        gateName,
      });
    }

    const { id: runId } = ctx.repos.runs.createRun('manual');
    const { digest, messages } = buildAndPersistRunDigest({
      repos: ctx.repos,
      runId,
      kind: 'run',
      stats: {
        discovered: 1020,
        sources: {
          linkedin: { stopReason: 'exhausted' },
          naukri: { stopReason: 'session_expired' },
        },
      },
      timeZone: 'Asia/Kolkata',
      nowMs,
    });

    expect(digest.summary.aboveThreshold).toBe(2);
    expect(digest.summary.reviewBandCount).toBe(3);
    expect(digest.summary.passedGate).toBe(5);
    expect(digest.summary.applyThreshold).toBe(resolveMatchingThresholds(undefined).applyThreshold);
    expect(digest.summary.topRejectionReasons.map((r) => r.label)).toContain('too senior');
    expect(digest.summary.warnings).toContain('naukri needs login');

    expect(digest.items.some((it) => it.title.includes('Incomplete Role'))).toBe(false);
    expect(digest.items[0]!.title).toBe('AWS Cloud Engineer');
    expect(digest.items[1]!.title).toBe('Applied Scientist II');

    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages.length).toBeLessThanOrEqual(2);
    for (const m of messages) {
      expect(m.length).toBeLessThanOrEqual(700);
      expect(containsRawUuid(m)).toBe(false);
      expect(m).not.toContain('**');
    }

    const ref1 = ctx.repos.digests.resolveItemNumber(1, { digestId: digest.id, nowMs });
    expect(ref1.status).toBe('ok');
    if (ref1.status === 'ok') {
      expect(ref1.item.jobId).toBe(top1.id);
    }
    const expiredRef = ctx.repos.digests.resolveItemNumber(1, {
      digestId: digest.id,
      nowMs: Date.parse(digest.expiresAt) + 1000,
    });
    expect(expiredRef.status).toBe('expired');
  });

  it('splits large digests into <=2 messages under 700 chars each and wires run.finished into one outbox item', () => {
    const messages = renderDigestMessages(
      {
        found: 1015,
        sourcesCount: 9,
        newTotal: 212,
        newToday: 84,
        newEarlier: 128,
        passedGate: 41,
        aboveThreshold: 5,
        reviewBandCount: 18,
        applyThreshold: 75,
        reviewThreshold: 55,
        roleBreakdown: [
          { label: 'AI Engineer', count: 5 },
          { label: 'Full-stack', count: 2 },
        ],
        seniorityBreakdown: [{ label: 'Mid', count: 4 }],
        workModeBreakdown: [{ label: 'Remote', count: 3 }],
        sourceBreakdown: [{ label: 'LinkedIn', count: 4 }],
        freshnessToday: 3,
        freshnessLast3Days: 5,
        rejectedCount: 120,
        topRejectionReasons: [
          { label: 'too senior', count: 74 },
          { label: 'wrong location', count: 28 },
        ],
        warnings: ['Naukri needs login'],
      },
      Array.from({ length: 5 }, (_, i) => ({
        itemNumber: i + 1,
        jobId: `job-${i + 1}`,
        title: `Senior Applied Machine Learning & Generative AI Platform Engineer ${i + 1}`,
        company: `Enterprise AI Systems India Pvt Ltd ${i + 1}`,
        location: 'Bengaluru',
        remote: i % 2 === 0,
        source: 'linkedin',
        url: `https://example.com/${i + 1}`,
        score: 85 - i,
        band: 'apply' as const,
        postedFriendly: i === 0 ? 'posted today' : `${i + 1} days ago`,
        roleFamily: 'ai_ml',
        seniority: 'mid',
      })),
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]!.length).toBeLessThanOrEqual(700);
    expect(messages[1]!.length).toBeLessThanOrEqual(700);

    const { id: runId } = ctx.repos.runs.createRun('manual');
    ctx.eventBus.emit({
      type: 'run.finished',
      ts: new Date().toISOString(),
      runId,
      status: 'completed',
      stats: { discovered: 0 },
    });
    const due = ctx.repos.agent.listDueNotifications(10);
    expect(due).toHaveLength(1);
    expect(due[0]!.eventType).toBe('task_completed');
    expect(Array.isArray(due[0]!.metadata.digestParts)).toBe(true);
    expect(containsRawUuid(due[0]!.verbatimText)).toBe(false);
  });
});
