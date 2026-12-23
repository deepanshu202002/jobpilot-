import {
  type CandidateProfileInsight,
  ConflictError,
  ExternalServiceError,
  type Job,
  RateLimitError,
  type RunTrigger,
  candidateProfileInsightSchema,
} from '@jobpilot/shared';
import type { AuditLogger, EventBus, RunLock } from '@jobpilot/core';
import type {
  JobRepository,
  ProfileRepository,
  RunRepository,
  SettingsRepository,
} from '@jobpilot/db';
import type { LlmService } from '@jobpilot/llm';
import { type JobScorer, retrieveCandidateJobs } from '@jobpilot/matching';
import {
  type EmbeddingService,
  buildIntelligentCandidateProfile,
  computeCandidateFingerprint,
} from '@jobpilot/rag';
import {
  type SourceRegistry,
  type SourceRunStats,
  type SourcesConfig,
  buildDiscoveryQueries,
} from '@jobpilot/sources';

export const DEFAULT_SOURCES_CONFIG: SourcesConfig = {
  greenhouseBoards: [],
  leverSites: [],
  ashbyBoards: [],
  adzunaQueries: [],
  careerUrls: [],
};

export const STARTER_SOURCES_CONFIG: SourcesConfig = {
  greenhouseBoards: ['anthropic', 'stripe', 'scaleai', 'databricks', 'figma', 'discord', 'vercel'],
  leverSites: ['palantir', 'zoox'],
  ashbyBoards: ['openai', 'perplexity', 'linear', 'cohere', 'elevenlabs'],
  adzunaQueries: ['ai engineer', 'machine learning engineer'],
  careerUrls: ['https://mistral.ai/careers'],
};

export interface PipelineStageHooks {
  onBeforeDiscovery?: (runId: string) => Promise<void>;
  onJobScored?: (job: Job, score: number, resumeId: string | null, runId: string) => Promise<void>;
  onPostScoring?: (runId: string) => Promise<void>;
  onTrack?: (runId: string) => Promise<void>;
  onNotifyUser?: (message: string) => Promise<void>;
}

export interface PipelineRunStats extends Record<string, unknown> {
  discovered: number;
  inserted: number;
  ingested?: number;
  uniqueAfterDedupe?: number;
  dedupeCollapsed?: number;
  scored: number;
  aboveThreshold: number;
  belowThreshold: number;
  rejectedGate?: number;
  rankedByAi?: number;
  retainedAfterFilter?: number;
  directMatches?: number;
  adjacentMatches?: number;
  discoveryMatches?: number;
  failedOperations?: number;
  retrievalByStrategy?: Record<string, number>;
  stageTimingsMs?: {
    scoutMs: number;
    dedupePersistMs: number;
    retrievalMs: number;
    rankingMs: number;
    totalMs: number;
  };
  sourceErrors: number;
  sources?: Record<string, SourceRunStats>;
  queryPrecision?: Array<{
    query: string;
    total: number;
    passedGate: number;
    aboveThreshold: number;
    precision: number;
  }>;
}

