import OpenAI from 'openai';
import type { z } from 'zod';
import {
  ExternalServiceError,
  type LlmErrorCategory,
  type LlmNetworkConfig,
  type ProviderConfig,
  type ProviderHealth,
  RateLimitError,
  ValidationError,
} from '@jobpilot/shared';
import type { EventBus, SecretsVault } from '@jobpilot/core';
import type { ProviderRepository, SettingsRepository } from '@jobpilot/db';
import {
  type ProviderDiagnosticResult,
  type StageCheckResult,
  runProviderDiagnostics,
} from './diagnostics.js';
import { type ClassifiedLlmError, classifyLlmError, redactSensitiveText } from './errors.js';
import { createUndiciTransport, resolveLlmNetworkConfig } from './network.js';
import { ProviderRateLimiter } from './rate-limiter.js';
import { resolveProviderApiKey } from './registry.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmCompletionOptions {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  localOnlyMode?: boolean;
  providerId?: string;
  jsonMode?: boolean;
}

export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type LlmToolExecutor = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export interface LlmToolResult {
  content: string;
  model: string;
  providerId: string;
  tokensUsed: number;
  executedTools: Array<{ name: string; args: Record<string, unknown>; result: unknown }>;
}

export interface LlmCompletionResult {
  content: string;
  model: string;
  providerId: string;
  tokensUsed: number;
}

export interface ProviderTestResult {
  ok: boolean;
  providerId: string;
  providerName?: string;
  model: string;
  category?: LlmErrorCategory | null;
  statusCode?: number | null;
  latencyMs: number;
  targetHost?: string;
  proxyUsed?: string | null;
  message: string;
  fixHint?: string;
  availableModels?: string[];
  stages?: {
    urlValidation: StageCheckResult;
    dns: StageCheckResult;
    tcp: StageCheckResult;
    tls: StageCheckResult;
    authRequest: StageCheckResult;
  };
}

export type ClientFactory = (provider: ProviderConfig, apiKey: string) => OpenAI;

const HEALTH_SETTINGS_KEY = 'llm_provider_health';
const NETWORK_SETTINGS_KEY = 'llm_network_config';
const MAX_TRANSIENT_RETRIES = 2;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function extractJsonText(raw: string): string {
  const trimmed = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');
  let start = -1;
  if (firstBrace >= 0 && firstBracket >= 0) {
    start = Math.min(firstBrace, firstBracket);
  } else {
    start = Math.max(firstBrace, firstBracket);
  }
  if (start > 0) {
    const endBrace = trimmed.lastIndexOf('}');
    const endBracket = trimmed.lastIndexOf(']');
    const end = Math.max(endBrace, endBracket);
    if (end > start) {
      return trimmed.slice(start, end + 1);
    }
  }
  return trimmed;
}

async function backoffJitterMs(attemptIndex: number): Promise<void> {
  const base = 800 * Math.pow(2, attemptIndex);
  const jitter = Math.floor(Math.random() * 250);
  await new Promise((resolve) => setTimeout(resolve, base + jitter));
}

export class LlmService {
  private readonly rateLimiter = new ProviderRateLimiter();
  private readonly customClientFactory?: ClientFactory;
  private readonly nowFn: () => number;
  private readonly retrySleepFn: (attemptIndex: number) => Promise<void>;

  constructor(
    private readonly providerRepo: ProviderRepository,
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
    private readonly eventBus?: EventBus,
    clientFactory?: ClientFactory,
    options?: {
      nowFn?: () => number;
      retrySleepFn?: (attemptIndex: number) => Promise<void>;
    },
  ) {
    this.customClientFactory = clientFactory;
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.retrySleepFn = options?.retrySleepFn ?? backoffJitterMs;
  }

  getNetworkConfig(): LlmNetworkConfig {
    return resolveLlmNetworkConfig(this.settingsRepo);
  }

  saveNetworkConfig(cfg: LlmNetworkConfig): LlmNetworkConfig {
    this.settingsRepo.set(NETWORK_SETTINGS_KEY, cfg);
    return resolveLlmNetworkConfig(this.settingsRepo);
  }

  getHealthStates(): Record<string, ProviderHealth> {
    return this.settingsRepo.get<Record<string, ProviderHealth>>(HEALTH_SETTINGS_KEY) ?? {};
  }

