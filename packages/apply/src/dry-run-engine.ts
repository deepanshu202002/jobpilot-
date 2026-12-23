import fs from 'node:fs';
import path from 'node:path';
import { PolicyViolationError, type Application } from '@jobpilot/shared';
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

const AGGREGATOR_SOURCES = new Set([
  'adzuna',
  'remotive',
  'arbeitnow',
  'himalayas',
  'jobicy',
  'remoteok',
]);

function normCompanyRole(company: string, title: string): string {
  return `${company.trim().toLowerCase()}::${title.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

function normalizeUrlForDedupe(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase() || '/';
    return `${u.hostname.toLowerCase()}${pathname}`;
  } catch {
    return rawUrl
      .trim()
      .toLowerCase()
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '');
  }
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

  /**
   * Resumes an existing awaiting_human / claimed / filling application row
   * after the user answers open questions — never re-claims (Section 3 #1).
   */
  async resumeApplication(
    applicationId: string,
    options?: { headless?: boolean; userId?: string; requestedMode?: RequestedApplyMode },
  ): Promise<Application> {
    return this.enqueueSequential(async () => {
      const existing = this.deps.applicationRepo.getById(applicationId);
      if (!existing) {
        throw new Error(`Application ${applicationId} not found`);
      }
      if (existing.status === 'confirmed' || existing.status === 'submitted') {
        return existing;
      }
      return this.applyToJobSequential(existing.jobId, {
        ...options,
        resumingApplicationId: applicationId,
      });
    });
  }

  private async applyToJobSequential(
    jobId: string,
    options?: {
      headless?: boolean;
      userId?: string;
      requestedMode?: RequestedApplyMode;
      resumingApplicationId?: string;
    },
  ): Promise<Application> {
    const job = this.deps.jobRepo.getById(jobId);
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }

    // Tracker & duplicate/declined guard BEFORE opening any browser or form
    const existingForJob = this.deps.applicationRepo.getByJobId(job.id);
    if (existingForJob && existingForJob.status === 'submitted') {
      return existingForJob;
    }
    const targetKey = normCompanyRole(job.company, job.title);
    const targetUrlKey = normalizeUrlForDedupe(job.url);

    const allApps = this.deps.applicationRepo.list();
    const duplicateSubmitted = allApps.find((appItem) => {
      if (appItem.status !== 'submitted' || appItem.jobId === job.id) return false;
      const other = this.deps.jobRepo.getById(appItem.jobId);
      if (!other) return false;
      return (
        normCompanyRole(other.company, other.title) === targetKey ||
        normalizeUrlForDedupe(other.url) === targetUrlKey
      );
    });

    const latestApprovalForJob = this.deps.approvalRepo.getLatestByJobId(job.id);
    const allJobs = this.deps.jobRepo.list({ pageSize: 5000 }).items;
    const declinedMatch =
      job.status === 'skipped' ||
      job.status === 'rejected_gate' ||
      latestApprovalForJob?.status === 'skipped' ||
      allJobs.some((other) => {
        if (other.id === job.id) return false;
        const isSameRole =
          normCompanyRole(other.company, other.title) === targetKey ||
          normalizeUrlForDedupe(other.url) === targetUrlKey;
        if (!isSameRole) return false;
        if (other.status === 'skipped' || other.status === 'rejected_gate') return true;
        return this.deps.approvalRepo.getLatestByJobId(other.id)?.status === 'skipped';
      });

    const unconfirmedPrior = Boolean(
      existingForJob &&
      (existingForJob.status === 'unconfirmed' ||
        (existingForJob.status === 'failed' && /unconfirmed/i.test(existingForJob.error ?? ''))),
    );

    try {
      this.deps.policyGuard.assertNotDuplicateOrDeclined({
        company: job.company,
        title: job.title,
        alreadySubmitted: Boolean(duplicateSubmitted),
        declined: declinedMatch,
        unconfirmed: unconfirmedPrior,
      });
    } catch (err) {
      if (err instanceof PolicyViolationError) {
        const action = duplicateSubmitted
          ? 'apply.duplicate_blocked'
          : declinedMatch
            ? 'apply.declined_blocked'
            : 'apply.unconfirmed_blocked';
        await this.deps.auditLogger.log({
          actor: 'system',
          action,
          target: job.id,
          payload: {
            existingJobId: duplicateSubmitted?.jobId ?? null,
            company: job.company,
            title: job.title,
          },
        });
        return this.deps.applicationRepo.upsert({
          jobId: job.id,
          tailoredDocumentId: null,
          mode: 'dry_run',
          status: 'failed',
          submittedAt: new Date().toISOString(),
          screenshotPath: null,
          error: err.message,
        });
      }
      throw err;
    }

    // Aggregator discovery-only guard: resolve to original portal URL or block
    let effectiveJob = job;
    if (AGGREGATOR_SOURCES.has(job.source)) {
      const originalLink = (job.alternateLinks ?? []).find(
        (alt) => alt.url && !AGGREGATOR_SOURCES.has(alt.source),
      );
      if (originalLink) {
        effectiveJob = { ...job, url: originalLink.url };
      } else {
        const msg = `Aggregator listing (${job.source}) is discovery-only; original company/portal URL required to apply.`;
        await this.deps.auditLogger.log({
          actor: 'system',
          action: 'apply.aggregator_blocked',
          target: job.id,
          payload: { source: job.source, url: job.url },
        });
        return this.deps.applicationRepo.upsert({
          jobId: job.id,
          tailoredDocumentId: null,
          mode: 'dry_run',
          status: 'blocked',
          submittedAt: new Date().toISOString(),
          screenshotPath: null,
          error: msg,
        });
      }
    }

    const profile = this.deps.profileRepo.getProfile();
    const prefs = profile?.preferences;

    // Policy Guard: URL allowlist / SSRF check
    this.deps.policyGuard.assertAllowedUrl(effectiveJob.url, this.deps.allowedApplyHosts);

    // Policy Guard: Daily application cap
    const todayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
    const todayCount = this.deps.applicationRepo.countSince(todayStart);
    this.deps.policyGuard.assertDailyCap(
      'application',
      todayCount,
      prefs?.dailyApplicationCap ?? 10,
    );

    const applier =
      this.appliers.find((a) => a.matches(effectiveJob.url)) ?? new GenericFallbackApplier();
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
      // First-N ATS approval gate (Section 3 #5): hold in ready until ATS has >= 5 approved/submitted applications
      const approvedForAts = allApps.filter(
        (a) =>
          (a.ats === applier.id || !a.ats) &&
          (a.status === 'submitted' || a.status === 'confirmed'),
      ).length;
      const atsApprovedOk =
        approval?.status === 'approved' ||
        approvedForAts >= 5 ||
        !VERIFIED_AUTO_SUBMIT_APPLIERS.has(applier.id);
      // Never blind-submit unknown generic/Workday forms under auto_submit; fill & hand off assisted
      mode =
        checked === 'submitted' && VERIFIED_AUTO_SUBMIT_APPLIERS.has(applier.id) && atsApprovedOk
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
          job: effectiveJob,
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

      const submittedAt = new Date().toISOString();
      const resumeId = fallbackResume?.id ?? tailoredDocument?.resumeId ?? null;
      const app = options?.resumingApplicationId
        ? (this.deps.applicationRepo.updateState(options.resumingApplicationId, {
            mode,
            status: result.status,
            answers: result.answers ?? null,
            confirmationRef: result.confirmationRef ?? null,
            submittedAt,
            screenshotPath: result.screenshotPath,
            error:
              result.status === 'unconfirmed'
                ? (result.error ??
                  'Submission could not be confirmed; flagged and will not auto-retry.')
                : (result.error ?? null),
          }) ??
          this.deps.applicationRepo.upsert({
            jobId: job.id,
            tailoredDocumentId: tailoredDocument?.id ?? null,
            resumeId,
            ats: applier.id,
            confirmationRef: result.confirmationRef ?? null,
            answers: result.answers ?? null,
            mode,
            status: result.status,
            submittedAt,
            screenshotPath: result.screenshotPath,
            error: result.error ?? null,
          }))
        : this.deps.applicationRepo.upsert({
            jobId: job.id,
            tailoredDocumentId: tailoredDocument?.id ?? null,
            resumeId,
            ats: applier.id,
            confirmationRef: result.confirmationRef ?? null,
            answers: result.answers ?? null,
            mode,
            status: result.status,
            submittedAt,
            screenshotPath: result.screenshotPath,
            error:
              result.status === 'unconfirmed'
                ? (result.error ??
                  'Submission could not be confirmed; flagged and will not auto-retry.')
                : (result.error ?? null),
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
          applicationId: app.id,
          date: submittedAt,
          company: job.company,
          role: job.title,
          resumeId,
          confirmationRef: result.confirmationRef ?? null,
          answers: result.answers ?? null,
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
