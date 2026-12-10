import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EventBus, SecretsVault } from '@jobpilot/core';
import { ProviderRepository, SettingsRepository, createSqliteDatabase } from '@jobpilot/db';
import {
  LlmService,
  type ClientFactory,
  classifyLlmError,
  matchesNoProxy,
  redactSensitiveText,
  resolveEffectiveProxyUrl,
} from './index.js';
import { llmNetworkConfigSchema, validateProviderBaseUrl } from '@jobpilot/shared';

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

  it('executes structured function/tool calls cleanly across multi-turn loop', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');

      providerRepo.upsert({
        id: 'gemini',
        name: 'Gemini',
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

      let turn = 0;
      const fakeFactory: ClientFactory = () =>
        ({
          chat: {
            completions: {
              create: async () => {
                turn += 1;
                if (turn === 1) {
                  return {
                    model: 'gemini-2.5-flash',
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: 'call_1',
                              type: 'function',
                              function: {
                                name: 'decide_approvals',
                                arguments: JSON.stringify({ minScore: 85, decision: 'approved' }),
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
                  choices: [{ message: { content: 'Approved 2 jobs scoring above 85%.' } }],
                  usage: { total_tokens: 20 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      const llm = new LlmService(providerRepo, settingsRepo, vault, undefined, fakeFactory);
      const res = await llm.completeWithTools(
        {
          messages: [{ role: 'user', content: 'Apply to all jobs above 85%' }],
          tools: [
            {
              name: 'decide_approvals',
              description: 'Approve or skip jobs',
              parameters: { type: 'object', properties: { minScore: { type: 'number' } } },
            },
          ],
        },
        async (name, args) => ({ executed: name, args, count: 2 }),
      );

      expect(turn).toBe(2);
      expect(res.executedTools).toHaveLength(1);
      expect(res.executedTools[0]?.name).toBe('decide_approvals');
      expect(res.content).toContain('Approved 2 jobs');
    } finally {
      handle.close();
    }
  });

  it('classifies errors, redacts secrets, enforces baseUrl validation & proxy/NO_PROXY matching', () => {
    const fakeSecret = 'AIzaSyTestSecretKey9876543210abcdef';
    const rawErr = new Error('Connection error.', {
      cause: Object.assign(
        new Error(
          `request failed Authorization: Bearer ${fakeSecret} with https://user:pass@proxy.local:8080`,
        ),
        { code: 'ECONNRESET' },
      ),
    });

    const netCls = classifyLlmError(rawErr, {
      providerId: 'gemini',
      providerName: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      model: 'gemini-2.5-flash',
      elapsedMs: 320,
      secrets: [fakeSecret],
    });
    expect(netCls.category).toBe('network');
    expect(netCls.errorCode).toBe('ECONNRESET');
    expect(netCls.targetHost).toBe('generativelanguage.googleapis.com');
    expect(netCls.rawChain).toContain('ECONNRESET');
    expect(netCls.rawChain).not.toContain(fakeSecret);
    expect(netCls.rawChain).not.toContain('user:pass');
    expect(netCls.message).not.toContain(fakeSecret);
    expect(netCls.failoverAllowed).toBe(true);

    // Specific categories: TLS, DNS, Region, Auth, Bad base URL, 429, 5xx, Timeout
    const tlsErr = Object.assign(new Error('self signed cert'), {
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
    expect(
      classifyLlmError(tlsErr, {
        providerId: 'gemini',
        providerName: 'Google Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        elapsedMs: 50,
      }).category,
    ).toBe('tls');

    const regionErr = {
      status: 400,
      error: {
        message: 'User location is not supported for the API use.',
        status: 'FAILED_PRECONDITION',
      },
    };
    const regionCls = classifyLlmError(regionErr, {
      providerId: 'gemini',
      providerName: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      elapsedMs: 120,
    });
    expect(regionCls.category).toBe('region_unsupported');
    expect(regionCls.failoverAllowed).toBe(false);

    expect(
      classifyLlmError(
        { status: 404, error: { message: 'Not found' } },
        {
          providerId: 'gemini',
          providerName: 'Google Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          elapsedMs: 40,
        },
      ).category,
    ).toBe('bad_base_url');

    expect(
      classifyLlmError(
        { status: 429, error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } },
        {
          providerId: 'gemini',
          providerName: 'Google Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          elapsedMs: 90,
        },
      ).category,
    ).toBe('quota');

    expect(
      redactSensitiveText(`key=${fakeSecret}&other=1 gsk_abcdefghijklmnop`, [fakeSecret]),
    ).not.toContain(fakeSecret);
    expect(redactSensitiveText('Authorization: Bearer sk-abc1234567890xyz')).not.toContain(
      'sk-abc1234567890xyz',
    );

    // Base URL validation for Gemini trailing slash & scheme
    expect(
      validateProviderBaseUrl('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai/')
        .ok,
    ).toBe(true);
    expect(
      validateProviderBaseUrl('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai')
        .ok,
    ).toBe(false);
    expect(validateProviderBaseUrl('gemini', 'ftp://generativelanguage.googleapis.com/').ok).toBe(
      false,
    );

    // NO_PROXY rules
    expect(matchesNoProxy('localhost', '11434', 'localhost,127.0.0.1,.internal.corp')).toBe(true);
    expect(matchesNoProxy('api.internal.corp', '443', '.internal.corp')).toBe(true);
    expect(matchesNoProxy('generativelanguage.googleapis.com', '443', '.internal.corp')).toBe(
      false,
    );
    const netCfg = llmNetworkConfigSchema.parse({
      proxyUrl: 'http://127.0.0.1:8888',
      noProxy: 'localhost,127.0.0.1',
    });
    expect(
      resolveEffectiveProxyUrl('https://generativelanguage.googleapis.com/v1beta/openai/', netCfg)
        .proxyUrl,
    ).toBe('http://127.0.0.1:8888');
    expect(resolveEffectiveProxyUrl('http://127.0.0.1:11434/v1', netCfg).bypassedByNoProxy).toBe(
      true,
    );
  });

  it('halts on 400/auth without silent failover and cools down failing providers on transient errors', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const bus = new EventBus();
      const alerts: Array<{ providerId: string; category?: string; message: string }> = [];
      bus.subscribe((e) => {
        if (e.type === 'provider.alert') {
          alerts.push({ providerId: e.providerId, category: e.category, message: e.message });
        }
      });

      const primarySecret = 'AIzaSyPrimarySecretDoNotLog999';
      providerRepo.upsert({
        id: 'gemini',
        name: 'Google Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        model: 'gemini-2.5-flash',
        priority: 0,
        enabled: true,
        localOnly: false,
        keySecretRef: 'provider_key:gemini',
        rpmLimit: 30,
        dailyLimit: 1000,
      });
      settingsRepo.set('provider_key:gemini', { ciphertext: vault.encrypt(primarySecret) });

      providerRepo.upsert({
        id: 'ollama',
        name: 'Ollama (Local)',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.1:8b',
        priority: 1,
        enabled: true,
        localOnly: true,
        rpmLimit: 120,
        dailyLimit: 5000,
      });

      let geminiCalls = 0;
      let ollamaCalls = 0;
      let mode: '401' | '400' | '503' | 'ok' = '401';

      const fakeFactory: ClientFactory = (p) =>
        ({
          chat: {
            completions: {
              create: async () => {
                if (p.id === 'gemini') {
                  geminiCalls += 1;
                  if (mode === 'ok') {
                    return {
                      model: p.model,
                      choices: [{ message: { content: 'gemini recovered ok' } }],
                      usage: { total_tokens: 10 },
                    };
                  }
                  if (mode === '401') {
                    throw { status: 401, error: { message: `Invalid key ${primarySecret}` } };
                  }
                  if (mode === '400') {
                    throw { status: 400, error: { message: 'Invalid temperature parameter' } };
                  }
                  throw { status: 503, error: { message: 'Upstream unavailable' } };
                }
                ollamaCalls += 1;
                return {
                  model: p.model,
                  choices: [{ message: { content: 'fallback ok' } }],
                  usage: { total_tokens: 10 },
                };
              },
            },
          },
        }) as unknown as ReturnType<ClientFactory>;

      let fakeNow = 1_700_000_000_000;
      const llm = new LlmService(providerRepo, settingsRepo, vault, bus, fakeFactory, {
        nowFn: () => fakeNow,
        retrySleepFn: async () => Promise.resolve(),
      });

      // 401 must NOT silently fail over to Ollama; must also redact primarySecret everywhere
      await expect(llm.complete({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(
        /auth/i,
      );
      expect(ollamaCalls).toBe(0);
      expect(alerts.some((a) => a.category === 'auth')).toBe(true);
      expect(JSON.stringify(alerts)).not.toContain(primarySecret);
      expect(JSON.stringify(llm.getHealthStates())).not.toContain(primarySecret);

      // 400 bad_request must NOT silently fail over either
      mode = '400';
      await expect(llm.complete({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(
        /bad_request/i,
      );
      expect(ollamaCalls).toBe(0);

      // 503 transient fails over to Ollama AND puts Gemini in cooldown
      mode = '503';
      geminiCalls = 0;
      const res1 = await llm.complete({ messages: [{ role: 'user', content: 'hi' }] });
      expect(res1.providerId).toBe('ollama');
      expect(geminiCalls).toBe(3); // 1 try + 2 transient retries before failover
      expect(llm.getHealthStates().gemini?.status).toBe('cooldown');

      // Second call within cooldown skips Gemini cleanly without retrying it when Ollama is available
      geminiCalls = 0;
      fakeNow += 5_000;
      const res2 = await llm.complete({ messages: [{ role: 'user', content: 'hi again' }] });
      expect(res2.providerId).toBe('ollama');
      expect(geminiCalls).toBe(0);

      // Single-provider setup (Ollama disabled): does NOT self-lock on transient cooldown and retries cleanly
      providerRepo.upsert({
        id: 'ollama',
        name: 'Ollama (Local)',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.1:8b',
        priority: 2,
        enabled: false,
        localOnly: true,
        rpmLimit: 120,
        dailyLimit: 5000,
      });
      mode = 'ok';
      geminiCalls = 0;
      const singleRes = await llm.complete({ messages: [{ role: 'user', content: 'recovered?' }] });
      expect(singleRes.providerId).toBe('gemini');
      expect(geminiCalls).toBe(1);
    } finally {
      handle.close();
    }
  });

  it('exercises mock OpenAI server across reset, timeout, 401/403/404/429/5xx, DNS fail, and proxy/NO_PROXY routing', async () => {
    let scenario: 'ok' | 'reset' | 'slow' | '401' | '403_region' | '404' | '429' | '503' = 'ok';
    let lastAuthHeader = '';
    let directHits = 0;

    const targetServer = http.createServer((req, res) => {
      directHits += 1;
      lastAuthHeader = String(req.headers.authorization ?? '');
      if (scenario === 'reset') {
        req.socket.destroy();
        return;
      }
      if (req.url?.endsWith('/models')) {
        if (scenario === '401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-flash-1' }] }));
        return;
      }
      if (scenario === 'slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'mock-flash-1',
                choices: [{ message: { content: 'late' } }],
              }),
            );
          }
        }, 3_500);
        return;
      }
      if (scenario === '401') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'API_KEY_INVALID' } }));
        return;
      }
      if (scenario === '403_region') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'User location is not supported for the API use.',
              status: 'FAILED_PRECONDITION',
            },
          }),
        );
        return;
      }
      if (scenario === '404') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Route not found' } }));
        return;
      }
      if (scenario === '429') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }),
        );
        return;
      }
      if (scenario === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Backend unavailable' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'cmpl-1',
          model: 'mock-flash-1',
          choices: [{ message: { content: 'OK' } }],
          usage: { total_tokens: 12 },
        }),
      );
    });

    let proxyHits = 0;
    const proxyServer = http.createServer((req, res) => {
      proxyHits += 1;
      const targetUrl = new URL(req.url!);
      const fwd = http.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port,
          path: targetUrl.pathname + targetUrl.search,
          method: req.method,
          headers: req.headers,
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 200, upstream.headers);
          upstream.pipe(res);
        },
      );
      req.pipe(fwd);
    });
    proxyServer.on('connect', (req, clientSocket, head) => {
      proxyHits += 1;
      const [destHost, destPortStr] = (req.url ?? '').split(':');
      const serverSocket = net.connect(Number(destPortStr) || 80, destHost || '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length > 0) serverSocket.write(head);
        serverSocket.pipe(clientSocket);
        clientSocket.pipe(serverSocket);
      });
      serverSocket.on('error', () => clientSocket.destroy());
    });

    await new Promise<void>((r) => targetServer.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', r));
    const tPort = (targetServer.address() as { port: number }).port;
    const pPort = (proxyServer.address() as { port: number }).port;

    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const bus = new EventBus();
      const apiKey = 'AIzaMockKeyDoNotLeakInAnyLog1234';

      providerRepo.upsert({
        id: 'gemini',
        name: 'Google Gemini',
        baseUrl: `http://127.0.0.1:${tPort}/v1beta/openai/`,
        model: 'mock-flash-1',
        priority: 0,
        enabled: true,
        localOnly: false,
        keySecretRef: 'provider_key:gemini',
        rpmLimit: 60,
        dailyLimit: 1000,
      });
      settingsRepo.set('provider_key:gemini', { ciphertext: vault.encrypt(apiKey) });

      const llm = new LlmService(providerRepo, settingsRepo, vault, bus, undefined, {
        retrySleepFn: async () => Promise.resolve(),
      });
      llm.saveNetworkConfig({
        proxyUrl: null,
        noProxy: null,
        preferIpv4: true,
        connectTimeoutMs: 2000,
        totalTimeoutMs: 2000,
      });

      // OK diagnostic check verifies Bearer auth header + models + completion
      const diagOk = await llm.testProvider('gemini');
      expect(diagOk.ok).toBe(true);
      expect(diagOk.availableModels).toContain('mock-flash-1');
      expect(lastAuthHeader).toBe(`Bearer ${apiKey}`);

      // Connection reset -> network (ECONNRESET)
      scenario = 'reset';
      const diagReset = await llm.testProvider('gemini');
      expect(diagReset.ok).toBe(false);
      expect(diagReset.category).toBe('network');

      // Timeout / slow response -> timeout
      scenario = 'slow';
      const diagSlow = await llm.testProvider('gemini');
      expect(diagSlow.ok).toBe(false);
      expect(diagSlow.category).toBe('timeout');

      // 401 -> auth
      scenario = '401';
      const diag401 = await llm.testProvider('gemini');
      expect(diag401.category).toBe('auth');
      expect(diag401.statusCode).toBe(401);

      // 403 location unsupported -> region_unsupported
      scenario = '403_region';
      const diagRegion = await llm.testProvider('gemini');
      expect(diagRegion.category).toBe('region_unsupported');
      expect(diagRegion.statusCode).toBe(403);

      // 404 -> bad_base_url
      scenario = '404';
      const diag404 = await llm.testProvider('gemini');
      expect(diag404.category).toBe('bad_base_url');
      expect(diag404.statusCode).toBe(404);

      // 429 -> quota
      scenario = '429';
      const diag429 = await llm.testProvider('gemini');
      expect(diag429.category).toBe('quota');
      expect(diag429.statusCode).toBe(429);

      // 503 -> server
      scenario = '503';
      const diag503 = await llm.testProvider('gemini');
      expect(diag503.category).toBe('server');
      expect(diag503.statusCode).toBe(503);

      // Unresolvable DNS host -> dns
      providerRepo.upsert({
        id: 'dns-bad',
        name: 'Bad DNS',
        baseUrl: 'https://nonexistent.invalid.jobpilot.test/v1',
        model: 'm',
        priority: 1,
        enabled: true,
        localOnly: false,
        keySecretRef: 'provider_key:gemini',
        rpmLimit: 30,
        dailyLimit: 1000,
      });
      const diagDns = await llm.testProvider('dns-bad');
      expect(diagDns.ok).toBe(false);
      expect(diagDns.category).toBe('dns');

      // Proxy routing + NO_PROXY override
      scenario = 'ok';
      const hitsBeforeProxy = directHits;
      llm.saveNetworkConfig({
        proxyUrl: `http://127.0.0.1:${pPort}`,
        noProxy: null,
        preferIpv4: true,
        connectTimeoutMs: 2000,
        totalTimeoutMs: 2000,
      });
      const viaProxy = await llm.complete({
        providerId: 'gemini',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(viaProxy.content).toBe('OK');
      expect(proxyHits).toBe(1);
      expect(directHits).toBeGreaterThan(hitsBeforeProxy);

      // Now add 127.0.0.1 to noProxy -> requests bypass proxyServer completely
      const proxyHitsBeforeBypass = proxyHits;
      llm.saveNetworkConfig({
        proxyUrl: `http://127.0.0.1:${pPort}`,
        noProxy: '127.0.0.1',
        preferIpv4: true,
        connectTimeoutMs: 2000,
        totalTimeoutMs: 2000,
      });
      const bypassed = await llm.complete({
        providerId: 'gemini',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(bypassed.content).toBe('OK');
      expect(proxyHits).toBe(proxyHitsBeforeBypass);
    } finally {
      handle.close();
      await Promise.all([
        new Promise<void>((r) => targetServer.close(() => r())),
        new Promise<void>((r) => proxyServer.close(() => r())),
      ]);
    }
  }, 30_000);
});
