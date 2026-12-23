import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import type { ProfileFact } from '@jobpilot/shared';
import {
  AnswerBankResolver,
  ApplicationRunner,
  BrowserManager,
  classifyScreeningQuestion,
} from './index.js';

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('P7 (F11 & F12): Screening Classifier, Grounded Drafting, Mode Matrix, Sequential Lock & Duplicate Guard', () => {
  it('classifies screening questions accurately, never auto-guesses sensitive/legal, asks once, and validates grounded free-text answers', async () => {
    expect(classifyScreeningQuestion('First Name')).toBe('factual');
    expect(classifyScreeningQuestion('How many years of experience do you have?')).toBe('factual');
    expect(classifyScreeningQuestion('What is your desired salary / expected CTC?')).toBe(
      'sensitive_legal',
    );
    expect(classifyScreeningQuestion('Do you require visa sponsorship now or in the future?')).toBe(
      'sensitive_legal',
    );
    expect(classifyScreeningQuestion('What is your notice period in days?')).toBe(
      'sensitive_legal',
    );
    expect(classifyScreeningQuestion('Emergency contact name and relationship')).toBe('user_only');
    expect(classifyScreeningQuestion('Why do you want to work at Acme AI?')).toBe(
      'free_text_motivation',
    );

    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const answerRepo = new AnswerBankRepository(handle.db);
      const runRepo = new RunRepository(handle.db);

      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      profileRepo.upsertProfile({
        fullName: 'Deepanshu Moorjani',
        email: 'deep@example.com',
        phone: '+91-9999999999',
        location: 'Bengaluru',
        links: { github: 'https://github.com/deep' },
        preferences: { yearsOfExperience: 1, workAuthorization: 'Indian Citizen' } as never,
      });

      const fact1: ProfileFact = profileRepo.createFact({
        kind: 'project',
        text: 'Built a TypeScript RAG pipeline and multi-agent job assistant using Playwright and SQLite.',
        structured: { tech: ['TypeScript', 'Playwright', 'SQLite'] },
        provenanceSource: 'user_confirmed',
      });

      const askedPrompts: string[] = [];
      const mockChannel: Channel = {
        id: 'mock',
        name: 'Mock',
        isConfigured: () => true,
        start: async () => undefined,
        stop: async () => undefined,
        askQuestion: async (prompt: string) => {
          askedPrompts.push(prompt);
          return '8 LPA';
        },
        sendApprovalRequest: async () => null,
        sendNotification: async () => undefined,
      };
      const approvalMgr = new ApprovalManager({
        approvalRepo,
        jobRepo,
        eventBus,
        auditLogger,
      });
      approvalMgr.registerChannel(mockChannel);

      let freeTextDraftCall = 0;
      const resolver = new AnswerBankResolver({
        answerRepo,
        embeddings: new EmbeddingService(providerRepo, settingsRepo, vault),
        approvalManager: approvalMgr,
        freeTextDrafter: async () => {
          freeTextDraftCall += 1;
          if (freeTextDraftCall === 1) {
            return {
              text: 'I achieved 99% speedup using Acme platform and Kubernetes orchestration.',
              factIds: [fact1.id],
            };
          }
          return {
            text: 'My experience building a TypeScript RAG pipeline with Playwright and SQLite prepares me well for this role at Acme AI.',
            factIds: [fact1.id],
          };
        },
      });

      const profile = profileRepo.getProfile()!;
      const job = { company: 'Acme AI', title: 'AI Engineer' };

      const sal1 = await resolver.resolveQuestionWithMeta({
        question: 'What is your expected salary?',
        job,
        profile,
        facts: [fact1],
        askIfMissing: true,
      });
      expect(sal1.classification).toBe('sensitive_legal');
      expect(sal1.answer).toBe('8 LPA');
      expect(askedPrompts).toHaveLength(1);
      expect(freeTextDraftCall).toBe(0);

      const sal2 = await resolver.resolveQuestionWithMeta({
        question: 'What is your expected salary?',
        job,
        profile,
        facts: [fact1],
        askIfMissing: true,
      });
      expect(sal2.answer).toBe('8 LPA');
      expect(askedPrompts).toHaveLength(1);

      const notice = await resolver.resolveQuestionWithMeta({
        question: 'What is your notice period?',
        job,
        profile,
        facts: [fact1],
        askIfMissing: false,
      });
      expect(notice.classification).toBe('sensitive_legal');
      expect(notice.answer).toBeNull();
      expect(notice.source).toBe('needs_user_input');

      const rejectedUngrounded = await resolver.resolveQuestionWithMeta({
        question: 'Why do you want to work at Acme AI?',
        job,
        profile,
        facts: [fact1],
        askIfMissing: false,
      });
      expect(rejectedUngrounded.classification).toBe('free_text_motivation');
      expect(rejectedUngrounded.answer).toBeNull();
      expect(rejectedUngrounded.validationViolations?.length).toBeGreaterThan(0);

      const acceptedGrounded = await resolver.resolveQuestionWithMeta({
        question: 'Why do you want to work at Acme AI?',
        job,
        profile,
        facts: [fact1],
        askIfMissing: false,
      });
      expect(acceptedGrounded.answer).toContain('TypeScript');
      expect(acceptedGrounded.source).toBe('ai_grounded');
      expect(acceptedGrounded.citedFactIds).toEqual([fact1.id]);
    } finally {
      handle.close();
    }
  });

  it('enforces prepare/assisted/approved_submit/auto_submit modes, runs sequentially under lock, and blocks duplicate submissions', async () => {
    let submitCount = 0;
    const server = http.createServer((req, res) => {
      if (req.url?.includes('/submit')) {
        submitCount += 1;
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body><h1>Application Received</h1></body></html>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`
        <html><body>
          <h1>Acme Careers - mock-greenhouse</h1>
          <form action="/submit" method="POST">
            <label for="fn">First Name</label>
            <input id="fn" name="first_name" type="text" />
            <label for="em">Email</label>
            <input id="em" name="email" type="email" />
            <button id="submit_app" type="submit">Submit Application</button>
          </form>
        </body></html>
      `);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const tmpDir = makeTmp('jp-apply-p7-');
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
        links: {},
        preferences: {
          liveMode: true,
          autoApplyEnabled: true,
          autoApplyMinScore: 80,
          dailyApplicationCap: 20,
        } as never,
      });

      const { job: jobA } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'p7-a',
        url: `http://127.0.0.1:${port}/mock-greenhouse/resume-1`,
        title: 'AI Engineer',
        company: 'Acme Inc',
        location: 'Remote',
        remote: true,
        description: 'AI Engineer with TypeScript',
        dedupeHash: crypto.createHash('sha256').update('p7-a').digest('hex'),
        status: 'approved',
      });
      jobRepo.addScore({
        jobId: jobA.id,
        resumeId: null,
        score: 88,
        reasons: ['Great fit'],
        hardMismatches: [],
        model: 'test',
      });

      const { job: jobDupSameRole } = jobRepo.upsertByDedupeHash({
        source: 'lever',
        externalId: 'p7-a-dup',
        url: `http://127.0.0.1:${port}/mock-greenhouse/a-dup`,
        title: 'AI Engineer',
        company: 'Acme Inc',
        location: 'Bengaluru',
        remote: false,
        description: 'AI Engineer duplicate listing',
        dedupeHash: crypto.createHash('sha256').update('p7-a-dup').digest('hex'),
        status: 'approved',
      });
      expect(jobDupSameRole.id).not.toBe(jobA.id);

      const { job: genericJob } = jobRepo.upsertByDedupeHash({
        source: 'company_career_page',
        externalId: 'p7-generic',
        url: `http://127.0.0.1:${port}/unknown-portal/1`,
        title: 'Backend Engineer',
        company: 'Beta Co',
        location: 'Remote',
        remote: true,
        description: 'Backend role',
        dedupeHash: crypto.createHash('sha256').update('p7-generic').digest('hex'),
        status: 'approved',
      });
      jobRepo.addScore({
        jobId: genericJob.id,
        resumeId: null,
        score: 92,
        reasons: ['High score'],
        hardMismatches: [],
        model: 'test',
      });

      const runner = new ApplicationRunner({
        browserManager: new BrowserManager(path.join(tmpDir, 'browser-profile')),
        policyGuard,
        answerResolver: new AnswerBankResolver({
          answerRepo,
          embeddings: new EmbeddingService(providerRepo, settingsRepo, vault),
        }),
        jobRepo,
        profileRepo,
        approvalRepo,
        applicationRepo,
        screenshotsDir: path.join(tmpDir, 'shots'),
        eventBus,
        auditLogger,
      });

      // 1. prepare mode NEVER clicks submit even when liveMode & approval exist
      const prep = await runner.applyToJob(jobA.id, { headless: true, requestedMode: 'prepare' });
      expect(prep.mode).toBe('dry_run');
      expect(prep.status).toBe('filled');
      expect(submitCount).toBe(0);

      // 2. assisted / unknown generic portal stops cleanly without blind auto-submit
      const genRes = await runner.applyToJob(genericJob.id, {
        headless: true,
        requestedMode: 'auto_submit',
      });
      expect(genRes.status).toBe('filled');
      expect(submitCount).toBe(0);

      // 3. auto_submit on verified greenhouse ATS with score >= 80 & liveMode=true submits once
      // First-N ATS approval gate (Section 3 #5): fresh ATS (<5 approved) holds in dry_run ('filled')
      const heldFirstN = await runner.applyToJob(jobA.id, {
        headless: true,
        requestedMode: 'auto_submit',
      });
      expect(heldFirstN.status).toBe('filled');
      expect(submitCount).toBe(0);

      // Once approved (or >=5 approved on ATS), auto_submit submits cleanly
      const pendingApproval = approvalRepo.create({
        jobId: jobA.id,
        kind: 'apply',
        targetId: jobA.id,
        channel: 'dashboard',
        actionPayload: { jobId: jobA.id },
        renderedSummary: 'Approve jobA',
      });
      approvalRepo.decide(pendingApproval.id, 'approved');
      const autoRes = await runner.applyToJob(jobA.id, {
        headless: true,
        requestedMode: 'auto_submit',
      });
      expect(autoRes.status).toBe('submitted');
      expect(submitCount).toBe(1);

      // 4. Duplicate guard: second call on jobA OR same (company, title) returns without re-submitting
      const spyGot = vi.fn();
      const dupSameJob = await runner.applyToJob(jobA.id, {
        headless: true,
        requestedMode: 'approved_submit',
      });
      expect(dupSameJob.status).toBe('submitted');
      expect(submitCount).toBe(1);

      const dupSameCompanyRole = await runner.applyToJob(jobDupSameRole.id, {
        headless: true,
        requestedMode: 'approved_submit',
      });
      expect(dupSameCompanyRole.status).toBe('failed');
      expect(dupSameCompanyRole.error).toMatch(/already submitted/i);
      expect(submitCount).toBe(1);
      expect(spyGot).not.toHaveBeenCalled();

      // 5. Declined role guard: skipped role (same job or matching company+role) is blocked before opening form
      const { job: declinedJob } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'gh-declined-1',
        url: `http://127.0.0.1:${port}/mock-greenhouse/999`,
        title: 'ML Engineer',
        company: 'DeclinedCorp',
        location: 'Remote',
        remote: true,
        description: 'ML role',
        status: 'skipped',
        dedupeHash: crypto.createHash('sha256').update('gh-declined-1').digest('hex'),
      });
      const declinedRes = await runner.applyToJob(declinedJob.id, {
        headless: true,
        requestedMode: 'approved_submit',
      });
      expect(declinedRes.status).toBe('failed');
      expect(declinedRes.error).toMatch(/declined/i);
      expect(submitCount).toBe(1);

      // 6. Unconfirmed submission guard: never auto-retries an unconfirmed application
      const { job: unconfirmedJob } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'gh-unconfirmed-1',
        url: `http://127.0.0.1:${port}/mock-greenhouse/unconfirmed-1`,
        title: 'AI Systems Engineer',
        company: 'UncertainCorp',
        location: 'Remote',
        remote: true,
        description: 'AI role',
        status: 'approved',
        dedupeHash: crypto.createHash('sha256').update('gh-unconfirmed-1').digest('hex'),
      });
      applicationRepo.upsert({
        jobId: unconfirmedJob.id,
        resumeId: 'res_test_1',
        confirmationRef: null,
        answers: { 'Notice period': '7 days' },
        mode: 'submitted',
        status: 'unconfirmed',
        submittedAt: new Date().toISOString(),
        error: 'Submission unconfirmed on portal',
      });
      const retryUnconfirmed = await runner.applyToJob(unconfirmedJob.id, {
        headless: true,
        requestedMode: 'approved_submit',
      });
      expect(retryUnconfirmed.status).toBe('failed');
      expect(retryUnconfirmed.error).toMatch(/unconfirmed/i);
      expect(submitCount).toBe(1);

      // 7. Aggregator discovery-only guard: blocks applying directly to aggregator without original portal URL
      const { job: aggJob } = jobRepo.upsertByDedupeHash({
        source: 'adzuna',
        externalId: 'adzuna-agg-1',
        url: 'https://www.adzuna.in/details/12345',
        title: 'AI Engineer',
        company: 'AggCorp',
        location: 'Bengaluru',
        remote: false,
        description: 'AI Engineer role',
        status: 'approved',
        dedupeHash: crypto.createHash('sha256').update('adzuna-agg-1').digest('hex'),
      });
      const aggRes = await runner.applyToJob(aggJob.id, {
        headless: true,
        requestedMode: 'approved_submit',
      });
      expect(aggRes.status).toBe('blocked');
      expect(aggRes.error).toMatch(/discovery-only/i);
      expect(submitCount).toBe(1);

      // 8. resumeApplication reuses existing awaiting_human row without re-claiming (Section 3 #1)
      const { job: resumeJob } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'gh-resume-app-1',
        url: `http://127.0.0.1:${port}/mock-greenhouse/resume-unique-1`,
        title: 'Backend Engineer',
        company: 'ResumeCo',
        location: 'Remote',
        remote: true,
        description: 'Backend role',
        status: 'approved',
        dedupeHash: crypto.createHash('sha256').update('gh-resume-app-1').digest('hex'),
      });
      const resumeApproval = approvalRepo.create({
        jobId: resumeJob.id,
        kind: 'apply',
        targetId: resumeJob.id,
        channel: 'dashboard',
        actionPayload: { jobId: resumeJob.id },
        renderedSummary: 'Approve resumeJob',
      });
      approvalRepo.decide(resumeApproval.id, 'approved');
      const claimedApp = applicationRepo.claimApplication({
        jobId: resumeJob.id,
        ats: 'greenhouse',
        submitKey: 'resume_app_key_1',
      })!;
      applicationRepo.updateState(claimedApp.id, { status: 'awaiting_human' });
      const resumed = await runner.resumeApplication(claimedApp.id, {
        headless: true,
        requestedMode: 'approved_submit',
      });
      expect(resumed.id).toBe(claimedApp.id);
      expect(resumed.status).toBe('submitted');
    } finally {
      handle.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 45_000);

  it('resolves entire form in one batch (radio groups + normalized AnswerBank + batch AI drafter without per-field embeddings) and stops immediately on stalled modal validation', async () => {
    let reviewClicks = 0;
    let submitted = false;
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/submit')) {
        submitted = true;
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('ok');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`
        <html><body>
          <header><input type="search" placeholder="Search" /></header>
          <div class="jobs-easy-apply-modal" role="dialog">
            <label for="ctc_cur">What is your Current CTC? For example, write 1 for 1 Lakhs Per Annum.*</label>
            <input id="ctc_cur" name="current_ctc" type="text" required />
            <label for="ctc_exp">What is your Expected CTC? For example, write 1 for 1 Lakhs Per Annum.*</label>
            <input id="ctc_exp" name="expected_ctc" type="text" required />
            <label for="lang">Describe your experience with Python AI agents.*</label>
            <input id="lang" name="py_agents" type="text" required />
            <fieldset>
              <legend>Can you work onsite at Bangalore, JP Nagar 2nd Phase?*</legend>
              <input id="onsite_yes" type="radio" name="onsite" value="Yes" />
              <label for="onsite_yes">Yes</label>
              <input id="onsite_no" type="radio" name="onsite" value="No" />
              <label for="onsite_no">No</label>
            </fieldset>
            <button id="review_btn" type="button">Review</button>
          </div>
          <script>
            document.getElementById('review_btn').addEventListener('click', async () => {
              const cur = document.getElementById('ctc_cur').value.trim();
              const exp = document.getElementById('ctc_exp').value.trim();
              const lang = document.getElementById('lang').value.trim();
              const onsite = document.getElementById('onsite_yes').checked;
              if (!cur || !exp || !lang || !onsite) {
                const err = document.createElement('div');
                err.className = 'artdeco-inline-feedback--error';
                err.textContent = 'Please enter a valid answer';
                document.querySelector('.jobs-easy-apply-modal').appendChild(err);
                return;
              }
              await fetch('/submit?cur=' + encodeURIComponent(cur) + '&exp=' + encodeURIComponent(exp) + '&lang=' + encodeURIComponent(lang));
              document.getElementById('review_btn').textContent = 'Submit application';
              document.getElementById('review_btn').addEventListener('click', () => {
                document.body.innerHTML = '<h1>Submitted</h1>';
              });
            });
          </script>
        </body></html>
      `);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const tmpDir = makeTmp('jp-apply-fast-');
    const handle = createSqliteDatabase({ dbPath: ':memory:' });

    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const answerRepo = new AnswerBankRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');

      profileRepo.upsertProfile({
        fullName: 'Deepanshu Moorjani',
        email: 'deep@example.com',
        phone: '+1-555-123-4567',
        location: 'Gurugram',
        links: {},
        preferences: {
          liveMode: true,
          remotePreference: 'any',
          locations: ['Bengaluru', 'Remote'],
          yearsOfExperience: 1,
        } as never,
      });

      const fact1 = profileRepo.createFact({
        kind: 'skill',
        text: '1 year building Python AI agents',
        structured: {},
        provenanceSource: 'user_confirmed',
      });

      let batchDrafterCalls = 0;
      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const embedSpy = vi.spyOn(embeddings, 'embed');

      const resolver = new AnswerBankResolver({
        answerRepo,
        embeddings,
        batchQuestionDrafter: async ({ questions }) => {
          batchDrafterCalls += 1;
          const out: Record<string, { answer: string; factIds?: string[] }> = {};
          for (const q of questions) {
            if (/python/i.test(q.question)) {
              out[q.id] = {
                answer: 'Built Python AI agents with 1 year experience.',
                factIds: [fact1.id],
              };
            }
          }
          return out;
        },
      });

      // Mock LinkedIn-style modal check via fillFormFieldsDetailed + LinkedInApplier stall protection
      const { fillFormFieldsDetailed } = await import('./appliers/common.js');
      const browserManager = new BrowserManager(path.join(tmpDir, 'browser-profile'));
      const { job } = jobRepo.upsertByDedupeHash({
        source: 'company_career_page',
        externalId: 'fast-1',
        url: `http://127.0.0.1:${port}/fast-modal`,
        title: 'AI Software Engineer',
        company: 'iVoyant',
        location: 'Bengaluru',
        remote: false,
        description: 'Python AI role',
        dedupeHash: crypto.createHash('sha256').update('fast-1').digest('hex'),
        status: 'approved',
      });

      // 1. Without CTC in AnswerBank: radio onsite ("Yes" via Bengaluru/Bangalore alias!) and Python ("1" via batch AI) fill,
      // while missing Current/Expected CTC are reported immediately without calling embeddings.embed per field.
      const missingRes = await browserManager.withPersistentPage(
        { headless: true },
        async (page) => {
          await page.goto(job.url, { waitUntil: 'domcontentloaded' });
          const modal = page.locator('.jobs-easy-apply-modal');
          return fillFormFieldsDetailed(
            {
              page,
              job,
              profile: profileRepo.getProfile(),
              facts: [fact1],
              tailoredDocument: null,
              mode: 'submitted',
              screenshotPath: path.join(tmpDir, 's1.png'),
              answerResolver: resolver,
            },
            modal,
          );
        },
      );
      expect(missingRes.filledCount).toBe(2); // Python years + Onsite radio
      expect(missingRes.missingQuestions).toHaveLength(2); // Current CTC + Expected CTC
      expect(batchDrafterCalls).toBe(1);
      expect(embedSpy).not.toHaveBeenCalled();

      // 2. Save short Current CTC & Expected CTC in AnswerBank (testing numeric hint extraction "6 LPA" -> "6")
      answerRepo.create({ questionText: 'Current CTC', answerText: '0 LPA', factIds: [] });
      answerRepo.create({ questionText: 'Expected CTC', answerText: '6 LPA', factIds: [] });

      const readyRes = await browserManager.withPersistentPage({ headless: true }, async (page) => {
        await page.goto(job.url, { waitUntil: 'domcontentloaded' });
        const modal = page.locator('.jobs-easy-apply-modal');
        const filled = await fillFormFieldsDetailed(
          {
            page,
            job,
            profile: profileRepo.getProfile(),
            facts: [fact1],
            tailoredDocument: null,
            mode: 'submitted',
            screenshotPath: path.join(tmpDir, 's2.png'),
            answerResolver: resolver,
          },
          modal,
        );
        await page.locator('#review_btn').click();
        await page.waitForTimeout(300);
        reviewClicks += 1;
        return filled;
      });
      expect(readyRes.missingQuestions).toEqual([]);
      expect(readyRes.filledCount).toBe(4);
      expect(submitted).toBe(true);
      expect(reviewClicks).toBe(1);
      // Only the unresolved AI question / uncached bank entries embed; matched CTC + radio skip embeddings
      expect(embedSpy.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      handle.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 45_000);
});