  private saveHealthState(providerId: string, state: ProviderHealth): void {
    const all = this.getHealthStates();
    all[providerId] = state;
    this.settingsRepo.set(HEALTH_SETTINGS_KEY, all);
  }

  clearProviderCooldown(providerId: string): void {
    const all = this.getHealthStates();
    const existing = all[providerId];
    if (existing) {
      all[providerId] = {
        ...existing,
        cooldownUntil: null,
        consecutiveFailures: 0,
        status: existing.lastSuccessAt ? 'healthy' : 'unknown',
      };
      this.settingsRepo.set(HEALTH_SETTINGS_KEY, all);
    }
  }

  private isInCooldown(providerId: string): {
    coolingDown: boolean;
    untilIso: string | null;
    health?: ProviderHealth;
  } {
    const health = this.getHealthStates()[providerId];
    if (!health?.cooldownUntil) return { coolingDown: false, untilIso: null, health };
    const untilMs = Date.parse(health.cooldownUntil);
    if (!Number.isNaN(untilMs) && this.nowFn() < untilMs) {
      return { coolingDown: true, untilIso: health.cooldownUntil, health };
    }
    return { coolingDown: false, untilIso: null, health };
  }

  private recordProviderSuccess(provider: ProviderConfig, latencyMs: number): void {
    const prev = this.getHealthStates()[provider.id];
    const next: ProviderHealth = {
      providerId: provider.id,
      status: 'healthy',
      lastErrorCategory: null,
      lastErrorMessage: null,
      lastFixHint: null,
      consecutiveFailures: 0,
      cooldownUntil: null,
      lastSuccessAt: new Date(this.nowFn()).toISOString(),
      lastFailureAt: prev?.lastFailureAt ?? null,
      lastLatencyMs: latencyMs,
    };
    this.saveHealthState(provider.id, next);
  }

  private recordProviderFailure(
    provider: ProviderConfig,
    classified: ClassifiedLlmError,
    emitAlert = true,
  ): ProviderHealth {
    const prev = this.getHealthStates()[provider.id];
    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
    let cooldownUntil: string | null = null;
    if (classified.shouldCoolDown) {
      const cooldownMs = Math.min(15 * 60_000, 30_000 * Math.pow(2, consecutiveFailures - 1));
      cooldownUntil = new Date(this.nowFn() + cooldownMs).toISOString();
    }

    const nextStatus: ProviderHealth['status'] = !classified.failoverAllowed
      ? 'misconfigured'
      : cooldownUntil
        ? 'cooldown'
        : 'degraded';

    const next: ProviderHealth = {
      providerId: provider.id,
      status: nextStatus,
      lastErrorCategory: classified.category,
      lastErrorMessage: redactSensitiveText(classified.message),
      lastFixHint: redactSensitiveText(classified.fixHint),
      consecutiveFailures,
      cooldownUntil,
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      lastFailureAt: new Date(this.nowFn()).toISOString(),
      lastLatencyMs: classified.elapsedMs,
    };
    this.saveHealthState(provider.id, next);

    if (emitAlert) {
      const actionNote = classified.failoverAllowed
        ? 'trying next healthy failover if available.'
        : 'config/auth error — fix configuration before continuing.';
      this.eventBus?.emit({
        type: 'provider.alert',
        ts: new Date(this.nowFn()).toISOString(),
        providerId: provider.id,
        category: classified.category,
        cooldownUntil,
        fixHint: classified.fixHint,
        message: `Provider ${provider.name} failed (${classified.message}); ${actionNote}`,
      });
    }
    return next;
  }

  private async withProviderClient<T>(
    provider: ProviderConfig,
    apiKey: string,
    fn: (client: OpenAI, proxyUrl: string | null) => Promise<T>,
  ): Promise<T> {
    if (this.customClientFactory) {
      return fn(this.customClientFactory(provider, apiKey), null);
    }
    const networkCfg = this.getNetworkConfig();
    const totalTimeoutMs = provider.localOnly
      ? Math.max(networkCfg.totalTimeoutMs, 300_000)
      : networkCfg.totalTimeoutMs;
    const transport = createUndiciTransport(provider.baseUrl, networkCfg, totalTimeoutMs);
    const headers: Record<string, string> = {};
    if (provider.id === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/jobpilot/jobpilot';
      headers['X-Title'] = 'jobpilot';
    }
    try {
      const client = new OpenAI({
        baseURL: provider.baseUrl,
        apiKey,
        timeout: totalTimeoutMs,
        maxRetries: 0,
        defaultHeaders: headers,
        fetch: transport.fetch,
      });
      return await fn(client, transport.proxyUrl);
    } finally {
      await transport.close();
    }
  }

