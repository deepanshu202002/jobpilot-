import path from 'node:path';
import type { Application } from '@jobpilot/shared';
import type { AuditLogger, EventBus, PolicyGuard } from '@jobpilot/core';
import type { ApprovalManager } from '@jobpilot/channels';
import type {
  ApplicationRepository,
  ApprovalRepository,
  JobRepository,
  ProfileRepository,
} from '@jobpilot/db';
import type { AnswerBankResolver } from './answer-resolver.js';
import {
  CuttshortApplier,
  GenericFallbackApplier,
  GreenhouseApplier,
  LeverApplier,
  LinkedInApplier,
  NaukriApplier,
  WorkdayAssistedApplier,
} from './appliers/ats.js';
import type { AtsApplier } from './appliers/common.js';
import type { BrowserManager } from './browser-manager.js';

export class ApplicationRunner {
  private readonly appliers: AtsApplier[];

  constructor(
    private readonly deps: {
      browserManager: BrowserManager;
      policyGuard: PolicyGuard;
      answerResolver: AnswerBankResolver;
      jobRepo: JobRepository;
      profileRepo: ProfileRepository;
      approvalRepo: ApprovalRepository;
      applicationRepo: ApplicationRepository;
      screenshotsDir: string;
      eventBus: EventBus;
      auditLogger: AuditLogger;
      approvalManager?: ApprovalManager;
      allowedApplyHosts?: readonly string[];
    },
  ) {
    this.appliers = [
      new NaukriApplier(),
      new CuttshortApplier(),
      new LinkedInApplier(),
      new GreenhouseApplier(),
      new LeverApplier(),
      new WorkdayAssistedApplier(),
      new GenericFallbackApplier(),
    ];
  }

  async applyToJob(jobId: string, options?: { headless?: boolean }): Promise<Application> {
    const job = this.deps.jobRepo.getById(jobId);
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }

    const profile = this.deps.profileRepo.getProfile();
    const prefs = profile?.preferences;

    // Policy Guard: URL allowlist / SSRF check
    this.deps.policyGuard.assertAllowedUrl(job.url, this.deps.allowedApplyHosts);

    // Policy Guard: Daily application cap
    const todayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
    const todayCount = this.deps.applicationRepo.countSince(todayStart);
    this.deps.policyGuard.assertDailyCap(
      'application',
      todayCount,
      prefs?.dailyApplicationCap ?? 10,
    );

    // Policy Guard: Dry-run default & explicit approval check
    const approval = this.deps.approvalRepo.getLatestByJobId(job.id);
    const latestScore = this.deps.jobRepo.getLatestScore(job.id);
    const mode = this.deps.policyGuard.assertCanSubmit({
      liveMode: prefs?.liveMode ?? false,
      approved: approval?.status === 'approved',
      autoApplyEnabled: prefs?.autoApplyEnabled ?? false,
      score: latestScore?.score,
      autoApplyMinScore: prefs?.autoApplyMinScore,
    });

    const applier = this.appliers.find((a) => a.matches(job.url)) ?? new GenericFallbackApplier();
    const tailoredDocument = this.deps.jobRepo.getLatestTailoredDocument(job.id);
    const facts = this.deps.profileRepo.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const screenshotPath = path.join(this.deps.screenshotsDir, `${job.id}-${Date.now()}.png`);

    try {
      const result = await this.deps.browserManager.withPersistentPage(
        { headless: options?.headless ?? true },
        (page) =>
          applier.apply({
            page,
            job,
            profile,
            facts,
            tailoredDocument,
            mode,
            screenshotPath,
            answerResolver: this.deps.answerResolver,
            approvalManager: this.deps.approvalManager,
          }),
      );

      const app = this.deps.applicationRepo.upsert({
        jobId: job.id,
        tailoredDocumentId: tailoredDocument?.id ?? null,
        mode,
        status: result.status,
        submittedAt: new Date().toISOString(),
        screenshotPath: result.screenshotPath,
        error: result.error ?? null,
      });

      const nextJobStatus =
        result.status === 'submitted'
          ? 'applied'
          : result.status === 'filled'
            ? 'approved'
            : 'failed';
      this.deps.jobRepo.updateStatus(job.id, nextJobStatus);

      this.deps.eventBus.emit({
        type: 'application.updated',
        ts: new Date().toISOString(),
        applicationId: app.id,
        jobId: job.id,
        status: app.status,
      });
      this.deps.eventBus.emit({
        type: 'job.updated',
        ts: new Date().toISOString(),
        jobId: job.id,
        status: nextJobStatus,
      });
      await this.deps.auditLogger.log({
        actor: 'agent',
        action: `apply.${result.status}`,
        target: job.id,
        payload: {
          applier: applier.id,
          mode,
          fieldsFilled: result.fieldsFilled,
          screenshotPath: result.screenshotPath,
        },
      });

      return app;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const app = this.deps.applicationRepo.upsert({
        jobId: job.id,
        tailoredDocumentId: tailoredDocument?.id ?? null,
        mode,
        status: 'failed',
        submittedAt: new Date().toISOString(),
        screenshotPath: null,
        error: message,
      });
      this.deps.jobRepo.updateStatus(job.id, 'failed');
      await this.deps.auditLogger.log({
        actor: 'agent',
        action: 'apply.failed',
        target: job.id,
        payload: { error: message },
      });
      return app;
    }
  }
}
