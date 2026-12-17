import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ProfileFact, TailoredContent } from '@jobpilot/shared';
import { EventBus, SecretsVault } from '@jobpilot/core';
import {
  JobRepository,
  ProfileRepository,
  ProviderRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { LlmService, type ClientFactory } from '@jobpilot/llm';
import { EmbeddingService, FactRetriever } from '@jobpilot/rag';
import { TailorService, runEvalSuite, validateTailoredContent } from './index.js';

describe('@jobpilot/tailor', () => {
  const facts: ProfileFact[] = [
    {
      id: 'fact-exp-1',
      kind: 'experience',
      text: 'Senior Backend Engineer at Acme Systems (2021 - 2025): Reduced inference latency by 35% using TypeScript and PostgreSQL.',
      structured: { company: 'Acme Systems', title: 'Senior Backend Engineer' },
      sourceResumeId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'fact-skill-1',
      kind: 'skill',
      text: 'TypeScript, Node.js, PostgreSQL, Docker',
      structured: {},
      sourceResumeId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  it('accepts grounded tailored content and rejects fabricated employer/metrics/skills', () => {
    const validContent: TailoredContent = {
      headline: 'Backend Engineer',
      summary: [
        { text: 'Reduced inference latency by 35% using TypeScript.', factIds: ['fact-exp-1'] },
      ],
      skills: [{ text: 'TypeScript, Node.js, PostgreSQL', factIds: ['fact-skill-1'] }],
      experience: [
        {
          company: 'Acme Systems',
          title: 'Senior Backend Engineer',
          dates: '2021 - 2025',
          factId: 'fact-exp-1',
          bullets: [
            { text: 'Reduced inference latency by 35% with PostgreSQL.', factIds: ['fact-exp-1'] },
          ],
        },
      ],
      projects: [],
      education: [],
      coverLetterParagraphs: [
        {
          text: 'I am excited to bring my TypeScript experience to Beta Labs.',
          factIds: ['fact-skill-1'],
        },
      ],
    };

    const ok = validateTailoredContent(validContent, facts, {
      company: 'Beta Labs',
      title: 'Backend Engineer',
    });
    expect(ok.valid).toBe(true);

    const bad = validateTailoredContent(
      {
        ...validContent,
        skills: [{ text: 'TypeScript, Kubernetes, Rust', factIds: ['fact-skill-1'] }],
        summary: [{ text: 'Increased revenue by 99% at OpenAI.', factIds: ['fact-exp-1'] }],
      },
      facts,
    );
    expect(bad.valid).toBe(false);
    expect(bad.violations.some((v) => v.includes('99%'))).toBe(true);
    expect(bad.violations.some((v) => v.includes('Kubernetes'))).toBe(true);
  });

  it('regenerates up to N times and marks validation_status=failed if grounding keeps failing', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();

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

      const resume = profileRepo.createResume({
        roleTag: 'Backend',
        label: 'Base',
        filename: 'base.pdf',
        filePath: '/tmp/base.pdf',
      });
      const fact = profileRepo.createFact({
        kind: 'experience',
        text: 'Backend Engineer at Nova Corp (2022 - 2025): Built TypeScript services.',
        structured: { company: 'Nova Corp', title: 'Backend Engineer' },
        sourceResumeId: resume.id,
      });

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'stub',
        externalId: 'j1',
        url: 'https://example.com/1',
        company: 'Beta Labs',
        title: 'Backend Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build TypeScript services.',
        dedupeHash: 'tailor-test-1',
      });

      let attempts = 0;
      const badFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => {
                attempts += 1;
                return {
                  model: 'llama3.1:8b',
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          headline: 'Backend Engineer',
                          summary: [{ text: 'Managed 500 engineers at Meta.', factIds: [fact.id] }],
                          skills: [],
                          experience: [],
                          projects: [],
                          education: [],
                          coverLetterParagraphs: [],
                        }),
                      },
                    },
                  ],
                  usage: { total_tokens: 20 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, badFactory);
      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const factRetriever = new FactRetriever(profileRepo, embeddings);
      const tailor = new TailorService({
        jobRepo,
        llm,
        factRetriever,
        pdfsDir: '/tmp',
        eventBus,
        pdfRenderer: async (_html, out) => out,
      });

      const res = await tailor.tailorForJob({
        job,
        resume,
        profile: null,
        allFacts: [fact],
        maxAttempts: 2,
      });
      expect(attempts).toBe(2);
      expect(res.document.validationStatus).toBe('failed');
      expect(res.violations.length).toBeGreaterThan(0);
    } finally {
      handle.close();
    }
  });

  it('passes eval suite fixtures', async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const fixturePath = path.resolve(__dirname, '../../../fixtures/eval/eval-cases.json');
    const result = await runEvalSuite(fixturePath);
    expect(result.details.filter((d) => !d.ok)).toEqual([]);
    expect(result.failed).toBe(0);
    expect(result.passed).toBe(result.total);
  });

  it('generates a grounded cover letter with neutral company fallback and validates product claims', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const eventBus = new EventBus();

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
        kind: 'experience',
        text: 'Backend Engineer at Nova Corp (2022 - 2025): Built TypeScript APIs and reduced latency by 30%.',
        structured: { company: 'Nova Corp', title: 'Backend Engineer' },
      });

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'stub',
        externalId: 'cov-1',
        url: 'https://example.com/cov-1',
        company: 'Beta Labs',
        title: 'Backend Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build TypeScript APIs.',
        dedupeHash: 'tailor-cov-1',
      });

      const okFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => ({
                model: 'llama3.1:8b',
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        paragraphs: [
                          {
                            text: 'I am applying for the Backend Engineer role at Beta Labs based on my TypeScript API experience.',
                            factIds: [fact.id],
                            companyFactIds: [],
                          },
                          {
                            text: 'At Nova Corp, I reduced latency by 30% across TypeScript services.',
                            factIds: [fact.id],
                            companyFactIds: [],
                          },
                        ],
                      }),
                    },
                  },
                ],
                usage: { total_tokens: 40 },
              }),
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, eventBus, okFactory);
      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const factRetriever = new FactRetriever(profileRepo, embeddings);
      const tailor = new TailorService({
        jobRepo,
        llm,
        factRetriever,
        pdfsDir: '/tmp',
        eventBus,
        pdfRenderer: async (_html, out) => out,
      });

      const resume = profileRepo.createResume({
        roleTag: 'Backend',
        label: 'Base',
        filename: 'base.pdf',
        filePath: '/tmp/base.pdf',
      });
      const res = await tailor.generateCoverLetter({
        job,
        resume,
        profile: null,
        allFacts: [fact],
        tone: 'concise',
      });
      expect(res.validationStatus).toBe('passed');
      expect(res.document?.validationStatus).toBe('passed');
      expect(res.paragraphs).toHaveLength(2);
      expect(res.plainText).toContain('Dear Hiring Team');
    } finally {
      handle.close();
    }
  });
});
