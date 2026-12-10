import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuditLogger, PolicyGuard, SecretsVault } from '@jobpilot/core';
import {
  ApplicationRepository,
  ApprovalRepository,
  JobRepository,
  MailRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { EmbeddingService, FactRetriever } from '@jobpilot/rag';
import { GmailClient, OutreachService, ReplyTracker, parseJobAlertEmail } from './index.js';

describe('@jobpilot/mail', () => {
  it('parses job alert emails, classifies replies linked to applications, and enforces outreach daily cap', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(handle.db);
      const providerRepo = new ProviderRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const appRepo = new ApplicationRepository(handle.db);
      const mailRepo = new MailRepository(handle.db);
      const runRepo = new RunRepository(handle.db);

      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const policyGuard = new PolicyGuard();
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      const alerts = parseJobAlertEmail({
        messageId: 'm-alert-1',
        threadId: null,
        fromAddr: 'alerts@example.com',
        subject: 'Job Alert: Senior AI Engineer',
        textBody:
          'Check out https://boards.greenhouse.io/acme/jobs/123?utm_source=email for Remote AI roles',
        htmlBody: '',
        receivedAt: new Date().toISOString(),
      });
      expect(alerts).toHaveLength(1);
      expect(alerts[0]?.url).toBe('https://boards.greenhouse.io/acme/jobs/123');

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: '123',
        url: 'https://boards.greenhouse.io/acme/jobs/123',
        company: 'Acme AI',
        title: 'AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build TypeScript LLM agents.',
        dedupeHash: 'mail-test-1',
      });
      const app = appRepo.upsert({
        jobId: job.id,
        mode: 'dry_run',
        status: 'filled',
        submittedAt: new Date().toISOString(),
      });

      const gmail = new GmailClient(settingsRepo, vault);
      const tracker = new ReplyTracker({
        gmail,
        mailRepo,
        appRepo,
        jobRepo,
        approvalRepo,
      });

      const stored = await tracker.classifyAndStoreMessages([
        {
          messageId: 'msg-interview-1',
          threadId: null,
          fromAddr: 'recruiter@acme.ai',
          subject: 'Interview invitation for AI Engineer at Acme AI',
          textBody: 'Please share your availability to schedule a call with the team.',
          htmlBody: '',
          receivedAt: new Date().toISOString(),
        },
      ]);
      expect(stored[0]?.classification).toBe('interview');
      expect(stored[0]?.applicationId).toBe(app.id);

      const summary = tracker.buildDailySummary();
      expect(summary).toContain('1 interview(s)');

      // Outreach draft + cap enforcement
      profileRepo.upsertProfile({
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '',
        location: 'Remote',
        links: {},
        preferences: {
          targetRoles: ['AI Engineer'],
          roleResumeMap: {},
          locations: ['Remote'],
          remotePreference: 'any',
          seniority: [],
          yearsOfExperience: null,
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
          scoreThreshold: 70,
          reviewThreshold: 55,
          borderlineBand: 8,
          dailyApplicationCap: 10,
          dailyOutreachCap: 1,
          scheduleCron: '0 * * * *',
          approvalExpiryHours: 48,
          liveMode: false,
          autoApplyEnabled: false,
          autoApplyMinScore: 85,
          localOnlyMode: false,
          enabledSources: [],
        },
      });
      profileRepo.createFact({
        kind: 'experience',
        text: 'Built TypeScript RAG pipelines.',
        structured: {},
      });

      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const factRetriever = new FactRetriever(profileRepo, embeddings);
      const outreachService = new OutreachService({
        mailRepo,
        jobRepo,
        profileRepo,
        factRetriever,
        policyGuard,
        auditLogger,
        gmail,
      });

      const draft = await outreachService.draftRecruiterOutreach({
        job,
        toEmail: 'hiring@acme.ai',
      });
      expect(draft.outreach.status).toBe('drafted');
      await expect(
        outreachService.draftRecruiterOutreach({ job, toEmail: 'hiring2@acme.ai' }),
      ).rejects.toThrow(/Daily outreach cap/);
    } finally {
      handle.close();
    }
  });
});
