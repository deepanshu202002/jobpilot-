import type { Job, RunTrigger } from '@jobpilot/shared';
import type { AuditLogger, EventBus, RunLock } from '@jobpilot/core';
import type {
  JobRepository,
  ProfileRepository,
  RunRepository,
  SettingsRepository,
} from '@jobpilot/db';
import type { JobScorer } from '@jobpilot/matching';
import type { SourceRegistry, SourcesConfig } from '@jobpilot/sources';

export const DEFAULT_SOURCES_CONFIG: SourcesConfig = {
  greenhouseBoards: [],
  leverSites: [],
  ashbyBoards: [],
  adzunaQueries: [],
};

export interface PipelineStageHooks {
  onJobScored?: (job: Job, score: number, resumeId: string | null, runId: string) => Promise<void>;
  onPostScoring?: (runId: string) => Promise<void>;
  onTrack?: (runId: string) => Promise<void>;
}

export interface PipelineRunStats extends Record<string, unknown> {
  discovered: number;
  inserted: number;
  scored: number;
  aboveThreshold: number;
  belowThreshold: number;
  sourceErrors: number;
}

export class PipelineOrchestrator {
  constructor(
    private readonly deps: {
      runLock: RunLock;
      eventBus: EventBus;
      auditLogger: AuditLogger;
      runRepo: RunRepository;
      jobRepo: JobRepository;
      profileRepo: ProfileRepository;
      settingsRepo: SettingsRepository;
      sourceRegistry: SourceRegistry;
      scorer: JobScorer;
      hooks?: PipelineStageHooks;
    },
  ) {}

  async runOnce(
    trigger: RunTrigger = 'manual',
  ): Promise<{ runId: string; stats: PipelineRunStats }> {
    const run = this.deps.runRepo.createRun(trigger);
    this.deps.runLock.acquire(run.id);

    const log = (level: 'info' | 'warn' | 'error', stage: string, message: string) => {
      this.deps.eventBus.emit({
        type: 'run.log',
        ts: new Date().toISOString(),
        runId: run.id,
        level,
        stage,
        message,
      });
    };

    const stats: PipelineRunStats = {
      discovered: 0,
      inserted: 0,
      scored: 0,
      aboveThreshold: 0,
      belowThreshold: 0,
      sourceErrors: 0,
    };

    try {
      this.deps.eventBus.emit({
        type: 'run.started',
        ts: new Date().toISOString(),
        runId: run.id,
        trigger,
      });
      await this.deps.auditLogger.log({
        runId: run.id,
        actor: 'system',
        action: 'run.started',
        target: run.id,
        payload: { trigger },
      });

      const profile = this.deps.profileRepo.getProfile();
      const prefs = profile?.preferences;
      const enabledSources = prefs?.enabledSources ?? ['remotive', 'greenhouse', 'lever', 'ashby'];
      const sourcesConfig =
        this.deps.settingsRepo.get<SourcesConfig>('sources_config') ?? DEFAULT_SOURCES_CONFIG;

      // Stage 1: Scout
      log('info', 'scout', `Querying ${enabledSources.length} enabled source(s)...`);
      const fetched = await this.deps.sourceRegistry.fetchEnabled(enabledSources, {
        lookbackHours: 48,
        keywords: prefs?.targetRoles ?? [],
        config: sourcesConfig,
      });

      stats.discovered = fetched.jobs.length;
      stats.sourceErrors = fetched.errors.length;

      for (const err of fetched.errors) {
        log('warn', 'scout', `Source ${err.sourceId} failed: ${err.message}`);
      }

      for (const item of fetched.jobs) {
        const res = this.deps.jobRepo.upsertByDedupeHash(item);
        if (res.inserted) {
          stats.inserted += 1;
          this.deps.eventBus.emit({
            type: 'job.updated',
            ts: new Date().toISOString(),
            jobId: res.job.id,
            status: res.job.status,
          });
        }
      }
      log('info', 'scout', `Discovered ${stats.discovered} postings (${stats.inserted} new).`);

      // Stage 2: Matcher
      const newJobs = this.deps.jobRepo.listRecentByStatus('new', 30);
      const resumes = this.deps.profileRepo.listResumes();
      const facts = this.deps.profileRepo.listFacts().map(({ embedding: _e, ...rest }) => rest);

      log('info', 'matcher', `Scoring ${newJobs.length} new job(s)...`);
      for (const job of newJobs) {
        const { jobScore, nextStatus } = await this.deps.scorer.scoreJob({
          job,
          profile,
          resumes,
          facts,
        });
        stats.scored += 1;
        if (nextStatus === 'scored') {
          stats.aboveThreshold += 1;
        } else {
          stats.belowThreshold += 1;
        }
        this.deps.eventBus.emit({
          type: 'job.updated',
          ts: new Date().toISOString(),
          jobId: job.id,
          status: nextStatus,
        });

        if (nextStatus === 'scored' && this.deps.hooks?.onJobScored) {
          await this.deps.hooks.onJobScored(job, jobScore.score, jobScore.resumeId, run.id);
        }
      }
      log(
        'info',
        'matcher',
        `Scored ${stats.scored} jobs (${stats.aboveThreshold} above threshold, ${stats.belowThreshold} below).`,
      );

      if (this.deps.hooks?.onPostScoring) {
        await this.deps.hooks.onPostScoring(run.id);
      }

      if (this.deps.hooks?.onTrack) {
        await this.deps.hooks.onTrack(run.id);
      }

      this.deps.runRepo.finishRun(run.id, 'completed', stats);
      this.deps.eventBus.emit({
        type: 'run.finished',
        ts: new Date().toISOString(),
        runId: run.id,
        status: 'completed',
        stats,
      });
      await this.deps.auditLogger.log({
        runId: run.id,
        actor: 'system',
        action: 'run.completed',
        target: run.id,
        payload: stats,
      });

      return { runId: run.id, stats };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log('error', 'orchestrator', `Run failed: ${message}`);
      this.deps.runRepo.finishRun(run.id, 'failed', { ...stats, error: message });
      this.deps.eventBus.emit({
        type: 'run.finished',
        ts: new Date().toISOString(),
        runId: run.id,
        status: 'failed',
        stats: { ...stats, error: message },
      });
      throw err;
    } finally {
      this.deps.runLock.release(run.id);
    }
  }
}
