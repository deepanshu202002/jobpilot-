import { Composio } from '@composio/core';
import type { Application, Job } from '@jobpilot/shared';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import type { JobpilotPlugin } from './registry.js';

export interface ComposioSettings {
  enabled: boolean;
  userId: string;
  toolSlug: string;
}

/**
 * Optional Composio logging plugin (e.g. log applications to Google Sheets or Notion).
 * OFF by default; requires no keys unless enabled.
 */
export class ComposioLoggingPlugin implements JobpilotPlugin {
  readonly id = 'composio';
  readonly name = 'Composio Application Logger';

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
  ) {}

  isEnabled(): boolean {
    const enabled =
      this.settingsRepo.get<{ enabled?: boolean }>('composio_enabled')?.enabled ?? false;
    return enabled && Boolean(this.getApiKey());
  }

  private getApiKey(): string | null {
    const enc = this.settingsRepo.get<{ ciphertext?: string }>('composio_api_key');
    if (enc?.ciphertext) return this.vault.decrypt(enc.ciphertext);
    return process.env.COMPOSIO_API_KEY || null;
  }

  saveConfig(input: {
    enabled: boolean;
    apiKey?: string;
    userId?: string;
    toolSlug?: string;
  }): void {
    this.settingsRepo.set('composio_enabled', { enabled: input.enabled });
    if (input.apiKey && input.apiKey.trim()) {
      this.settingsRepo.set('composio_api_key', {
        ciphertext: this.vault.encrypt(input.apiKey.trim()),
      });
    }
    const existing = this.settingsRepo.get<Partial<ComposioSettings>>('composio_config');
    this.settingsRepo.set('composio_config', {
      userId: input.userId ?? existing?.userId ?? 'default',
      toolSlug: input.toolSlug ?? existing?.toolSlug ?? 'GOOGLESHEETS_BATCH_UPDATE',
    });
  }

  async onApplicationRecorded(event: { application: Application; job: Job }): Promise<void> {
    const apiKey = this.getApiKey();
    if (!apiKey || !this.isEnabled()) return;

    const cfg = this.settingsRepo.get<Partial<ComposioSettings>>('composio_config');
    const toolSlug = cfg?.toolSlug ?? 'GOOGLESHEETS_BATCH_UPDATE';
    const userId = cfg?.userId ?? 'default';

    const composio = new Composio({ apiKey });
    await composio.tools.execute(toolSlug, {
      userId,
      dangerouslySkipVersionCheck: true,
      arguments: {
        jobId: event.job.id,
        company: event.job.company,
        title: event.job.title,
        url: event.job.url,
        mode: event.application.mode,
        status: event.application.status,
        submittedAt: event.application.submittedAt ?? new Date().toISOString(),
      },
    });
  }
}
