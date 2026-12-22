import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus, PolicyGuard, SecretsVault } from '@jobpilot/core';
import { ApprovalManager, type Channel, InkboxChannel } from '@jobpilot/channels';
import {
  AnswerBankRepository,
  ApplicationRepository,
  ApprovalRepository,
  JobRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { EmbeddingService } from '@jobpilot/rag';
import { AnswerBankResolver, ApplicationRunner, BrowserManager, NaukriApplier } from './index.js';

describe('@jobpilot/apply', () => {
  it('fills mock Greenhouse form in dry-run, saves missing answer to bank, and captures screenshot', async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const ghHtml = fs.readFileSync(
      path.resolve(__dirname, '../../../fixtures/ats/mock-greenhouse.html'),
      'utf8',
    );
    const leverHtml = fs.readFileSync(
      path.resolve(__dirname, '../../../fixtures/ats/mock-lever.html'),
      'utf8',
    );

    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      if (req.url?.includes('mock-lever')) {
        res.end(leverHtml);
      } else {
        res.end(ghHtml);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-apply-'));
    const handle = createSqliteDatabase({ dbPath: ':memory:' });

    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const applicationRepo = new ApplicationRepository(handle.db);
      const answerRepo = new AnswerBankRepository(handle.db);
      const runRepo = new RunRepository(handle.db);

      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const policyGuard = new PolicyGuard({ allowLocalhostForTests: true });
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      profileRepo.upsertProfile({
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '+1-555-0100',
        location: 'Remote',
        links: { linkedin: 'https://linkedin.com/in/ada' },
      });

      let askedCount = 0;
      const mockChannel: Channel = {
        id: 'mock',
        name: 'Mock',
        isConfigured: () => true,
        start: async () => {},
        stop: async () => {},
        sendApprovalRequest: async () => 'm-1',
        sendNotification: async () => {},
        askQuestion: async () => {
          askedCount += 1;
          return 'Excited by Acme AI systems work.';
        },
      };

      const approvalManager = new ApprovalManager({
        approvalRepo,
        jobRepo,
        eventBus,
        auditLogger,
      });
      approvalManager.registerChannel(mockChannel);

      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const answerResolver = new AnswerBankResolver({
        answerRepo,
        embeddings,
        approvalManager,
      });

      const { job: ghJob } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'gh-mock-1',
        url: `${baseUrl}/mock-greenhouse`,
        company: 'Acme AI',
        title: 'Senior AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build AI systems.',
        dedupeHash: 'apply-e2e-1',
      });
      const approval = await approvalManager.requestApproval({
        job: ghJob,
        score: null,
        resume: null,
      });
      await approvalManager.decideApproval(approval.id, 'approved');

      const runner = new ApplicationRunner({
        browserManager: new BrowserManager(path.join(tmpDir, 'profile')),
        policyGuard,
        answerResolver,
        jobRepo,
        profileRepo,
        approvalRepo,
        applicationRepo,
        screenshotsDir: path.join(tmpDir, 'screenshots'),
        eventBus,
        auditLogger,
        approvalManager,
      });

      const appResult = await runner.applyToJob(ghJob.id, { headless: true });
      expect(appResult.mode).toBe('dry_run');
      expect(appResult.status).toBe('filled');
      expect(jobRepo.getById(ghJob.id)?.status).toBe('approved');
      expect(new NaukriApplier().matches('https://www.naukri.com/job-listings-test-123')).toBe(
        true,
      );
      expect(appResult.screenshotPath).toBeTruthy();
      expect(fs.existsSync(appResult.screenshotPath!)).toBe(true);
      expect(askedCount).toBe(1);

      // Missing-data answer was saved to answer_bank
      const bank = answerRepo.list();
      expect(bank.length).toBe(1);
      expect(bank[0]?.answerText).toBe('Excited by Acme AI systems work.');
    } finally {
      handle.close();
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('clicks Apply Now on career page, skips header search, uploads Dashboard resume without tailored doc, never hangs on InkboxChannel, and blocks cleanly on missing required fields until answered', async () => {
    let submittedPayload: { name: string; notice: string; resumeFile: string } | null = null;
    const server = http.createServer((req, res) => {
      if (req.url === '/apply') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <header><input type="search" placeholder="Search site..." /></header>
            <form id="career-form">
              <label for="fn">Full Name</label>
              <input id="fn" name="full_name" type="text" required />
              <label for="em">Email</label>
              <input id="em" name="email" type="email" required />
              <label for="notice">Notice Period Days</label>
              <input id="notice" name="notice_period" type="text" required />
              <label for="res">Resume PDF</label>
              <input id="res" name="resume" type="file" accept=".pdf,.docx" required />
              <button type="submit">Submit Application</button>
            </form>
            <script>
              document.getElementById('career-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const fn = document.getElementById('fn').value;
                const notice = document.getElementById('notice').value;
                const f = document.getElementById('res').files[0];
                await fetch('/submit-record?name=' + encodeURIComponent(fn) + '&notice=' + encodeURIComponent(notice) + '&file=' + encodeURIComponent(f ? f.name : ''), { method: 'POST' });
                document.body.innerHTML = '<h1>Application Received</h1>';
              });
            </script>
          </body></html>
        `);
        return;
      }
      if (req.url?.startsWith('/submit-record')) {
        const u = new URL(req.url, 'http://127.0.0.1');
        submittedPayload = {
          name: u.searchParams.get('name') ?? '',
          notice: u.searchParams.get('notice') ?? '',
          resumeFile: u.searchParams.get('file') ?? '',
        };
        res.writeHead(200);
        res.end('ok');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`
        <html><body>
          <header><input type="search" placeholder="Search jobs..." /></header>
          <h1>AI Software Engineer - iVoyant</h1>
          <a href="/apply">Apply Now</a>
        </body></html>
      `);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-apply-dash-'));
    const handle = createSqliteDatabase({ dbPath: ':memory:' });

    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const applicationRepo = new ApplicationRepository(handle.db);
      const answerRepo = new AnswerBankRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const policyGuard = new PolicyGuard({ allowLocalhostForTests: true });
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      const resumePdf = path.join(tmpDir, 'dashboard_resume.pdf');
      fs.writeFileSync(resumePdf, '%PDF-1.4\n%test\n');
      profileRepo.createResume({
        roleTag: 'ai-engineer',
        label: 'My Primary Resume',
        filename: 'dashboard_resume.pdf',
        filePath: resumePdf,
        isDefault: true,
        parsed: {
          fullName: 'Deepanshu Moorjani',
          email: 'deep@example.com',
          skills: ['TypeScript', 'Python'],
          experiences: [],
          projects: [],
          education: [],
          certifications: [],
          achievements: [],
          links: [],
        },
      });
      profileRepo.upsertProfile({
        fullName: 'Deepanshu Moorjani',
        email: 'deep@example.com',
        phone: '+91-9999999999',
        location: 'Bengaluru',
        links: {},
        preferences: { liveMode: true, autoApplyEnabled: false } as never,
      });

      const inkbox = new InkboxChannel(settingsRepo, vault);
      inkbox.saveConfig({
        enabled: true,
        apiKey: 'ApiKey_test_quota',
        agentHandle: 'jobpilot-test',
        recipientPhone: '+15551234567',
      });
      expect(inkbox.canAskQuestions()).toBe(false);

      const approvalManager = new ApprovalManager({
        approvalRepo,
        jobRepo,
        eventBus,
        auditLogger,
      });
      approvalManager.registerChannel(inkbox);
      expect(approvalManager.canAskInteractive()).toBe(false);

      const answerResolver = new AnswerBankResolver({
        answerRepo,
        embeddings: new EmbeddingService(providerRepo, settingsRepo, vault),
        approvalManager,
      });

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'company_career_page',
        externalId: 'ivoyant-1',
        url: `http://127.0.0.1:${port}/jobs/ivoyant`,
        company: 'iVoyant',
        title: 'AI Software Engineer',
        location: 'Bengaluru',
        remote: false,
        description: 'AI Engineer',
        dedupeHash: 'ivoyant-hash-1',
        status: 'approved',
      });
      const approval = await approvalManager.requestApproval({ job, score: null, resume: null });
      await approvalManager.decideApproval(approval.id, 'approved');

      const runner = new ApplicationRunner({
        browserManager: new BrowserManager(path.join(tmpDir, 'profile')),
        policyGuard,
        answerResolver,
        jobRepo,
        profileRepo,
        approvalRepo,
        applicationRepo,
        screenshotsDir: path.join(tmpDir, 'screenshots'),
        eventBus,
        auditLogger,
        approvalManager,
      });

      // 1. Without Notice Period in Answer Bank -> blocked cleanly (NO 429 crash, NO 120s hang)
      const blockedRes = await runner.applyToJob(job.id, { headless: true });
      expect(blockedRes.status).toBe('blocked');
      expect(blockedRes.error).toMatch(/Notice Period Days/i);
      expect(blockedRes.error).not.toMatch(/429|unanswered_message_quota/i);
      expect(submittedPayload).toBeNull();

      // 2. Save missing answer in Answer Bank and retry -> submits automatically with Dashboard resume!
      answerRepo.create({
        questionText: 'Notice Period Days',
        answerText: 'Immediate',
        factIds: [],
      });
      const submittedRes = await runner.applyToJob(job.id, { headless: true });
      expect(submittedRes.status).toBe('submitted');
      expect(submittedPayload).toEqual({
        name: 'Deepanshu Moorjani',
        notice: 'Immediate',
        resumeFile: 'dashboard_resume.pdf',
      });
    } finally {
      handle.close();
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);
});
