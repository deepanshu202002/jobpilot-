import OpenAI from 'openai';
import type { z } from 'zod';
import {
  ExternalServiceError,
  type ProviderConfig,
  RateLimitError,
  ValidationError,
} from '@jobpilot/shared';
import type { EventBus, SecretsVault } from '@jobpilot/core';
import type { ProviderRepository, SettingsRepository } from '@jobpilot/db';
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

export interface LlmCompletionResult {
  content: string;
  model: string;
  providerId: string;
  tokensUsed: number;
}

export interface ProviderTestResult {
  ok: boolean;
  providerId: string;
  model: string;
  latencyMs: number;
  message: string;
  fixHint?: string;
}

export type ClientFactory = (provider: ProviderConfig, apiKey: string) => OpenAI;

function defaultClientFactory(provider: ProviderConfig, apiKey: string): OpenAI {
  const headers: Record<string, string> = {};
  if (provider.id === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/jobpilot/jobpilot';
    headers['X-Title'] = 'jobpilot';
  }
  return new OpenAI({
    baseURL: provider.baseUrl,
    apiKey,
    timeout: provider.localOnly ? 300_000 : 60_000,
    maxRetries: 0,
    defaultHeaders: headers,
  });
}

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

function isRetryableError(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const status = (err as { status?: number }).status;
    if (status === 429 || (status !== undefined && status >= 500)) {
      return true;
    }
    const code = (err as { code?: string }).code;
    if (
      code === 'ECONNREFUSED' ||
      code === 'ETIMEDOUT' ||
      code === 'ECONNRESET' ||
      code === 'ENOTFOUND'
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /429|timeout|ECONNREFUSED|rate limit|502|503|504/i.test(msg);
}

export class LlmService {
  private readonly rateLimiter = new ProviderRateLimiter();
  private readonly clientFactory: ClientFactory;

  constructor(
    private readonly providerRepo: ProviderRepository,
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
    private readonly eventBus?: EventBus,
    clientFactory?: ClientFactory,
  ) {
    this.clientFactory = clientFactory ?? defaultClientFactory;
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
    const errors: Array<{ providerId: string; message: string }> = [];

    for (const provider of candidates) {
      const usage = this.providerRepo.getUsageForDay(provider.id, day);
      if (usage && usage.requests >= provider.dailyLimit) {
        errors.push({
          providerId: provider.id,
          message: `Daily request limit reached (${usage.requests}/${provider.dailyLimit})`,
        });
        continue;
      }
      if (!this.rateLimiter.canProceed(provider.id, provider.rpmLimit)) {
        errors.push({
          providerId: provider.id,
          message: `RPM limit reached (${provider.rpmLimit}/min)`,
        });
        continue;
      }

      const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
      if (!apiKey) {
        errors.push({
          providerId: provider.id,
          message: 'API key not configured',
        });
        continue;
      }

      this.rateLimiter.record(provider.id);

      try {
        const client = this.clientFactory(provider, apiKey);
        const response = await client.chat.completions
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

        const content = response.choices[0]?.message?.content ?? '';
        const tokensUsed = response.usage?.total_tokens ?? 0;

        this.providerRepo.incrementUsage(provider.id, day, {
          requests: 1,
          tokens: tokensUsed,
        });

        return {
          content,
          model: response.model || provider.model,
          providerId: provider.id,
          tokensUsed,
        };
      } catch (err) {
        this.providerRepo.incrementUsage(provider.id, day, { requests: 1, errors: 1 });
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({ providerId: provider.id, message: msg });

        this.eventBus?.emit({
          type: 'provider.alert',
          ts: new Date().toISOString(),
          providerId: provider.id,
          message: `Provider ${provider.name} failed (${msg}); trying next failover if available.`,
        });

        if (!isRetryableError(err) && candidates.length === 1) {
          throw new ExternalServiceError(`Provider ${provider.name} failed: ${msg}`, { errors });
        }
      }
    }

    const anyRateLimit = errors.every((e) => /limit/i.test(e.message));
    if (anyRateLimit) {
      throw new RateLimitError('All configured LLM providers hit rate/daily limits', { errors });
    }
    throw new ExternalServiceError('All LLM providers failed', { errors });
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

  async listModels(
    providerId: string,
  ): Promise<{ ok: boolean; models: string[]; message?: string }> {
    const provider = this.providerRepo.getById(providerId);
    if (!provider) {
      return { ok: false, models: [], message: `Provider ${providerId} not found` };
    }
    const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
    if (!apiKey) {
      return { ok: false, models: [], message: 'API key not configured' };
    }
    try {
      const client = this.clientFactory(provider, apiKey);
      const page = await client.models.list();
      const models = page.data
        .map((m) => m.id)
        .filter(
          (id) => !/whisper|tts|orpheus|embedding|embed|guard|moderation|dall-e|sora/i.test(id),
        )
        .slice(0, 30);
      return { ok: true, models };
    } catch (err) {
      return {
        ok: false,
        models: [],
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async testProvider(providerId: string): Promise<ProviderTestResult> {
    const provider = this.providerRepo.getById(providerId);
    if (!provider) {
      return {
        ok: false,
        providerId,
        model: '',
        latencyMs: 0,
        message: `Provider ${providerId} not found`,
      };
    }

    const start = Date.now();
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
        model: res.model,
        latencyMs: Date.now() - start,
        message: `Connected to ${provider.name} (${res.model})`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let fixHint: string | undefined;
      if (provider.localOnly && /ECONNREFUSED|connect/i.test(msg)) {
        fixHint = `Ollama does not appear to be running at ${provider.baseUrl}. Start Ollama ("ollama serve") and pull the model ("ollama pull ${provider.model}").`;
      } else if (provider.localOnly && /404|model/i.test(msg)) {
        fixHint = `Model "${provider.model}" may not be pulled in Ollama. Run: ollama pull ${provider.model}`;
      } else if (!provider.localOnly && /404|does not exist|model/i.test(msg)) {
        const available = await this.listModels(provider.id);
        if (available.ok && available.models.length > 0) {
          fixHint = `Available models for your key: ${available.models.slice(0, 8).join(', ')}. Click Edit and paste one into Model ID.`;
        } else if (available.ok) {
          fixHint = `Your API key authenticated, but 0 chat models are enabled on this project/account. Check model permissions in your ${provider.name} console.`;
        } else {
          fixHint = `Could not list models (${available.message ?? 'unknown error'}). Verify your API key matches ${provider.name}.`;
        }
      } else if (/401|key|auth/i.test(msg)) {
        fixHint = 'Verify your API key in Settings or .env.';
      }
      return {
        ok: false,
        providerId: provider.id,
        model: provider.model,
        latencyMs: Date.now() - start,
        message: msg,
        fixHint,
      };
    }
  }
}
