import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus, PolicyGuard, SecretsVault } from '@jobpilot/core';
import {
  ApplicationRepository,
  ApprovalRepository,
  ContactsRepository,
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

  it('enforces approval_hash, draft-only vs send mode, bounce auto-suppression, and single follow-up cap', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-mail-'));
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(handle.db);
      const providerRepo = new ProviderRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const appRepo = new ApplicationRepository(handle.db);
      const mailRepo = new MailRepository(handle.db);
      const contactsRepo = new ContactsRepository(handle.db);
      const runRepo = new RunRepository(handle.db);

      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const policyGuard = new PolicyGuard();
      const eventBus = new EventBus();
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      const sentPayloads: Array<{ to: string; rawMime: string }> = [];
      const gmail = new GmailClient(settingsRepo, vault, {
        smtpSendFn: async (p) => {
          sentPayloads.push({ to: p.to, rawMime: p.rawMime });
          return { messageId: `<sent-${Date.now()}@gmail.com>` };
        },
      });
      gmail.saveCredentials('ada@gmail.com', 'abcd efgh ijkl mnop');

      profileRepo.upsertProfile({
        fullName: 'Ada Lovelace',
        email: 'ada@gmail.com',
        phone: '',
        location: 'Remote',
        links: { linkedin: 'https://linkedin.com/in/ada' },
        preferences: {
          targetRoles: ['AI Engineer'],
          roleResumeMap: {},
          locations: ['Remote'],
          remotePreference: 'any',
          seniority: [],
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
          scoreThreshold: 70,
          reviewThreshold: 55,
          borderlineBand: 8,
          dailyApplicationCap: 10,
          dailyOutreachCap: 10,
          mailSendMode: 'draft',
          mailDomainCooldownDays: 7,
          mailTone: 'concise',
          mailFollowUpEnabled: true,
          mailFollowUpWaitDays: 7,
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
        text: 'Built TypeScript LLM evaluation suites reducing latency by 40%.',
        structured: {},
      });

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'j-send-1',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        company: 'Acme AI',
        title: 'AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Send your CV to jobs@acme.ai to apply.',
        dedupeHash: 'mail-send-hash-1',
      });

      const contact = contactsRepo.upsertContact({
        companyName: 'Acme AI',
        jobId: job.id,
        email: 'jobs@acme.ai',
        type: 'application_inbox',
        sourceUrl: job.url,
        sourceSnippet: 'Send your CV to jobs@acme.ai',
        verifiedMx: 'mx_valid',
        roleBased: true,
        domainMatch: true,
        confidence: 'high',
        confidenceScore: 0.95,
        reason: 'Official inbox',
        status: 'active',
      });

      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const factRetriever = new FactRetriever(profileRepo, embeddings);
      const outreachService = new OutreachService({
        mailRepo,
        jobRepo,
        profileRepo,
        contactsRepo,
        factRetriever,
        policyGuard,
        auditLogger,
        gmail,
        eventBus,
        pdfsDir: tmpDir,
        sendDelayFn: async () => {},
      });

      const composed = await outreachService.composeOutreachEmail({
        job,
        contactId: contact.id,
        attachResume: false,
        attachCoverLetter: false,
      });
      expect(composed.status).toBe('drafted');
      expect(composed.approvalHash).toBeTruthy();

      // Draft-only mode blocks send even if approved
      await outreachService.decideOutreach(composed.id, 'approved');
      await expect(outreachService.sendOutreach(composed.id)).rejects.toThrow(/Draft-only mode/i);

      // Enable send mode
      const currentPrefs = profileRepo.getProfile()!.preferences;
      profileRepo.updatePreferences({ ...currentPrefs, mailSendMode: 'send' });

      // Editing an approved draft voids prior approval and warns on ungrounded metrics
      const edited = await outreachService.updateOutreachDraft(composed.id, {
        body: `${composed.body}\nI also scaled Kubernetes to 9999 nodes.`,
      });
      expect(edited.status).toBe('drafted');
      expect(edited.validationStatus).toBe('warning');
      expect(edited.violations.some((v) => v.includes('9999') || v.includes('Kubernetes'))).toBe(
        true,
      );
      await expect(outreachService.sendOutreach(edited.id)).rejects.toThrow(/explicitly approved/i);

      // Re-approve and send cleanly
      await outreachService.decideOutreach(edited.id, 'approved');
      // Outside IST send windows (14:00) is blocked in code
      await expect(outreachService.sendOutreach(edited.id, { currentHour: 14 })).rejects.toThrow(
        /sending window/i,
      );

      // Sending inside 10:00-11:00 IST window succeeds with approved exact text
      const sent = await outreachService.sendOutreach(edited.id, { currentHour: 10 });
      expect(sent.status).toBe('sent');
      expect(sent.gmailMessageId).toBeTruthy();
      expect(sentPayloads).toHaveLength(1);
      expect(mailRepo.listOutreachEvents(edited.id).map((e) => e.type)).toEqual([
        'drafted',
        'approved',
        'approved',
        'sent',
      ]);

      // Backdate sentAt 8 days ago to test single follow-up draft cap
      const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000).toISOString();
      mailRepo.updateOutreach(sent.id, { sentAt: eightDaysAgo });
      const followUps1 = await outreachService.generateFollowUpDrafts();
      expect(followUps1).toHaveLength(1);
      expect(followUps1[0]?.kind).toBe('follow_up');
      expect(followUps1[0]?.status).toBe('drafted');

      const followUps2 = await outreachService.generateFollowUpDrafts();
      expect(followUps2).toHaveLength(0);

      // Bounce detection auto-suppresses recipient
      const tracker = new ReplyTracker({
        gmail,
        mailRepo,
        appRepo,
        jobRepo,
        approvalRepo,
        contactsRepo,
        eventBus,
        auditLogger,
      });
      await tracker.classifyAndStoreMessages([
        {
          messageId: 'bounce-1',
          threadId: sent.gmailThreadId ?? null,
          inReplyTo: sent.gmailMessageId,
          failedRecipient: 'jobs@acme.ai',
          isBounceHeader: true,
          fromAddr: 'mailer-daemon@googlemail.com',
          subject: 'Delivery Status Notification (Failure)',
          textBody: '550 5.1.1 Address not found: jobs@acme.ai',
          htmlBody: '',
          receivedAt: new Date().toISOString(),
        },
      ]);
      expect(contactsRepo.isEmailSuppressed('jobs@acme.ai').suppressed).toBe(true);
      expect(mailRepo.getOutreach(sent.id)?.status).toBe('bounced');
    } finally {
      handle.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
