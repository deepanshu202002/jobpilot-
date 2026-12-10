import OpenAI from 'openai';
import type { SecretsVault } from '@jobpilot/core';
import type { ProviderRepository, SettingsRepository } from '@jobpilot/db';
import {
  createUndiciTransport,
  resolveLlmNetworkConfig,
  resolveProviderApiKey,
} from '@jobpilot/llm';
import { deterministicFallbackEmbed, normalizeVector } from './vector-store.js';

export interface EmbeddingResult {
  vector: number[];
  model: string;
  usedFallback: boolean;
}

export class EmbeddingService {
  constructor(
    private readonly providerRepo: ProviderRepository,
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
  ) {}

  async embed(text: string, options?: { localOnlyMode?: boolean }): Promise<EmbeddingResult> {
    const providers = this.providerRepo
      .list()
      .filter((p) => p.enabled && p.embeddingModel)
      .filter((p) => (options?.localOnlyMode ? p.localOnly : true));

    for (const provider of providers) {
      const apiKey = resolveProviderApiKey(provider, this.vault, this.settingsRepo);
      if (!apiKey || !provider.embeddingModel) continue;

      const networkCfg = resolveLlmNetworkConfig(this.settingsRepo);
      const transport = createUndiciTransport(provider.baseUrl, networkCfg, 15_000);
      try {
        const client = new OpenAI({
          baseURL: provider.baseUrl,
          apiKey,
          timeout: 15_000,
          maxRetries: 0,
          fetch: transport.fetch,
        });
        const resp = await client.embeddings.create({
          model: provider.embeddingModel,
          input: text.slice(0, 8000),
        });
        const rawVec = resp.data[0]?.embedding;
        if (rawVec && rawVec.length > 0) {
          return {
            vector: normalizeVector(rawVec),
            model: provider.embeddingModel,
            usedFallback: false,
          };
        }
      } catch {
        // Fail over to next embedding provider or local fallback
      } finally {
        await transport.close();
      }
    }

    return {
      vector: deterministicFallbackEmbed(text),
      model: 'local-trigram-fallback',
      usedFallback: true,
    };
  }
}
