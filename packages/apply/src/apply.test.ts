import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus, PolicyGuard, SecretsVault } from '@jobpilot/core';
import { ApprovalManager, type Channel } from '@jobpilot/channels';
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
});
