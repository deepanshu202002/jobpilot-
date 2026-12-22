import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus, RunLock, SecretsVault } from '@jobpilot/core';
import {
  JobRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { LlmService, type ClientFactory } from '@jobpilot/llm';
import { JobScorer } from '@jobpilot/matching';
import { SourceRegistry, computeDedupeHash } from '@jobpilot/sources';
import { PipelineOrchestrator } from './index.js';

describe('@jobpilot/agents', () => {
  it('runs PipelineOrchestrator end-to-end backed by LlmService', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const auditLogger = new AuditLogger((entry) => {
        runRepo.insertAuditLog(entry);
      });

      providerRepo.upsert({
        id: 'ollama',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.1:8b',
        priority: 1,
        enabled: true,
        localOnly: true,
        rpmLimit: 120,
        dailyLimit: 5000,
      });

      const skillFact = profileRepo.createFact({
        kind: 'skill',
        text: 'TypeScript, AI agents, RAG, Node.js',
        structured: {},
      });

      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => ({
                model: 'llama3.1:8b',
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        requirementTable: [
                          {
                            requirement: 'AI Engineer role',
                            category: 'role',
                            matchedFactIds: [skillFact.id],
                            status: 'matched',
                            confidence: 0.95,
                            evidence: 'AI Engineer with TypeScript & RAG experience',
                          },
                          {
                            requirement: 'TypeScript',
                            category: 'must_skill',
                            matchedFactIds: [skillFact.id],
                            status: 'matched',
                            confidence: 0.95,
                            evidence: 'Listed in skills',
                          },
                          {
                            requirement: 'RAG',
                            category: 'must_skill',
                            matchedFactIds: [skillFact.id],
                            status: 'matched',
                            confidence: 0.95,
                            evidence: 'Listed in skills',
                          },
                        ],
                        roleSummary: 'Strong AI Engineer fit',
                        domainSummary: 'Matches TypeScript and RAG',
                        reasons: [
                          '86/100 semantic reference: Strong TypeScript and AI agents background',
                        ],
                      }),
                    },
                  },
                ],
                usage: { total_tokens: 55 },
              }),
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, fakeFactory);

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
          dailyOutreachCap: 5,
          scheduleCron: '0 * * * *',
          approvalExpiryHours: 48,
          liveMode: false,
          autoApplyEnabled: false,
          autoApplyMinScore: 85,
          localOnlyMode: false,
          enabledSources: ['stub'],
        },
      });

      const sourceRegistry = new SourceRegistry();
      sourceRegistry.register({
        id: 'stub',
        name: 'Stub Source',
        allowedHosts: ['example.com'],
        fetchRecent: async () => [
          {
            source: 'stub',
            externalId: 'j1',
            url: 'https://example.com/jobs/1',
            company: 'Acme AI',
            title: 'AI Engineer',
            location: 'Remote',
            remote: true,
            description:
              'Full-time Junior AI Engineer (0-2 years experience) to build production AI agents, LLM RAG workflows, and TypeScript backends with real evaluation pipelines and software tests.',
            salaryText: '$180k',
            postedAt: new Date().toISOString(),
            dedupeHash: computeDedupeHash(
              'Acme AI',
              'AI Engineer',
              'Remote',
              'https://example.com/jobs/1',
            ),
          },
        ],
      });

      const scorer = new JobScorer(jobRepo, llm);
      const orchestrator = new PipelineOrchestrator({
        runLock: new RunLock(),
        eventBus,
        auditLogger,
        runRepo,
        jobRepo,
        profileRepo,
        settingsRepo,
        sourceRegistry,
        scorer,
      });

      const { stats } = await orchestrator.runOnce('manual');
      expect(stats.discovered).toBe(1);
      expect(stats.inserted).toBe(1);
      expect(stats.scored).toBe(1);
      expect(stats.aboveThreshold).toBe(1);
      expect(jobRepo.list().items[0]?.latestScore?.score).toBeGreaterThanOrEqual(70);
    } finally {
      handle.close();
    }
  });

  it('cancels an active PipelineOrchestrator run cleanly via RunLock.requestCancel', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const runLock = new RunLock();
      const eventBus = new EventBus();
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const auditLogger = new AuditLogger((entry) => {
        runRepo.insertAuditLog(entry);
      });

      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => ({
                model: 'llama3.1:8b',
                choices: [{ message: { content: '{}' } }],
              }),
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, fakeFactory);
      const registry = new SourceRegistry();
      registry.register({
        id: 'slow',
        name: 'Slow Stub',
        allowedHosts: ['example.com'],
        fetchRecent: async () => {
          await new Promise((resolve) => setTimeout(resolve, 250));
          return [];
        },
      });

      profileRepo.upsertProfile({
        fullName: 'Ada',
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
          dailyOutreachCap: 5,
          scheduleCron: 'interval:45m',
          approvalExpiryHours: 48,
          liveMode: false,
          autoApplyEnabled: false,
          autoApplyMinScore: 85,
          localOnlyMode: false,
          enabledSources: ['slow'],
        },
      });

      const orchestrator = new PipelineOrchestrator({
        runLock,
        eventBus,
        auditLogger,
        runRepo,
        jobRepo,
        profileRepo,
        settingsRepo,
        sourceRegistry: registry,
        scorer: new JobScorer(jobRepo, llm),
      });

      const runPromise = orchestrator.runOnce('manual');
      const stoppedId = orchestrator.requestStop();
      expect(stoppedId).toBeTruthy();

      const { runId } = await runPromise;
      expect(runId).toBe(stoppedId);
      expect(runRepo.getRun(runId)?.status).toBe('cancelled');
      expect(runLock.isLocked()).toBe(false);
    } finally {
      handle.close();
    }
  });

  it('honors persisted scraper_visible_browser setting and survives transient 503 during batch scoring', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      providerRepo.upsert({
        id: 'ollama',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.1:8b',
        priority: 1,
        enabled: true,
        localOnly: true,
        rpmLimit: 120,
        dailyLimit: 5000,
      });

      const fact = profileRepo.createFact({
        kind: 'skill',
        text: 'Python, TypeScript, RAG, FastAPI',
        structured: {},
      });
      profileRepo.upsertProfile({
        fullName: 'Ada Lovelace',
        email: 'd@example.com',
        phone: '',
        location: 'Bengaluru',
        links: {},
        preferences: {
          targetRoles: ['AI Engineer'],
          roleResumeMap: {},
          locations: ['Bengaluru'],
          remotePreference: 'any',
          seniority: [],
          yearsOfExperience: 1,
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
          dailyOutreachCap: 5,
          scheduleCron: 'interval:45m',
          approvalExpiryHours: 48,
          liveMode: false,
          autoApplyEnabled: false,
          autoApplyMinScore: 85,
          localOnlyMode: false,
          enabledSources: ['stub'],
        },
      });

      settingsRepo.set('scraper_visible_browser', { enabled: true });
      let observedVisible: boolean | undefined;
      const registry = new SourceRegistry();
      registry.register({
        id: 'stub',
        name: 'Stub',
        allowedHosts: ['example.com'],
        fetchRecent: async (opts) => {
          observedVisible = opts.visible;
          return [
            {
              source: 'stub',
              externalId: 'j-ok',
              url: 'https://example.com/jobs/ok',
              company: 'AlphaAI',
              title: 'Junior AI Engineer',
              location: 'Bengaluru',
              remote: false,
              description:
                'Full-time Junior AI Engineer (0-2 years) working on Python, FastAPI, and RAG pipelines.',
              salaryText: null,
              postedAt: new Date().toISOString(),
              dedupeHash: computeDedupeHash(
                'AlphaAI',
                'Junior AI Engineer',
                'Bengaluru',
                'https://example.com/jobs/ok',
              ),
            },
            {
              source: 'stub',
              externalId: 'j-503',
              url: 'https://example.com/jobs/503',
              company: 'BetaAI',
              title: 'Junior ML Engineer',
              location: 'Bengaluru',
              remote: false,
              description:
                'Full-time Junior ML Engineer (0-2 years) working on Python, FastAPI, and RAG pipelines.',
              salaryText: null,
              postedAt: new Date().toISOString(),
              dedupeHash: computeDedupeHash(
                'BetaAI',
                'Junior ML Engineer',
                'Bengaluru',
                'https://example.com/jobs/503',
              ),
            },
          ];
        },
      });

      let calls = 0;
      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => {
                calls += 1;
                if (calls >= 2) {
                  const err = new Error('503 Service Unavailable') as Error & { status: number };
                  err.status = 503;
                  throw err;
                }
                return {
                  model: 'llama3.1:8b',
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          requirementTable: [
                            {
                              requirement: 'AI Engineer',
                              category: 'role',
                              matchedFactIds: [fact.id],
                              status: 'matched',
                              confidence: 0.9,
                              evidence: 'match',
                            },
                            {
                              requirement: 'Python',
                              category: 'must_skill',
                              matchedFactIds: [fact.id],
                              status: 'matched',
                              confidence: 0.95,
                              evidence: 'match',
                            },
                            {
                              requirement: 'FastAPI',
                              category: 'must_skill',
                              matchedFactIds: [fact.id],
                              status: 'matched',
                              confidence: 0.95,
                              evidence: 'match',
                            },
                            {
                              requirement: 'RAG',
                              category: 'must_skill',
                              matchedFactIds: [fact.id],
                              status: 'matched',
                              confidence: 0.95,
                              evidence: 'match',
                            },
                          ],
                          roleSummary: 'Strong fit',
                          domainSummary: 'RAG & FastAPI',
                          reasons: ['Matched Python/FastAPI/RAG'],
                        }),
                      },
                    },
                  ],
                  usage: { total_tokens: 40 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, fakeFactory, {
        retrySleepFn: async () => Promise.resolve(),
      });
      const orchestrator = new PipelineOrchestrator({
        runLock: new RunLock(),
        eventBus,
        auditLogger,
        runRepo,
        jobRepo,
        profileRepo,
        settingsRepo,
        sourceRegistry: registry,
        scorer: new JobScorer(jobRepo, llm),
      });

      const { runId, stats } = await orchestrator.runOnce('manual');
      expect(observedVisible).toBe(true);
      expect(stats.scored).toBe(1);
      expect(runRepo.getRun(runId)?.status).toBe('completed');
      expect(stats.ingested).toBe(2);
      expect(stats.uniqueAfterDedupe).toBe(2);
      expect(stats.rankedByAi).toBeGreaterThanOrEqual(1);
      expect(typeof stats.stageTimingsMs?.totalMs).toBe('number');
      expect(stats.retrievalByStrategy).toBeTruthy();

      const storedJob = jobRepo.list().items.find((j) => Boolean(j.latestScore));
      expect(storedJob?.latestScore?.matchExplanation?.summary).toBeTruthy();
      expect(storedJob?.latestScore?.subScores?.matchTier).toBeTruthy();
    } finally {
      handle.close();
    }
  }, 15_000);
});
