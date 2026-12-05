import { PROVIDER_PRESETS, type ProviderConfig } from '@jobpilot/shared';
import type { SecretsVault } from '@jobpilot/core';
import type { ProviderRepository, SettingsRepository } from '@jobpilot/db';

const ENV_KEY_BY_PROVIDER: Record<string, string> = {
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  'nvidia-nim': 'NVIDIA_NIM_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
};

export function seedDefaultProviders(
  providerRepo: ProviderRepository,
  options?: { ollamaBaseUrl?: string; ollamaModel?: string; ollamaEmbeddingModel?: string },
): void {
  const existing = providerRepo.list();
  if (existing.length > 0) {
    const legacyGroq = existing.find(
      (p) =>
        p.id === 'groq' &&
        (p.model === 'llama-3.3-70b-versatile' || p.model === 'llama-3.1-8b-instant'),
    );
    if (legacyGroq) {
      providerRepo.upsert({
        ...legacyGroq,
        model: 'openai/gpt-oss-120b',
      });
    }
    return;
  }

  const ollama = PROVIDER_PRESETS.find((p) => p.id === 'ollama')!;
  providerRepo.upsert({
    id: ollama.id,
    name: ollama.name,
    baseUrl: options?.ollamaBaseUrl ?? ollama.defaultBaseUrl,
    model: options?.ollamaModel ?? ollama.defaultModel,
    embeddingModel: options?.ollamaEmbeddingModel ?? ollama.defaultEmbeddingModel,
    priority: 1,
    enabled: true,
    localOnly: true,
    keySecretRef: null,
    rpmLimit: ollama.suggestedRpmLimit,
    dailyLimit: ollama.suggestedDailyLimit,
  });
}

export function saveProviderApiKey(
  providerId: string,
  plaintextKey: string,
  vault: SecretsVault,
  settingsRepo: SettingsRepository,
): string {
  const ref = `provider_key:${providerId}`;
  const encrypted = vault.encrypt(plaintextKey);
  settingsRepo.set(ref, { ciphertext: encrypted });
  return ref;
}

export function resolveProviderApiKey(
  provider: ProviderConfig,
  vault: SecretsVault,
  settingsRepo: SettingsRepository,
): string | null {
  if (provider.keySecretRef) {
    const stored = settingsRepo.get<{ ciphertext: string }>(provider.keySecretRef);
    if (stored?.ciphertext) {
      return vault.decrypt(stored.ciphertext);
    }
  }
  const envVar = ENV_KEY_BY_PROVIDER[provider.id];
  if (envVar && process.env[envVar]) {
    return process.env[envVar]!;
  }
  return provider.localOnly ? 'ollama' : null;
}
