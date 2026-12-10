import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ApprovalRepository,
  JobRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SettingsRepository,
  createSqliteDatabase,
  exportAllData,
  wipeAllData,
} from './index.js';

describe('@jobpilot/db', () => {
  it('runs migrations, enforces dedupe_hash uniqueness, and supports repositories', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-db-'));
    const dbPath = path.join(tmpDir, 'test.db');
    const handle = createSqliteDatabase({ dbPath, backupsDir: path.join(tmpDir, 'backups') });

    try {
      expect(handle.checkIntegrity()).toBe(true);

      const settingsRepo = new SettingsRepository(handle.db);
      settingsRepo.set('setupCompleted', { completed: true });
      expect(settingsRepo.get<{ completed: boolean }>('setupCompleted')).toEqual({
        completed: true,
      });

      const providerRepo = new ProviderRepository(handle.db);
      providerRepo.upsert({
        id: 'ollama',
        name: 'Ollama (Local)',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.1:8b',
        embeddingModel: 'nomic-embed-text',
        priority: 1,
        enabled: true,
        localOnly: true,
        rpmLimit: 120,
        dailyLimit: 5000,
      });
      providerRepo.incrementUsage('ollama', '2026-12-05', { requests: 2, tokens: 350 });
      expect(providerRepo.getUsageForDay('ollama', '2026-12-05')?.requests).toBe(2);

      const profileRepo = new ProfileRepository(handle.db);
      const prof = profileRepo.upsertProfile({
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '+1-555-0100',
        location: 'Remote',
        links: { github: 'https://github.com/ada' },
      });
      expect(prof.fullName).toBe('Ada Lovelace');

      const resume = profileRepo.createResume({
        roleTag: 'AI Engineer',
        label: 'AI Resume',
        filename: 'ada-ai.pdf',
        filePath: '/tmp/ada-ai.pdf',
        isDefault: true,
      });

      const fact = profileRepo.createFact({
        kind: 'experience',
        text: 'Built distributed ML inference pipelines at Analytical Engines Inc.',
        structured: { company: 'Analytical Engines Inc.' },
        sourceResumeId: resume.id,
      });

      const jobRepo = new JobRepository(handle.db);
      const first = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'gh-1',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        company: 'Acme AI',
        title: 'Senior AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build production LLM systems',
        dedupeHash: 'hash-acme-1',
      });
      expect(first.inserted).toBe(true);

      const dup = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'gh-1',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        company: 'Acme AI',
        title: 'Senior AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build production LLM systems',
        dedupeHash: 'hash-acme-1',
      });
      expect(dup.inserted).toBe(false);
      expect(dup.job.id).toBe(first.job.id);

      const oldPostedRecentFetch = jobRepo.upsertByDedupeHash({
        source: 'lever',
        externalId: 'lv-1',
        url: 'https://jobs.lever.co/acme/2',
        company: 'Beta AI',
        title: 'ML Engineer',
        location: 'Bengaluru',
        remote: false,
        description: 'ML pipeline role',
        postedAt: '2026-11-20T10:00:00.000Z',
        fetchedAt: '2026-12-10T08:00:00.000Z',
        dedupeHash: 'hash-beta-date-1',
      });
      expect(oldPostedRecentFetch.inserted).toBe(true);
      expect(
        jobRepo
          .list({
            fetchedFrom: '2026-12-10',
            fetchedTo: '2026-12-10',
          })
          .items.map((j) => j.id),
      ).toContain(oldPostedRecentFetch.job.id);
      expect(
        jobRepo
          .list({
            postedFrom: '2026-12-01',
            postedTo: '2026-12-10',
          })
          .items.map((j) => j.id),
      ).not.toContain(oldPostedRecentFetch.job.id);
      expect(
        jobRepo
          .list({
            postedFrom: '2026-11-20',
            postedTo: '2026-11-20',
          })
          .items.map((j) => j.id),
      ).toContain(oldPostedRecentFetch.job.id);
      expect(
        jobRepo
          .list({
            fetchedFrom: '2026-12-08',
            fetchedTo: '2026-12-10',
          })
          .items.map((j) => j.id),
      ).toContain(oldPostedRecentFetch.job.id);

      jobRepo.addScore({
        jobId: oldPostedRecentFetch.job.id,
        resumeId: resume.id,
        score: 0,
        reasons: ['Location mismatch: requires Paris, France'],
        hardMismatches: ['Location mismatch: requires Paris, France'],
        model: 'hard-gate:location_mismatch',
        gate: {
          passed: false,
          gateName: 'location_mismatch',
          reason: 'Location mismatch: requires Paris, France',
          evidence: 'Paris, France',
          unknownWarnings: [],
        },
      });
      jobRepo.updateStatus(oldPostedRecentFetch.job.id, 'rejected_gate');
      expect(jobRepo.list({ gate: 'location_rejected' }).items.map((j) => j.id)).toEqual([
        oldPostedRecentFetch.job.id,
      ]);
      expect(jobRepo.list({ status: 'rejected_all' }).items.map((j) => j.id)).toContain(
        oldPostedRecentFetch.job.id,
      );
      expect(jobRepo.list({ status: 'non_rejected' }).items.map((j) => j.id)).not.toContain(
        oldPostedRecentFetch.job.id,
      );
      expect(jobRepo.list({ location: 'India' }).items.map((j) => j.id)).toContain(
        oldPostedRecentFetch.job.id,
      );

      const doc = jobRepo.createTailoredDocument({
        jobId: first.job.id,
        resumeId: resume.id,
        content: {
          headline: 'Senior AI Engineer',
          summary: [{ text: 'ML Systems Engineer', factIds: [fact.id] }],
          skills: [{ text: 'TypeScript', factIds: [fact.id] }],
          experience: [
            {
              company: 'Analytical Engines Inc.',
              title: 'Engineer',
              dates: '2022-2025',
              factId: fact.id,
              bullets: [{ text: 'Built ML pipelines', factIds: [fact.id] }],
            },
          ],
          projects: [],
          education: [],
          coverLetterParagraphs: [{ text: 'Excited to apply.', factIds: [fact.id] }],
        },
        factIds: [fact.id],
        validationStatus: 'passed',
      });
      expect(doc.isStale).toBe(false);

      // Editing a cited fact marks tailored documents stale
      profileRepo.updateFact(fact.id, {
        text: 'Built distributed LLM inference pipelines at Analytical Engines Inc.',
      });
      expect(jobRepo.getLatestTailoredDocument(first.job.id)?.isStale).toBe(true);

      const approvalRepo = new ApprovalRepository(handle.db);
      const approval = approvalRepo.create({ jobId: first.job.id, channel: 'telegram' });
      expect(approval.status).toBe('pending');
      expect(approvalRepo.decide(approval.id, 'approved')?.status).toBe('approved');

      const runRepo = new RunRepository(handle.db);
      const run = runRepo.createRun('manual');
      runRepo.insertAuditLog({
        ts: new Date().toISOString(),
        runId: run.id,
        actor: 'system',
        action: 'run.start',
        target: run.id,
        payload: {},
      });
      expect(runRepo.listAuditLogs({ runId: run.id })).toHaveLength(1);

      const backupPath = await handle.backup(path.join(tmpDir, 'backups'), 'test');
      expect(fs.existsSync(backupPath)).toBe(true);

      const exported = exportAllData(handle.db);
      expect((exported.jobs as unknown[]).length).toBe(2);

      wipeAllData(handle.db);
      expect(jobRepo.list().total).toBe(0);
    } finally {
      handle.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