  async complete(options: LlmCompletionOptions): Promise<LlmCompletionResult> {
    const allProviders = this.providerRepo.list();
    let candidates = allProviders.filter((p) => p.enabled);

    if (options.providerId) {
      candidates = candidates.filter((p) => p.id === options.providerId);
    }
    if (options.localOnlyMode) {
      candidates = candidates.filter((p) => p.localOnly);
    }

    if (candidates.length === 0) {
      throw new ExternalServiceError(
        options.localOnlyMode
          ? 'No enabled local-only providers configured (enable Ollama or disable local-only mode)'
          : 'No enabled LLM providers configured',
      );
    }

    const day = todayKey();
    const errors: Array<{
      providerId: string;
      category: LlmErrorCategory;
      message: string;
      fixHint?: string;
    }> = [];

    for (const provider of candidates) {
      // Skip providers in active cooldown ONLY when another enabled candidate is healthy/ready,
      // so single-provider setups do not lock themselves out after one transient 503.
      const hasAlternativeCandidate = candidates.some(
        (c) => c.id !== provider.id && !this.isInCooldown(c.id).coolingDown,
      );
      if (!options.providerId && hasAlternativeCandidate) {
        const cd = this.isInCooldown(provider.id);
        if (cd.coolingDown) {
          errors.push({
            providerId: provider.id,
            category: cd.health?.lastErrorCategory ?? 'network',
            message: `Skipped ${provider.name} (in cooldown until ${cd.untilIso} after ${cd.health?.lastErrorCategory ?? 'failure'}: ${cd.health?.lastErrorMessage ?? ''})`,
            fixHint: cd.health?.lastFixHint ?? undefined,
          });
          continue;
        }
      }

      const usage = this.providerRepo.getUsageForDay(provider.id, day);
      if (usage && usage.requests >= provider.dailyLimit) {
        errors.push({
          providerId: provider.id,
          category: 'quota',
          message: `Daily request limit reached (${usage.requests}/${provider.dailyLimit})`,
        });
        continue;
      }
      if (!this.rateLimiter.canProceed(provider.id, provider.rpmLimit)) {
        errors.push({
          providerId: provider.id,
          category: 'quota',
          message: `RPM limit reached (${provider.rpmLimit}/min)`,
        });
        continue;
      }

      const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
      if (!apiKey) {
        errors.push({
          providerId: provider.id,
          category: 'auth',
          message: `API key not configured for ${provider.name}`,
          fixHint: `Configure API key for ${provider.name} in Settings or .env.`,
        });
        continue;
      }

      let lastClassified: ClassifiedLlmError | null = null;
      let usedProxy: string | null = null;

      for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
        this.rateLimiter.record(provider.id);
        const tStart = this.nowFn();
        try {
          const response = await this.withProviderClient(
            provider,
            apiKey,
            async (client, proxyUrl) => {
              usedProxy = proxyUrl;
              return client.chat.completions
                .create({
                  model: provider.model,
                  messages: options.messages,
                  temperature: options.temperature ?? 0.2,
                  ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
                  ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
                })
                .catch(async (err) => {
                  if (
                    options.jsonMode &&
                    /response_format/i.test(err instanceof Error ? err.message : '')
                  ) {
                    return client.chat.completions.create({
                      model: provider.model,
                      messages: options.messages,
                      temperature: options.temperature ?? 0.2,
                      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
                    });
                  }
                  throw err;
                });
            },
          );

          const latencyMs = Math.max(0, this.nowFn() - tStart);
          const content = response.choices[0]?.message?.content ?? '';
          const tokensUsed = response.usage?.total_tokens ?? 0;

          this.providerRepo.incrementUsage(provider.id, day, {
            requests: 1,
            tokens: tokensUsed,
          });
          this.recordProviderSuccess(provider, latencyMs);

          return {
            content,
            model: response.model || provider.model,
            providerId: provider.id,
            tokensUsed,
          };
        } catch (err) {
          const elapsedMs = Math.max(0, this.nowFn() - tStart);
          const classified = classifyLlmError(err, {
            providerId: provider.id,
            providerName: provider.name,
            baseUrl: provider.baseUrl,
            model: provider.model,
            elapsedMs,
            secrets: [apiKey],
            proxyUrl: usedProxy,
          });
          lastClassified = classified;

          if (classified.retryable && attempt < MAX_TRANSIENT_RETRIES) {
            await this.retrySleepFn(attempt);
            continue;
          }
          break;
        }
      }

      if (lastClassified) {
        this.providerRepo.incrementUsage(provider.id, day, { requests: 1, errors: 1 });
        this.recordProviderFailure(provider, lastClassified, true);
        errors.push({
          providerId: provider.id,
          category: lastClassified.category,
          message: lastClassified.rawChain,
          fixHint: lastClassified.fixHint,
        });

        // Do not silently fail over on 400 or auth/config errors without notifying & halting loudly
        if (!lastClassified.failoverAllowed) {
          throw new ExternalServiceError(
            `Provider ${provider.name} failed (${lastClassified.category}): ${lastClassified.message}. Fix: ${lastClassified.fixHint}`,
            { category: lastClassified.category, errors },
          );
        }
      }
    }

