import { Inkbox } from '@inkbox/sdk';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import { formatApprovalText } from './templates.js';
import type { ApprovalRequestPayload, Channel } from './types.js';

export interface InkboxChannelConfig {
  enabled: boolean;
  agentHandle: string;
  recipientEmail: string;
}

/**
 * Optional Inkbox SDK channel plugin (email / iMessage).
 * OFF by default; requires no keys unless explicitly enabled by the user.
 */
export class InkboxChannel implements Channel {
  readonly id = 'inkbox';
  readonly name = 'Inkbox (Email / iMessage)';

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
  ) {}

  private loadConfig(): (InkboxChannelConfig & { apiKey: string }) | null {
    const enabled =
      this.settingsRepo.get<{ enabled?: boolean }>('inkbox_enabled')?.enabled ?? false;
    if (!enabled) return null;

    const cfg = this.settingsRepo.get<{ agentHandle?: string; recipientEmail?: string }>(
      'inkbox_config',
    );
    const encKey = this.settingsRepo.get<{ ciphertext?: string }>('inkbox_api_key');
    const apiKey = encKey?.ciphertext
      ? this.vault.decrypt(encKey.ciphertext)
      : process.env.INKBOX_API_KEY;

    if (!apiKey || !cfg?.agentHandle || !cfg?.recipientEmail) return null;
    return {
      enabled,
      apiKey,
      agentHandle: cfg.agentHandle,
      recipientEmail: cfg.recipientEmail,
    };
  }

  saveConfig(input: {
    enabled: boolean;
    apiKey?: string;
    agentHandle?: string;
    recipientEmail?: string;
  }): void {
    this.settingsRepo.set('inkbox_enabled', { enabled: input.enabled });
    if (input.apiKey && input.apiKey.trim()) {
      this.settingsRepo.set('inkbox_api_key', {
        ciphertext: this.vault.encrypt(input.apiKey.trim()),
      });
    }
    if (input.agentHandle || input.recipientEmail) {
      const existing = this.settingsRepo.get<{ agentHandle?: string; recipientEmail?: string }>(
        'inkbox_config',
      );
      this.settingsRepo.set('inkbox_config', {
        agentHandle: input.agentHandle ?? existing?.agentHandle ?? '',
        recipientEmail: input.recipientEmail ?? existing?.recipientEmail ?? '',
      });
    }
  }

  isConfigured(): boolean {
    return this.loadConfig() !== null;
  }

  async start(): Promise<void> {
    // Inkbox sends outbound via REST; no background socket required
  }

  async stop(): Promise<void> {}

  async sendApprovalRequest(payload: ApprovalRequestPayload): Promise<string | null> {
    const cfg = this.loadConfig();
    if (!cfg) return null;
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);
    const msg = await identity.sendEmail({
      to: [cfg.recipientEmail],
      subject: `[jobpilot] Approval: ${payload.job.title} at ${payload.job.company}`,
      bodyText: `${formatApprovalText(payload)}\n\nReview in dashboard to Approve or Skip.`,
    });
    return msg.id;
  }

  async sendNotification(message: string): Promise<void> {
    const cfg = this.loadConfig();
    if (!cfg) return;
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);
    await identity.sendEmail({
      to: [cfg.recipientEmail],
      subject: '[jobpilot] Notification',
      bodyText: message,
    });
  }

  async askQuestion(): Promise<string> {
    throw new Error('Interactive synchronous replies are handled via Telegram channel');
  }
}
