import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus, PolicyGuard, RunLock, SecretsVault } from '@jobpilot/core';
import {
  AnswerBankRepository,
  ApprovalRepository,
  JobRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SettingsRepository,
  createSqliteDatabase,
  jobScores,
} from '@jobpilot/db';
import { LlmService, type ClientFactory } from '@jobpilot/llm';
import { JobScorer } from '@jobpilot/matching';
import { SourceRegistry, computeDedupeHash } from '@jobpilot/sources';
import { ChatAssistant, PiAgentRuntime, PipelineOrchestrator } from './index.js';

describe('@jobpilot/agents', () => {
  it('runs PiAgentRuntime backed by LlmService and runs PipelineOrchestrator end-to-end', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const policyGuard = new PolicyGuard();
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
      const runtime = new PiAgentRuntime(llm, policyGuard, auditLogger);

      const agentRes = await runtime.run({
        systemPrompt: 'Respond with JSON.',
        userPrompt: 'Score this job',
      });
      expect(agentRes.text).toContain('86');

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

  it('interprets natural-language tool calls and preserves session memory via ChatAssistant', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const answerRepo = new AnswerBankRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();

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
          enabledSources: ['greenhouse'],
        },
      });

      providerRepo.upsert({
        id: 'gemini',
        name: 'Gemini Stub',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        model: 'gemini-2.5-flash',
        priority: 0,
        enabled: true,
        localOnly: false,
        keySecretRef: 'provider_key:gemini',
        rpmLimit: 30,
        dailyLimit: 1000,
      });
      settingsRepo.set('provider_key:gemini', { ciphertext: vault.encrypt('test-key') });

      const j1 = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: '1',
        url: 'https://boards.greenhouse.io/anthropic/jobs/1',
        company: 'Anthropic',
        title: 'AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build production AI agents and LLM tooling with Python and TypeScript.',
        dedupeHash: 'chat-h1',
      }).job;
      const j2 = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: '2',
        url: 'https://boards.greenhouse.io/stripe/jobs/2',
        company: 'Stripe',
        title: 'ML Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build production ML and AI agent tooling.',
        dedupeHash: 'chat-h2',
      }).job;
      const j3 = jobRepo.upsertByDedupeHash({
        source: 'ashby',
        externalId: '3',
        url: 'https://jobs.ashbyhq.com/openai/3',
        company: 'OpenAI',
        title: 'Research Engineer',
        location: 'SF',
        remote: false,
        description: 'Train foundation models and reinforcement learning pipelines.',
        dedupeHash: 'chat-h3',
      }).job;

      const now = new Date().toISOString();
      handle.db
        .insert(jobScores)
        .values([
          {
            id: crypto.randomUUID(),
            jobId: j1.id,
            resumeId: null,
            score: 92,
            reasonsJson: JSON.stringify(['Strong match']),
            hardMismatchesJson: '[]',
            model: 'gemini-2.5-flash',
            createdAt: now,
          },
          {
            id: crypto.randomUUID(),
            jobId: j2.id,
            resumeId: null,
            score: 88,
            reasonsJson: JSON.stringify(['Strong match']),
            hardMismatchesJson: '[]',
            model: 'gemini-2.5-flash',
            createdAt: now,
          },
          {
            id: crypto.randomUUID(),
            jobId: j3.id,
            resumeId: null,
            score: 72,
            reasonsJson: JSON.stringify(['Partial match']),
            hardMismatchesJson: '[]',
            model: 'gemini-2.5-flash',
            createdAt: now,
          },
        ])
        .run();

      approvalRepo.create({ jobId: j1.id, channel: 'inkbox' });
      approvalRepo.create({ jobId: j2.id, channel: 'inkbox' });
      approvalRepo.create({ jobId: j3.id, channel: 'inkbox' });

      let callCount = 0;
      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => {
                callCount += 1;
                if (callCount === 1) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-1',
                              type: 'function',
                              function: {
                                name: 'decide_approvals',
                                arguments: JSON.stringify({
                                  decision: 'approved',
                                  scope: 'above_score',
                                  minScore: 85,
                                }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                    usage: { total_tokens: 40 },
                  };
                }
                if (callCount === 2) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [{ message: { content: 'Approved 2 jobs matching above 85%.' } }],
                    usage: { total_tokens: 20 },
                  };
                }
                if (callCount === 3) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-2',
                              type: 'function',
                              function: {
                                name: 'block_company',
                                arguments: JSON.stringify({
                                  company: 'OpenAI',
                                  reason: 'User asked never to apply again',
                                }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                    usage: { total_tokens: 35 },
                  };
                }
                if (callCount === 4) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [{ message: { content: 'Blocked OpenAI from future runs.' } }],
                    usage: { total_tokens: 20 },
                  };
                }
                if (callCount === 5) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-3',
                              type: 'function',
                              function: {
                                name: 'find_similar_jobs',
                                arguments: JSON.stringify({ jobRef: 'Anthropic', limit: 3 }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                    usage: { total_tokens: 30 },
                  };
                }
                if (callCount === 6) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      { message: { content: 'Found Stripe ML Engineer similar to Anthropic.' } },
                    ],
                    usage: { total_tokens: 20 },
                  };
                }
                if (callCount === 7) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-4',
                              type: 'function',
                              function: {
                                name: 'save_candidate_info',
                                arguments: JSON.stringify({
                                  question: 'Notice period',
                                  answer: '30 days',
                                }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                    usage: { total_tokens: 30 },
                  };
                }
                return {
                  model: 'gemini-2.5-flash',
                  choices: [
                    {
                      message: {
                        content: 'Saved your notice period (30 days) to the Answer Bank.',
                      },
                    },
                  ],
                  usage: { total_tokens: 20 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, fakeFactory);
      const decided: Array<{ id: string; decision: string }> = [];

      const assistant = new ChatAssistant({
        llm,
        approvalRepo,
        jobRepo,
        profileRepo,
        answerRepo,
        settingsRepo,
        decideApproval: async (id, decision) => {
          decided.push({ id, decision });
          approvalRepo.decide(id, decision);
        },
        triggerRun: async () => 'run-123',
        getStatusSummary: () => '3 pending',
      });

      const applyReply = await assistant.handleMessage(
        'apply to all jobs with a match score above 85%',
        'test-session',
      );
      expect(applyReply).toContain('85%');
      expect(decided).toHaveLength(2);
      expect(approvalRepo.list('pending')).toHaveLength(1);

      const blockReply = await assistant.handleMessage(
        "don't apply to OpenAI again",
        'test-session',
      );
      expect(blockReply).toContain('OpenAI');
      expect(profileRepo.getProfile()?.preferences.blockedCompanies).toContain('OpenAI');
      expect(approvalRepo.list('pending')).toHaveLength(0);

      const similarReply = await assistant.handleMessage(
        'show me jobs similar to Anthropic',
        'test-session',
      );
      expect(similarReply).toContain('Stripe');

      const infoReply = await assistant.handleMessage(
        'my notice period is 30 days',
        'test-session',
      );
      expect(infoReply).toContain('30 days');
      expect(answerRepo.findExact('Notice period')?.answerText).toBe('30 days');

      const session = assistant.getSession('test-session');
      expect(session.history).toHaveLength(8);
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
        fullName: 'Deepak',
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

  it('supports mail tools (find_company_contact, write_application_email, write_cover_letter, request_email_approval) with read-back confirmation and no send tool', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const approvalRepo = new ApprovalRepository(handle.db);
      const answerRepo = new AnswerBankRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();
      const policyGuard = new PolicyGuard();

      providerRepo.upsert({
        id: 'gemini',
        name: 'Gemini Stub',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        model: 'gemini-2.5-flash',
        priority: 0,
        enabled: true,
        localOnly: false,
        keySecretRef: 'provider_key:gemini',
        rpmLimit: 30,
        dailyLimit: 1000,
      });
      settingsRepo.set('provider_key:gemini', { ciphertext: vault.encrypt('test-key') });

      const job = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'mail-1',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        company: 'Acme AI',
        title: 'ML Engineer',
        location: 'Remote',
        remote: true,
        description: 'Send CV to jobs@acme.ai',
        dedupeHash: 'chat-mail-1',
      }).job;

      let observedTools: string[] = [];
      let call = 0;
      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async (params: { tools?: Array<{ function: { name: string } }> }) => {
                if (params.tools) {
                  observedTools = params.tools.map((t) => t.function.name);
                }
                call += 1;
                if (call === 1) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-find',
                              type: 'function',
                              function: {
                                name: 'find_company_contact',
                                arguments: JSON.stringify({ jobRef: 'Acme' }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                  };
                }
                if (call === 2) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-write',
                              type: 'function',
                              function: {
                                name: 'write_application_email',
                                arguments: JSON.stringify({
                                  jobRef: 'Acme',
                                  toEmail: 'jobs@acme.ai',
                                }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                  };
                }
                if (call === 3) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'tc-req',
                              type: 'function',
                              function: {
                                name: 'request_email_approval',
                                arguments: JSON.stringify({}),
                              },
                            },
                          ],
                        },
                      },
                    ],
                  };
                }
                return {
                  model: 'gemini-2.5-flash',
                  choices: [
                    {
                      message: {
                        content:
                          'Send this email to jobs@acme.ai with your ML resume? Reply yes to confirm.',
                      },
                    },
                  ],
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, fakeFactory);
      const decidedOutreach: Array<{ id: string; decision: string }> = [];

      const assistant = new ChatAssistant({
        llm,
        approvalRepo,
        jobRepo,
        profileRepo,
        answerRepo,
        settingsRepo,
        policyGuard,
        decideApproval: async () => {},
        triggerRun: async () => 'run-1',
        getStatusSummary: () => 'ok',
        findCompanyContact: async () => ({
          contacts: [],
          eligibleContacts: [
            {
              id: 'c-1',
              companyName: 'Acme AI',
              email: 'jobs@acme.ai',
              type: 'application_inbox',
              sourceUrl: job.url,
              sourceSnippet: 'Send CV to jobs@acme.ai',
              verifiedMx: 'mx_valid',
              roleBased: true,
              domainMatch: true,
              confidence: 'high',
              confidenceScore: 0.95,
              reason: 'Official inbox',
              status: 'active',
              foundAt: new Date().toISOString(),
              lastChecked: new Date().toISOString(),
            },
          ],
          confirmationRequiredContacts: [],
          recommendation: 'select_contact',
          message: 'Found 1 eligible contact.',
        }),
        writeApplicationEmail: async () => ({
          id: 'out-1',
          jobId: job.id,
          toEmail: 'jobs@acme.ai',
          templateId: null,
          kind: 'application',
          subject: 'ML Engineer Application',
          subjectOptions: ['ML Engineer Application'],
          body: 'Hi Hiring Team, applying for ML Engineer.',
          tone: 'concise',
          coverLetterText: '',
          attachments: [
            { kind: 'resume', filename: 'Ada_ML_Resume.pdf', filePath: '/tmp/resume.pdf' },
          ],
          factIds: [],
          companyFactIds: [],
          grounding: [],
          validationStatus: 'passed',
          violations: [],
          confirmedSensitiveContact: false,
          gmailDraftId: null,
          status: 'drafted',
          createdAt: new Date().toISOString(),
        }),
        requestEmailApproval: async ({ outreachId }) => ({
          outreach: {
            id: outreachId,
            jobId: job.id,
            toEmail: 'jobs@acme.ai',
            templateId: null,
            kind: 'application',
            subject: 'ML Engineer Application',
            subjectOptions: ['ML Engineer Application'],
            body: 'Hi Hiring Team, applying for ML Engineer.',
            tone: 'concise',
            coverLetterText: '',
            attachments: [
              { kind: 'resume', filename: 'Ada_ML_Resume.pdf', filePath: '/tmp/resume.pdf' },
            ],
            factIds: [],
            companyFactIds: [],
            grounding: [],
            validationStatus: 'passed',
            violations: [],
            confirmedSensitiveContact: false,
            gmailDraftId: null,
            status: 'pending_approval',
            createdAt: new Date().toISOString(),
          },
          readBackSummary: 'Send this email to jobs@acme.ai with Ada_ML_Resume.pdf?',
        }),
        decideOutreach: async (id, decision) => {
          decidedOutreach.push({ id, decision });
          return {
            id,
            jobId: job.id,
            toEmail: 'jobs@acme.ai',
            templateId: null,
            kind: 'application',
            subject: 'ML Engineer Application',
            subjectOptions: [],
            body: 'Hi',
            tone: 'concise',
            coverLetterText: '',
            attachments: [],
            factIds: [],
            companyFactIds: [],
            grounding: [],
            validationStatus: 'passed',
            violations: [],
            confirmedSensitiveContact: false,
            gmailDraftId: null,
            status: decision,
            createdAt: new Date().toISOString(),
          };
        },
      });

      assistant.recordShownJob(job.id, 'imessage:123');
      const promptReply = await assistant.handleMessage(
        'find contact and prepare application email for Acme',
        'imessage:123',
      );
      expect(observedTools).toContain('find_company_contact');
      expect(observedTools).toContain('write_application_email');
      expect(observedTools).toContain('write_cover_letter');
      expect(observedTools).toContain('request_email_approval');
      expect(observedTools.some((t) => /send/i.test(t))).toBe(false);
      expect(promptReply).toContain('jobs@acme.ai');
      expect(decidedOutreach).toHaveLength(0);

      const confirmReply = await assistant.handleMessage('yes', 'imessage:123');
      expect(confirmReply).toContain('Approved email to jobs@acme.ai');
      expect(decidedOutreach).toEqual([{ id: 'out-1', decision: 'approved' }]);
    } finally {
      handle.close();
    }
  });
});