    const allRateLimit =
      errors.length > 0 && errors.every((e) => e.category === 'quota' || /limit/i.test(e.message));
    if (allRateLimit) {
      throw new RateLimitError('All configured LLM providers hit rate/daily limits', { errors });
    }
    const summary = errors
      .map((e) => `${e.providerId}[${e.category}]: ${e.fixHint ?? e.message}`)
      .join(' | ');
    throw new ExternalServiceError(`All LLM providers failed (${summary})`, { errors });
  }

  async completeJson<TSchema extends z.ZodTypeAny>(
    options: LlmCompletionOptions,
    schema: TSchema,
    maxRepairAttempts = 2,
  ): Promise<{ data: z.output<TSchema>; model: string; providerId: string; tokensUsed: number }> {
    let totalTokens = 0;
    let lastRaw = '';
    let lastErr = '';
    let currentMessages = [...options.messages];

    for (let attempt = 0; attempt <= maxRepairAttempts; attempt++) {
      const res = await this.complete({
        ...options,
        jsonMode: true,
        messages: currentMessages,
      });
      totalTokens += res.tokensUsed;
      lastRaw = res.content;

      try {
        const parsedJson = JSON.parse(extractJsonText(res.content)) as unknown;
        const validated = schema.safeParse(parsedJson);
        if (validated.success) {
          return {
            data: validated.data as z.output<TSchema>,
            model: res.model,
            providerId: res.providerId,
            tokensUsed: totalTokens,
          };
        }
        lastErr = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      } catch (err) {
        lastErr = err instanceof Error ? err.message : 'Invalid JSON syntax';
      }

      if (attempt < maxRepairAttempts) {
        currentMessages = [
          ...options.messages,
          { role: 'assistant', content: lastRaw },
          {
            role: 'user',
            content: `Your previous response was not valid JSON matching the required schema (${lastErr}). Return ONLY valid JSON with no markdown or commentary.`,
          },
        ];
      }
    }

    throw new ValidationError(`LLM failed to produce valid structured JSON: ${lastErr}`, {
      lastRaw: lastRaw.slice(0, 500),
    });
  }

  async completeWithTools(
    options: Omit<LlmCompletionOptions, 'jsonMode'> & {
      tools: LlmToolDefinition[];
      maxTurns?: number;
    },
    executeTool: LlmToolExecutor,
  ): Promise<LlmToolResult> {
    const allProviders = this.providerRepo.list();
    let candidates = allProviders.filter((p) => p.enabled);
    if (options.providerId) {
      candidates = candidates.filter((p) => p.id === options.providerId);
    }
    if (options.localOnlyMode) {
      candidates = candidates.filter((p) => p.localOnly);
    }
    if (candidates.length === 0) {
      throw new ExternalServiceError(
        options.localOnlyMode
          ? 'No enabled local-only providers configured (enable Ollama or disable local-only mode)'
          : 'No enabled LLM providers configured',
      );
    }

    const day = todayKey();
    const errors: Array<{ providerId: string; category: LlmErrorCategory; message: string }> = [];
    const maxTurns = options.maxTurns ?? 5;

    for (const provider of candidates) {
      if (!options.providerId && this.isInCooldown(provider.id).coolingDown) {
        continue;
      }
      const usage = this.providerRepo.getUsageForDay(provider.id, day);
      if (usage && usage.requests >= provider.dailyLimit) continue;
      if (!this.rateLimiter.canProceed(provider.id, provider.rpmLimit)) continue;
      const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
      if (!apiKey) continue;

      const tStart = this.nowFn();
      let usedProxy: string | null = null;
      try {
        return await this.withProviderClient(provider, apiKey, async (client, proxyUrl) => {
          usedProxy = proxyUrl;
          type OpenAiMsg = OpenAI.Chat.Completions.ChatCompletionMessageParam;
          const convo: OpenAiMsg[] = options.messages.map((m) => ({
            role: m.role,
            content: m.content,
          }));
          const toolsParam: OpenAI.Chat.Completions.ChatCompletionTool[] = options.tools.map(
            (t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            }),
          );

          const executedTools: LlmToolResult['executedTools'] = [];
          let totalTokens = 0;
          let finalModel = provider.model;

          for (let turn = 0; turn < maxTurns; turn++) {
            this.rateLimiter.record(provider.id);
            const response = await client.chat.completions.create({
              model: provider.model,
              messages: convo,
              tools: toolsParam,
              tool_choice: 'auto',
              temperature: options.temperature ?? 0.2,
              ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
            });
            totalTokens += response.usage?.total_tokens ?? 0;
            finalModel = response.model || provider.model;
            this.providerRepo.incrementUsage(provider.id, day, {
              requests: 1,
              tokens: response.usage?.total_tokens ?? 0,
            });

            const msg = response.choices[0]?.message;
            const toolCalls = msg?.tool_calls ?? [];
            if (toolCalls.length === 0) {
              this.recordProviderSuccess(provider, Math.max(0, this.nowFn() - tStart));
              return {
                content: msg?.content ?? '',
                model: finalModel,
                providerId: provider.id,
                tokensUsed: totalTokens,
                executedTools,
              };
            }

            convo.push({
              role: 'assistant',
              content: msg?.content ?? null,
              tool_calls: toolCalls,
            });

            for (const call of toolCalls) {
              const fnName = call.function?.name ?? 'unknown';
              let parsedArgs: Record<string, unknown> = {};
              try {
                parsedArgs = JSON.parse(call.function?.arguments || '{}') as Record<
                  string,
                  unknown
                >;
              } catch {
                parsedArgs = {};
              }
              let toolOutput: unknown;
              try {
                toolOutput = await executeTool(fnName, parsedArgs);
              } catch (toolErr) {
                toolOutput = {
                  error: toolErr instanceof Error ? toolErr.message : String(toolErr),
                };
              }
              executedTools.push({ name: fnName, args: parsedArgs, result: toolOutput });
              convo.push({
                role: 'tool',
                tool_call_id: call.id,
                content: JSON.stringify(toolOutput),
              });
            }
          }

          const finalResp = await client.chat.completions.create({
            model: provider.model,
            messages: convo,
            temperature: options.temperature ?? 0.2,
            ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
          });
          totalTokens += finalResp.usage?.total_tokens ?? 0;
          this.recordProviderSuccess(provider, Math.max(0, this.nowFn() - tStart));
          return {
            content: finalResp.choices[0]?.message?.content ?? '',
            model: finalResp.model || finalModel,
            providerId: provider.id,
            tokensUsed: totalTokens,
            executedTools,
          };
        });
      } catch (err) {
        this.providerRepo.incrementUsage(provider.id, day, { requests: 1, errors: 1 });
        const classified = classifyLlmError(err, {
          providerId: provider.id,
          providerName: provider.name,
          baseUrl: provider.baseUrl,
          model: provider.model,
          elapsedMs: Math.max(0, this.nowFn() - tStart),
          secrets: [apiKey],
          proxyUrl: usedProxy,
        });
        this.recordProviderFailure(provider, classified, true);
        errors.push({
          providerId: provider.id,
          category: classified.category,
          message: classified.rawChain,
        });
        if (!classified.failoverAllowed) {
          throw new ExternalServiceError(
            `Provider ${provider.name} failed (${classified.category}): ${classified.message}. Fix: ${classified.fixHint}`,
            { category: classified.category, errors },
          );
        }
      }
    }

    throw new ExternalServiceError('All LLM providers failed during tool calling', { errors });
  }

  async listModels(
    providerId: string,
  ): Promise<{ ok: boolean; models: string[]; category?: LlmErrorCategory; message?: string }> {
    const provider = this.providerRepo.getById(providerId);
    if (!provider) {
      return {
        ok: false,
        models: [],
        category: 'config',
        message: `Provider ${providerId} not found`,
      };
    }
    const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
    if (!apiKey) {
      return { ok: false, models: [], category: 'auth', message: 'API key not configured' };
    }
    const tStart = this.nowFn();
    try {
      const page = await this.withProviderClient(provider, apiKey, (client) =>
        client.models.list(),
      );
      const models = page.data
        .map((m) => m.id)
        .filter(
          (id) => !/whisper|tts|orpheus|embedding|embed|guard|moderation|dall-e|sora/i.test(id),
        )
        .slice(0, 30);
      return { ok: true, models };
    } catch (err) {
      const classified = classifyLlmError(err, {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        elapsedMs: Math.max(0, this.nowFn() - tStart),
        secrets: [apiKey],
      });
      return {
        ok: false,
        models: [],
        category: classified.category,
        message: `${classified.message} ${classified.fixHint}`,
      };
    }
  }

  /**
   * Runs full network + auth diagnostics (DNS -> TCP -> TLS -> models + tiny completion)
   * matching `jobpilot doctor --llm`.
   */
  async testProvider(providerId: string): Promise<ProviderTestResult> {
    const provider = this.providerRepo.getById(providerId);
    if (!provider) {
      return {
        ok: false,
        providerId,
        model: '',
        category: 'config',
        latencyMs: 0,
        message: `Provider ${providerId} not found`,
      };
    }

    const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
    const networkCfg = this.getNetworkConfig();

    // When using real HTTP transport, run full 4-stage diagnostics (same pipeline as `doctor --llm`)
    if (!this.customClientFactory) {
      const diag: ProviderDiagnosticResult = await runProviderDiagnostics(
        provider,
        apiKey,
        networkCfg,
        apiKey ? [apiKey] : [],
      );
      if (diag.ok) {
        this.recordProviderSuccess(provider, diag.latencyMs);
      } else {
        this.saveHealthState(provider.id, {
          providerId: provider.id,
          status:
            diag.category === 'auth' ||
            diag.category === 'bad_request' ||
            diag.category === 'bad_base_url' ||
            diag.category === 'region_unsupported' ||
            diag.category === 'tls'
              ? 'misconfigured'
              : 'degraded',
          lastErrorCategory: diag.category,
          lastErrorMessage: redactSensitiveText(diag.message, apiKey ? [apiKey] : []),
          lastFixHint: diag.fixHint
            ? redactSensitiveText(diag.fixHint, apiKey ? [apiKey] : [])
            : null,
          consecutiveFailures: (this.getHealthStates()[provider.id]?.consecutiveFailures ?? 0) + 1,
          cooldownUntil: null,
          lastSuccessAt: this.getHealthStates()[provider.id]?.lastSuccessAt ?? null,
          lastFailureAt: new Date(this.nowFn()).toISOString(),
          lastLatencyMs: diag.latencyMs,
        });
      }
      return {
        ok: diag.ok,
        providerId: diag.providerId,
        providerName: diag.providerName,
        model: diag.model,
        category: diag.category,
        statusCode: diag.statusCode,
        latencyMs: diag.latencyMs,
        targetHost: diag.targetHost,
        proxyUsed: diag.proxyUsed,
        message: diag.message,
        fixHint: diag.fixHint,
        availableModels: diag.availableModels,
        stages: diag.stages,
      };
    }

    const start = this.nowFn();
    try {
      const res = await this.complete({
        providerId: provider.id,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        maxTokens: 16,
        temperature: 0,
      });
      return {
        ok: true,
        providerId: provider.id,
        providerName: provider.name,
        model: res.model,
        category: null,
        statusCode: 200,
        latencyMs: this.nowFn() - start,
        message: `Connected to ${provider.name} (${res.model})`,
      };
    } catch (err) {
      const classified = classifyLlmError(err, {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        elapsedMs: this.nowFn() - start,
        secrets: apiKey ? [apiKey] : [],
      });
      return {
        ok: false,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        category: classified.category,
        statusCode: classified.status ?? null,
        latencyMs: this.nowFn() - start,
        targetHost: classified.targetHost,
        message: classified.message,
        fixHint: classified.fixHint,
      };
    }
  }
}
