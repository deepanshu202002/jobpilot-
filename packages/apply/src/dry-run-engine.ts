import fs from 'node:fs';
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
import type { WebsiteLoginBroker } from './credential-broker.js';

export type RequestedApplyMode = 'prepare' | 'assisted' | 'approved_submit' | 'auto_submit';

const VERIFIED_AUTO_SUBMIT_APPLIERS = new Set([
  'greenhouse',
  'lever',
  'naukri',
  'linkedin',
  'cuttshort',
]);

function normCompanyRole(company: string, title: string): string {
  return `${company.trim().toLowerCase()}::${title.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

export class ApplicationRunner {
  private readonly appliers: AtsApplier[];
  private static applyQueueTail: Promise<unknown> = Promise.resolve();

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
      credentialBroker?: WebsiteLoginBroker;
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

  private enqueueSequential<T>(fn: () => Promise<T>): Promise<T> {
    const run = ApplicationRunner.applyQueueTail.catch(() => undefined).then(fn);
    ApplicationRunner.applyQueueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async applyToJob(
    jobId: string,
    options?: { headless?: boolean; userId?: string; requestedMode?: RequestedApplyMode },
  ): Promise<Application> {
    return this.enqueueSequential(() => this.applyToJobSequential(jobId, options));
  }

  private async applyToJobSequential(
    jobId: string,
    options?: { headless?: boolean; userId?: string; requestedMode?: RequestedApplyMode },
  ): Promise<Application> {
    const job = this.deps.jobRepo.getById(jobId);
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }

    // Duplicate submission guard: by exact job AND by normalized (company, title)
    const existingForJob = this.deps.applicationRepo.getByJobId(job.id);
    if (existingForJob && existingForJob.status === 'submitted') {
      return existingForJob;
    }
    const targetKey = normCompanyRole(job.company, job.title);
    const duplicateSubmitted = this.deps.applicationRepo
      .list()
      .find((appItem) => {
        if (appItem.status !== 'submitted' || appItem.jobId === job.id) return false;
        const other = this.deps.jobRepo.getById(appItem.jobId);
        return other ? normCompanyRole(other.company, other.title) === targetKey : false;
      });
    if (duplicateSubmitted) {
      const msg = `Duplicate blocked: already submitted to ${job.company} for "${job.title}".`;
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'apply.duplicate_blocked',
        target: job.id,
        payload: { existingJobId: duplicateSubmitted.jobId, company: job.company, title: job.title },
      });
      return this.deps.applicationRepo.upsert({
        jobId: job.id,
        tailoredDocumentId: null,
        mode: 'dry_run',
        status: 'failed',
        submittedAt: new Date().toISOString(),
        screenshotPath: null,
        error: msg,
      });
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

    const applier = this.appliers.find((a) => a.matches(job.url)) ?? new GenericFallbackApplier();
    const approval = this.deps.approvalRepo.getLatestByJobId(job.id);
    const latestScore = this.deps.jobRepo.getLatestScore(job.id);

    let mode: 'dry_run' | 'submitted';
    const requestedMode = options?.requestedMode;
    if (requestedMode === 'prepare' || requestedMode === 'assisted') {
      mode = 'dry_run';
    } else if (requestedMode === 'approved_submit') {
      mode = this.deps.policyGuard.assertCanSubmit({
        liveMode: prefs?.liveMode ?? false,
        approved: approval?.status === 'approved',
        autoApplyEnabled: false,
      });
    } else if (requestedMode === 'auto_submit') {
      const checked = this.deps.policyGuard.assertCanSubmit({
        liveMode: prefs?.liveMode ?? false,
        approved: approval?.status === 'approved',
        autoApplyEnabled: prefs?.autoApplyEnabled ?? false,
        score: latestScore?.score,
        autoApplyMinScore: prefs?.autoApplyMinScore,
      });
      // Never blind-submit unknown generic/Workday forms under auto_submit; fill & hand off assisted
      mode =
        checked === 'submitted' && VERIFIED_AUTO_SUBMIT_APPLIERS.has(applier.id)
          ? 'submitted'
          : 'dry_run';
    } else {
      mode = this.deps.policyGuard.assertCanSubmit({
        liveMode: prefs?.liveMode ?? false,
        approved: approval?.status === 'approved',
        autoApplyEnabled: prefs?.autoApplyEnabled ?? false,
        score: latestScore?.score,
        autoApplyMinScore: prefs?.autoApplyMinScore,
      });
    }

    const tailoredDocument = this.deps.jobRepo.getLatestTailoredDocument(job.id);
    const resumes = this.deps.profileRepo.listResumes();
    const fallbackResume =
      (tailoredDocument?.resumeId
        ? resumes.find((r) => r.id === tailoredDocument.resumeId)
        : null) ??
      resumes.find((r) => r.isDefault) ??
      resumes[0] ??
      null;
    const fallbackResumePath =
      fallbackResume?.filePath && fs.existsSync(fallbackResume.filePath)
        ? fallbackResume.filePath
        : null;
    const facts = this.deps.profileRepo
      .listFacts(undefined, { confirmedOnly: true })
      .map(({ embedding: _e, ...rest }) => rest);
    const screenshotPath = path.join(this.deps.screenshotsDir, `${job.id}-${Date.now()}.png`);
    const ownerUserId = options?.userId ?? 'owner';

    try {
      const runPage = (page: Parameters<typeof applier.apply>[0]['page']) =>
        applier.apply({
          page,
          job,
          profile,
          facts,
          resume: fallbackResume,
          fallbackResumePath,
          tailoredDocument,
          mode,
          screenshotPath,
          answerResolver: this.deps.answerResolver,
          approvalManager: this.deps.approvalManager,
          credentialBroker: this.deps.credentialBroker,
          userId: ownerUserId,
        });

      // THE ONE BROWSER RULE: always execute apply inside the dedicated persistent Chrome profile
      // Default headless: true so applying runs in the background without stealing window focus
      const result = await this.deps.browserManager.withPersistentPage(
        { headless: options?.headless ?? true },
        runPage,
      );

      if (requestedMode === 'assisted' && mode === 'dry_run' && result.status === 'filled') {
        await this.deps.approvalManager
          ?.notify(
            `Assisted fill ready for ${job.title} at ${job.company}. Review in JobPilot's dedicated Chrome window and submit.`,
          )
          .catch(() => undefined);
      }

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
          requestedMode: requestedMode ?? null,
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
