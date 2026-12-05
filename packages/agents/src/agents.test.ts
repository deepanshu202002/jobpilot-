import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus, PolicyGuard, RunLock, SecretsVault } from '@jobpilot/core';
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
import { PiAgentRuntime, PipelineOrchestrator } from './index.js';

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
                        score: 86,
                        reasons: ['Strong TypeScript and AI agents background'],
                        hardMismatches: [],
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
          minSalary: null,
          salaryCurrency: 'USD',
          dealBreakers: [],
          workAuthorization: '',
          scoreThreshold: 70,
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
            description: 'Build production AI agents and TypeScript services with RAG.',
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
      expect(jobRepo.list().items[0]?.latestScore?.score).toBe(86);
    } finally {
      handle.close();
    }
  });
});