export class RunCancelledError extends Error {
  constructor(runId: string) {
    super(`Pipeline run ${runId} cancelled by user`);
    this.name = 'RunCancelledError';
  }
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
      llm?: LlmService;
      embeddings?: EmbeddingService;
      hooks?: PipelineStageHooks;
    },
  ) {}

  requestStop(runId?: string): string | null {
    return this.deps.runLock.requestCancel(runId);
  }

  async runOnce(
    trigger: RunTrigger = 'manual',
    runOptions?: {
      keywordsOverride?: string[];
      sourcesOverride?: string[];
      visibleBrowser?: boolean;
      maxAgeDays?: number | null;
      yearsOfExperience?: number | null;
      seniorityOverride?: string[];
    },
  ): Promise<{ runId: string; stats: PipelineRunStats }> {
    const activeRunId = this.deps.runLock.getActiveRunId();
    if (activeRunId !== null) {
      throw new ConflictError(`Pipeline run ${activeRunId} is already in progress`, {
        activeRunId,
      });
    }
    const run = this.deps.runRepo.createRun(trigger);
    this.deps.runLock.acquire(run.id);

    const throwIfCancelled = () => {
      if (this.deps.runLock.isCancelled(run.id)) {
        throw new RunCancelledError(run.id);
      }
    };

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

    const tRunStart = Date.now();
    const stats: PipelineRunStats = {
      discovered: 0,
      inserted: 0,
      ingested: 0,
      uniqueAfterDedupe: 0,
      dedupeCollapsed: 0,
      scored: 0,
      aboveThreshold: 0,
      belowThreshold: 0,
      rankedByAi: 0,
      retainedAfterFilter: 0,
      directMatches: 0,
      adjacentMatches: 0,
      discoveryMatches: 0,
      failedOperations: 0,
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
      const enabledSources = prefs?.enabledSources ?? [
        'remotive',
        'greenhouse',
        'lever',
        'ashby',
        'arbeitnow',
        'himalayas',
        'jobicy',
        'remoteok',
      ];
      const sourcesConfig =
        this.deps.settingsRepo.get<SourcesConfig>('sources_config') ?? DEFAULT_SOURCES_CONFIG;

      // Stage 1: Scout
      const effectiveMaxAgeDays =
        runOptions?.maxAgeDays !== undefined
          ? runOptions.maxAgeDays
          : prefs?.maxJobAgeDays !== undefined
            ? prefs.maxJobAgeDays
            : 30;
      const lookbackHours =
        effectiveMaxAgeDays !== null && effectiveMaxAgeDays > 0
          ? effectiveMaxAgeDays * 24
          : 24 * 365;
      const activeSources =
        runOptions?.sourcesOverride && runOptions.sourcesOverride.length > 0
          ? runOptions.sourcesOverride
          : enabledSources;
      const savedVisibleBrowser =
        this.deps.settingsRepo.get<{ enabled?: boolean }>('scraper_visible_browser')?.enabled ??
        false;
      const effectiveVisibleBrowser = runOptions?.visibleBrowser ?? savedVisibleBrowser;
      const effectiveYears =
        runOptions?.yearsOfExperience !== undefined
          ? runOptions.yearsOfExperience
          : (prefs?.yearsOfExperience ?? null);
      const effectiveSeniority =
        runOptions?.seniorityOverride !== undefined
          ? runOptions.seniorityOverride
          : (prefs?.seniority ?? []);
      const effectiveProfile = profile
        ? {
            ...profile,
            preferences: {
              ...profile.preferences,
              yearsOfExperience: effectiveYears,
              seniority: effectiveSeniority,
              ...(runOptions?.maxAgeDays !== undefined
                ? { maxJobAgeDays: runOptions.maxAgeDays }
                : {}),
            },
          }
        : null;
      const resumesForInsight = this.deps.profileRepo.listResumes();
      const factsForInsight = this.deps.profileRepo
        .listFacts()
        .map(({ embedding: _e, ...rest }) => rest);
      const fp = computeCandidateFingerprint(resumesForInsight, factsForInsight, prefs);
      const cachedInsightRaw = this.deps.settingsRepo.get<CandidateProfileInsight>(
        'candidate_profile_insight',
      );
      let candidateInsight: CandidateProfileInsight;
      if (cachedInsightRaw && cachedInsightRaw.fingerprint === fp) {
        candidateInsight = candidateProfileInsightSchema.parse(cachedInsightRaw);
      } else {
        candidateInsight = await buildIntelligentCandidateProfile({
          resumes: resumesForInsight,
          facts: factsForInsight,
          profile,
          llm: this.deps.llm,
          localOnlyMode: prefs?.localOnlyMode,
        });
        this.deps.settingsRepo.set('candidate_profile_insight', candidateInsight);
      }

      const plannedQueries = buildDiscoveryQueries({
        targetRoles:
          runOptions?.keywordsOverride && runOptions.keywordsOverride.length > 0
            ? runOptions.keywordsOverride
            : (prefs?.targetRoles ?? []),
        roleSynonyms: prefs?.roleSynonyms,
        excludedTitleKeywords: prefs?.excludedTitleKeywords,
        yearsOfExperience: effectiveYears,
        candidateInsight,
      });
      const searchKeywords = plannedQueries.cleanQueries;
      log(
        'info',
        'scout',
        `Querying ${activeSources.length} portal(s): ${activeSources.join(', ') || 'none'} | queries=[${searchKeywords.join('; ')}]${plannedQueries.negativeTerms.length > 0 ? ` negatives=[-${plannedQueries.negativeTerms.join(' -')}]` : ''}${effectiveYears !== null ? ` (exp=${effectiveYears}y)` : ''}${effectiveSeniority.length > 0 ? ` (levels=${effectiveSeniority.join(',')})` : ''}${effectiveMaxAgeDays ? ` (max ${effectiveMaxAgeDays}d old)` : ''}${effectiveVisibleBrowser ? ' (visible Chrome)' : ''}...`,
      );
      if (
        activeSources.includes('linkedin') &&
        !(this.deps.settingsRepo.get<{ enabled?: boolean }>('linkedin_enabled')?.enabled ?? false)
      ) {
        log(
          'warn',
          'scout',
          'LinkedIn selected, but "LinkedIn Jobs-Only Module" is OFF in Settings -> Optional Sources & Plugins.',
        );
      }
      if (
        activeSources.includes('naukri') &&
        !(this.deps.settingsRepo.get<{ enabled?: boolean }>('naukri_enabled')?.enabled ?? false)
      ) {
        log(
          'warn',
          'scout',
          'Naukri selected, but "Naukri Module" is OFF in Settings -> Optional Sources & Plugins.',
        );
      }
      throwIfCancelled();

      const envSlowMultiplier =
        process.env.SCRAPER_SLOW_MODE === '2x' || process.env.SCRAPER_SLOW_MODE === 'true'
          ? 2
          : process.env.SCRAPER_SLOW_MODE === '2'
            ? 2
            : 1;
      const slowModeMultiplier = prefs?.scraperSlowMode ? 2 : envSlowMultiplier;
      const parseHourEnv = (v: string | undefined): number | null => {
        if (!v || v.trim() === '') return null;
        const n = Number(v);
        return Number.isInteger(n) && n >= 0 && n <= 24 ? n : null;
      };
      const activeHoursStart =
        prefs?.scraperActiveHoursStart ?? parseHourEnv(process.env.SCRAPER_ACTIVE_HOURS_START);
      const activeHoursEnd =
        prefs?.scraperActiveHoursEnd ?? parseHourEnv(process.env.SCRAPER_ACTIVE_HOURS_END);

      // Step 1 of pass: run Gmail-first hook (recruiter replies, assessments, job alerts) before boards
      if (this.deps.hooks?.onBeforeDiscovery) {
        try {
          await this.deps.hooks.onBeforeDiscovery(run.id);
        } catch (err) {
          log(
            'warn',
            'gmail',
            `Gmail-first pre-discovery check failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const tScoutStart = Date.now();
      const fetchPromise = this.deps.sourceRegistry.fetchEnabled(activeSources, {
        lookbackHours,
        keywords: searchKeywords,
        locations: prefs?.locations ?? [],
        yearsOfExperience: effectiveYears,
        targetSeniorities: effectiveSeniority,
        excludedTitleKeywords: prefs?.excludedTitleKeywords ?? [],
        config: sourcesConfig,
        visible: effectiveVisibleBrowser,
        slowModeMultiplier,
        activeHoursStart,
        activeHoursEnd,
        settingsRepo: this.deps.settingsRepo,
        onNotifyUser: this.deps.hooks?.onNotifyUser,
        onLog: (level, msg) => log(level, 'scout', msg),
      });
      // Prevent unhandled rejection if fetch rejects after user cancels mid-scrape
      fetchPromise.catch(() => undefined);

      const signal = this.deps.runLock.getSignal(run.id);
      const fetched = await new Promise<Awaited<typeof fetchPromise>>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new RunCancelledError(run.id));
          return;
        }
        const onAbort = () => reject(new RunCancelledError(run.id));
        signal?.addEventListener('abort', onAbort, { once: true });
        fetchPromise.then(
          (val) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(val);
          },
          (err) => {
            signal?.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });

      throwIfCancelled();
      const scoutMs = Date.now() - tScoutStart;

      const totalFetchedPerSource = Object.values(fetched.counts).reduce((a, b) => a + b, 0);
      stats.ingested = totalFetchedPerSource;
      stats.discovered = fetched.jobs.length;
      stats.sourceErrors = fetched.errors.length;
      stats.sources = fetched.telemetry;
      stats.failedOperations = (stats.failedOperations ?? 0) + fetched.errors.length;

      for (const err of fetched.errors) {
        log('warn', 'scout', `Source ${err.sourceId} failed: ${err.message}`);
      }
      for (const [srcId, srcStats] of Object.entries(fetched.telemetry)) {
        const level =
          srcStats.stopReason === 'selector_error'
            ? 'error'
            : srcStats.stopReason === 'challenge' ||
                srcStats.stopReason === 'session_expired' ||
                srcStats.stopReason === 'backoff'
              ? 'warn'
              : 'info';
        log(
          level,
          'scout',
          `[${srcId}] pagesVisited=${srcStats.pagesVisited} scrollGestures=${srcStats.scrollGestures} cardsSeen=${srcStats.cardsSeen} newJobs=${srcStats.newJobs} duplicates=${srcStats.duplicates} browsingSeconds=${srcStats.browsingSeconds} stopReason=${srcStats.stopReason}${srcStats.error ? ` error=${srcStats.error}` : ''}`,
        );
      }
      const perPortalSummary = Object.entries(fetched.counts)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');
      if (perPortalSummary) {
        log('info', 'scout', `Portal results: ${perPortalSummary}`);
      }

      const ageCutoffMs =
        effectiveMaxAgeDays !== null && effectiveMaxAgeDays > 0
          ? Date.now() - effectiveMaxAgeDays * 86_400_000
          : null;
      let staleSkipped = 0;
      const tDedupeStart = Date.now();
      const insertedIds: string[] = [];
      let dedupeCollapsed = Math.max(0, (stats.ingested ?? 0) - fetched.jobs.length);

      for (const item of fetched.jobs) {
        throwIfCancelled();
        if (ageCutoffMs !== null && item.postedAt) {
          const parsedTs = Date.parse(item.postedAt);
          if (!Number.isNaN(parsedTs) && parsedTs < ageCutoffMs) {
            staleSkipped += 1;
            continue;
          }
        }
        const res = this.deps.jobRepo.upsertByDedupeHash({
          ...item,
          searchQuery: item.searchQuery ?? null,
        });
        if (res.inserted) {
          stats.inserted += 1;
          insertedIds.push(res.job.id);
          this.deps.eventBus.emit({
            type: 'job.updated',
            ts: new Date().toISOString(),
            jobId: res.job.id,
            status: res.job.status,
          });
        } else {
          dedupeCollapsed += 1;
        }
      }
      const dedupePersistMs = Date.now() - tDedupeStart;
      stats.uniqueAfterDedupe = stats.inserted;
      stats.dedupeCollapsed = dedupeCollapsed;
      if (staleSkipped > 0) {
        log(
          'info',
          'scout',
          `Skipped ${staleSkipped} stale posting(s) older than ${effectiveMaxAgeDays} days.`,
        );
      }
      log(
        'info',
        'scout',
        `Discovered ${stats.discovered} postings (${stats.inserted} new unique, ${dedupeCollapsed} duplicate links collapsed).`,
      );

      throwIfCancelled();

      // Stage 2A: High-Recall Multi-Strategy Candidate Job Retrieval
      const newJobs =
        typeof (this.deps.jobRepo as Partial<JobRepository>).listPrioritizedForMatching ===
        'function'
          ? this.deps.jobRepo.listPrioritizedForMatching(insertedIds, 120)
          : this.deps.jobRepo.listRecentByStatus('new', 120);
      const resumes = resumesForInsight;
      const facts = factsForInsight;

      const tRetrievalStart = Date.now();
      const retrieval = await retrieveCandidateJobs({
        jobs: newJobs,
        profile: effectiveProfile,
        resumes,
        facts,
        insight: candidateInsight,
        embeddings: this.deps.embeddings,
      });
      const retrievalMs = Date.now() - tRetrievalStart;
      stats.retrievalByStrategy = retrieval.hitCountsByStrategy;
      log(
        'info',
        'matcher',
        `Stage 1 retrieval scanned ${retrieval.totalEvaluated} candidate(s) -> retrieved ${retrieval.retrievedCount} (exact=${retrieval.hitCountsByStrategy.exact_skill}, semantic=${retrieval.hitCountsByStrategy.semantic_embedding}, related=${retrieval.hitCountsByStrategy.related_skill}, transferable=${retrieval.hitCountsByStrategy.transferable_skill}, title=${retrieval.hitCountsByStrategy.title_expansion}, project=${retrieval.hitCountsByStrategy.project_to_job}, resp=${retrieval.hitCountsByStrategy.responsibility_similarity}).`,
      );

      let loggedRejections = 0;
      let consecutiveTransientErrors = 0;
      const isTransientLlmFailure = (err: unknown): boolean => {
        if (err instanceof RateLimitError) return true;
        if (err instanceof ExternalServiceError) {
          const cat =
            typeof (err.details as { category?: unknown } | undefined)?.category === 'string'
              ? String((err.details as { category?: unknown }).category)
              : '';
          if (
            cat === 'auth' ||
            cat === 'bad_request' ||
            cat === 'bad_base_url' ||
            cat === 'region_unsupported'
          ) {
            return false;
          }
          return /503|502|504|500|server|timeout|network|cooldown|overloaded|unavailable/i.test(
            err.message,
          );
        }
        return false;
      };

      const tRankingStart = Date.now();
      log('info', 'matcher', `Stage 2 AI ranking ${newJobs.length} queued job(s)...`);
      try {
        for (const job of newJobs) {
          throwIfCancelled();
          const retrievalSignal = retrieval.signalsByJobId.get(job.id);
          let scoreResult: Awaited<ReturnType<JobScorer['scoreJob']>> | null = null;
          try {
            scoreResult = await this.deps.scorer.scoreJob({
              job,
              profile: effectiveProfile,
              resumes,
              facts,
              candidateInsight,
              retrievalSignal,
            });
            consecutiveTransientErrors = 0;
          } catch (firstErr) {
            if (firstErr instanceof RunCancelledError || !isTransientLlmFailure(firstErr)) {
              stats.failedOperations = (stats.failedOperations ?? 0) + 1;
              throw firstErr;
            }
            const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
            log(
              'warn',
              'matcher',
              `Transient LLM error scoring "${job.title}" (${firstMsg.slice(0, 140)}); retrying once after 3s...`,
            );
            await new Promise((resolve) => setTimeout(resolve, 3_000));
            throwIfCancelled();
            try {
              scoreResult = await this.deps.scorer.scoreJob({
                job,
                profile: effectiveProfile,
                resumes,
                facts,
                candidateInsight,
                retrievalSignal,
              });
              consecutiveTransientErrors = 0;
            } catch (retryErr) {
              if (retryErr instanceof RunCancelledError || !isTransientLlmFailure(retryErr)) {
                stats.failedOperations = (stats.failedOperations ?? 0) + 1;
                throw retryErr;
              }
              consecutiveTransientErrors += 1;
              stats.failedOperations = (stats.failedOperations ?? 0) + 1;
              const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
              log(
                'warn',
                'matcher',
                `Skipping "${job.title}" for now (kept as 'new' for next run) after repeated upstream error: ${retryMsg.slice(0, 160)}`,
              );
              if (consecutiveTransientErrors >= 3) {
                if (stats.scored === 0) {
                  throw retryErr;
                }
                log(
                  'warn',
                  'matcher',
                  'Stopping Stage 2 scoring early after 3 consecutive upstream LLM errors; remaining jobs stay queued as "new".',
                );
                break;
              }
              continue;
            }
          }

          const { jobScore, nextStatus } = scoreResult;
          throwIfCancelled();
          stats.scored += 1;
          if (!jobScore.model.startsWith('hard-gate:') && !jobScore.model.startsWith('heuristic')) {
            stats.rankedByAi = (stats.rankedByAi ?? 0) + 1;
          }
          const tier =
            jobScore.matchExplanation?.matchTier ?? jobScore.subScores?.matchTier ?? 'low';
          if (nextStatus === 'scored') {
            stats.aboveThreshold += 1;
            stats.retainedAfterFilter = (stats.retainedAfterFilter ?? 0) + 1;
            if (tier === 'adjacent') stats.adjacentMatches = (stats.adjacentMatches ?? 0) + 1;
            else stats.directMatches = (stats.directMatches ?? 0) + 1;
          } else if (nextStatus === 'rejected_gate') {
            stats.rejectedGate = (stats.rejectedGate ?? 0) + 1;
            stats.belowThreshold += 1;
            if (loggedRejections < 8) {
              const gateInfo = jobScore.gate?.gateName
                ? `[${jobScore.gate.gateName}] ${jobScore.gate.reason}`
                : (jobScore.hardMismatches[0] ?? 'Rejected by gate');
              log('info', 'matcher', `Gated out "${job.title}" (${job.company}): ${gateInfo}`);
              loggedRejections += 1;
            }
          } else if (nextStatus === 'unverified') {
            stats.belowThreshold += 1;
            if (loggedRejections < 8) {
              log(
                'info',
                'matcher',
                `Held "${job.title}" (${job.company}) as unverified (experience/seniority missing; excluded from approvals).`,
              );
              loggedRejections += 1;
            }
          } else {
            stats.belowThreshold += 1;
            if (tier === 'adjacent' || tier === 'discovery' || tier === 'direct') {
              stats.retainedAfterFilter = (stats.retainedAfterFilter ?? 0) + 1;
              if (tier === 'adjacent') stats.adjacentMatches = (stats.adjacentMatches ?? 0) + 1;
              else if (tier === 'discovery')
                stats.discoveryMatches = (stats.discoveryMatches ?? 0) + 1;
              else stats.directMatches = (stats.directMatches ?? 0) + 1;
            }
            if (loggedRejections < 8) {
              const reason =
                jobScore.subScores?.capsApplied?.[0] ??
                jobScore.hardMismatches[0] ??
                `Score ${jobScore.score} (${jobScore.subScores?.decision ?? 'reject'})`;
              log(
                'info',
                'matcher',
                `Skipped "${job.title}" (${job.company} · ${job.location || 'Unspecified'}): ${reason}`,
              );
              loggedRejections += 1;
            }
          }
          this.deps.eventBus.emit({
            type: 'job.updated',
            ts: new Date().toISOString(),
            jobId: job.id,
            status: nextStatus,
          });

          if (nextStatus === 'scored' && this.deps.hooks?.onJobScored) {
            try {
              await this.deps.hooks.onJobScored(job, jobScore.score, jobScore.resumeId, run.id);
            } catch (hookErr) {
              if (hookErr instanceof RunCancelledError) throw hookErr;
              log(
                'warn',
                'tailor',
                `Tailoring failed for "${job.title}": ${hookErr instanceof Error ? hookErr.message : String(hookErr)}`,
              );
            }
          }
        }
      } catch (matcherErr) {
        if (!(matcherErr instanceof RunCancelledError)) {
          const msg = matcherErr instanceof Error ? matcherErr.message : String(matcherErr);
          log('error', 'matcher', `Stopping run: all LLM providers failed — ${msg}`);
        }
        throw matcherErr;
      }
      const rankingMs = Date.now() - tRankingStart;
      stats.stageTimingsMs = {
        scoutMs,
        dedupePersistMs,
        retrievalMs,
        rankingMs,
        totalMs: Date.now() - tRunStart,
      };
      log(
        'info',
        'matcher',
        `Ranked ${stats.scored} jobs (${stats.aboveThreshold} apply, ${stats.directMatches ?? 0} direct, ${stats.adjacentMatches ?? 0} adjacent, ${stats.discoveryMatches ?? 0} discovery, ${stats.rejectedGate ?? 0} gated) in ${Math.round(rankingMs / 1000)}s.`,
      );
      if (
        typeof (this.deps.jobRepo as Partial<JobRepository>).getQueryPrecisionStats === 'function'
      ) {
        stats.queryPrecision = this.deps.jobRepo.getQueryPrecisionStats(
          prefs?.scoreThreshold ?? 75,
        );
      }

      throwIfCancelled();
      if (this.deps.hooks?.onPostScoring) {
        await this.deps.hooks.onPostScoring(run.id);
      }

      throwIfCancelled();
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
      if (err instanceof RunCancelledError || this.deps.runLock.isCancelled(run.id)) {
        log('warn', 'orchestrator', 'Pipeline stopped by user.');
        this.deps.runRepo.finishRun(run.id, 'cancelled', { ...stats, cancelled: true });
        this.deps.eventBus.emit({
          type: 'run.finished',
          ts: new Date().toISOString(),
          runId: run.id,
          status: 'cancelled',
          stats: { ...stats, cancelled: true },
        });
        await this.deps.auditLogger.log({
          runId: run.id,
          actor: 'user',
          action: 'run.cancelled',
          target: run.id,
          payload: stats,
        });
        return { runId: run.id, stats };
      }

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
