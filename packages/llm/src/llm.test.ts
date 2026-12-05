import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SecretsVault } from '@jobpilot/core';
import { ProviderRepository, SettingsRepository, createSqliteDatabase } from '@jobpilot/db';
import { LlmService, type ClientFactory } from './index.js';

describe('@jobpilot/llm', () => {
  it('fails over from primary 429 provider to secondary provider and tracks usage', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');

      providerRepo.upsert({
        id: 'groq',
        name: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'llama-3.3-70b-versatile',
        priority: 1,
        enabled: true,
        localOnly: false,
        keySecretRef: 'provider_key:groq',
        rpmLimit: 30,
        dailyLimit: 1000,
      });
      settingsRepo.set('provider_key:groq', { ciphertext: vault.encrypt('gsk_test') });

      providerRepo.upsert({
        id: 'ollama',
        name: 'Ollama (Local)',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.1:8b',
        priority: 2,
        enabled: true,
        localOnly: true,
        rpmLimit: 120,
        dailyLimit: 5000,
      });

      const fakeFactory: ClientFactory = (provider) =>
        ({
          chat: {
            completions: {
              create: async () => {
                if (provider.id === 'groq') {
                  const err = new Error('429 rate limited') as Error & { status: number };
                  err.status = 429;
                  throw err;
                }
                return {
                  model: provider.model,
                  choices: [{ message: { content: '{"score": 88}' } }],
                  usage: { total_tokens: 42 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, undefined, fakeFactory);
      const result = await llm.completeJson(
        { messages: [{ role: 'user', content: 'Score' }] },
        z.object({ score: z.number() }),
      );

      expect(result.providerId).toBe('ollama');
      expect(result.data).toEqual({ score: 88 });

      const day = new Date().toISOString().slice(0, 10);
      expect(providerRepo.getUsageForDay('groq', day)?.errors).toBe(1);
      expect(providerRepo.getUsageForDay('ollama', day)?.tokens).toBe(42);
    } finally {
      handle.close();
    }
  });

  it('repairs malformed JSON output via repair-retry', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');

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

      let calls = 0;
      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => {
                calls += 1;
                return {
                  model: 'llama3.1:8b',
                  choices: [
                    {
                      message: {
                        content: calls === 1 ? 'not json at all' : '{"ok": true}',
                      },
                    },
                  ],
                  usage: { total_tokens: 15 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, undefined, fakeFactory);
      const res = await llm.completeJson(
        { messages: [{ role: 'user', content: 'Return JSON' }] },
        z.object({ ok: z.boolean() }),
      );
      expect(calls).toBe(2);
      expect(res.data).toEqual({ ok: true });
    } finally {
      handle.close();
    }
  });
});
