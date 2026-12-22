import { Inkbox } from '@inkbox/sdk';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import { formatOutreachApprovalText } from './templates.js';
import type { ApprovalRequestPayload, Channel, OutreachApprovalPayload } from './types.js';

export interface InkboxChannelConfig {
  enabled: boolean;
  agentHandle: string;
  recipientEmail: string;
  recipientPhone: string;
  triageNumber?: string | null;
  connectCommand?: string | null;
}

export interface InkboxStatus {
  enabled: boolean;
  configured: boolean;
  hasApiKey: boolean;
  agentHandle: string | null;
  recipientPhone: string | null;
  recipientEmail: string | null;
  triageNumber: string | null;
  connectCommand: string | null;
  running: boolean;
}

export interface InkboxSetupResult {
  ok: boolean;
  agentHandle: string;
  imessageEnabled: boolean;
  triageNumber: string | null;
  connectCommand: string | null;
  dedicatedNumbers: string[];
  message: string;
}

/**
 * Inkbox SDK outbound channel plugin for approvals, notifications, and Email.
 * Inbound iMessage polling is intentionally disabled here so MyPiAgent (@jobpilot/mypi-gateway)
 * is the sole listener and single autonomous agent on Inkbox iMessage.
 */
export class InkboxChannel implements Channel {
  readonly id = 'inkbox';
  readonly name = 'Inkbox (Outbound iMessage / Email)';

  private running = false;
  private pendingAnswerResolve: ((text: string) => void) | null = null;
  private pendingAnswerReject: ((err: Error) => void) | null = null;
  private unansweredQuotaPausedUntil = 0;

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
  ) {}

  private loadRawConfig(): {
    enabled: boolean;
    apiKey: string | null;
    agentHandle: string;
    recipientEmail: string;
    recipientPhone: string;
    triageNumber: string | null;
    connectCommand: string | null;
  } {
    const enabled =
      this.settingsRepo.get<{ enabled?: boolean }>('inkbox_enabled')?.enabled ?? false;
    const cfg = this.settingsRepo.get<{
      agentHandle?: string;
      recipientEmail?: string;
      recipientPhone?: string;
      triageNumber?: string | null;
      connectCommand?: string | null;
    }>('inkbox_config');
    const encKey = this.settingsRepo.get<{ ciphertext?: string }>('inkbox_api_key');
    const apiKey = encKey?.ciphertext
      ? this.vault.decrypt(encKey.ciphertext)
      : (process.env.INKBOX_API_KEY ?? null);

    return {
      enabled,
      apiKey,
      agentHandle: cfg?.agentHandle ?? '',
      recipientEmail: cfg?.recipientEmail ?? '',
      recipientPhone: cfg?.recipientPhone ?? '',
      triageNumber: cfg?.triageNumber ?? null,
      connectCommand: cfg?.connectCommand ?? null,
    };
  }

  private loadConfig(): (InkboxChannelConfig & { apiKey: string }) | null {
    const raw = this.loadRawConfig();
    if (!raw.enabled || !raw.apiKey || !raw.agentHandle) return null;
    if (!raw.recipientPhone && !raw.recipientEmail) return null;
    return {
      enabled: raw.enabled,
      apiKey: raw.apiKey,
      agentHandle: raw.agentHandle,
      recipientEmail: raw.recipientEmail,
      recipientPhone: raw.recipientPhone,
      triageNumber: raw.triageNumber,
      connectCommand: raw.connectCommand,
    };
  }

  getStatus(): InkboxStatus {
    const raw = this.loadRawConfig();
    return {
      enabled: raw.enabled,
      configured: this.loadConfig() !== null,
      hasApiKey: Boolean(raw.apiKey),
      agentHandle: raw.agentHandle || null,
      recipientPhone: raw.recipientPhone || null,
      recipientEmail: raw.recipientEmail || null,
      triageNumber: raw.triageNumber,
      connectCommand: raw.connectCommand,
      running: this.running,
    };
  }

  saveConfig(input: {
    enabled: boolean;
    apiKey?: string;
    agentHandle?: string;
    recipientEmail?: string;
    recipientPhone?: string;
    triageNumber?: string | null;
    connectCommand?: string | null;
  }): void {
    this.settingsRepo.set('inkbox_enabled', { enabled: input.enabled });
    if (input.apiKey && input.apiKey.trim()) {
      this.settingsRepo.set('inkbox_api_key', {
        ciphertext: this.vault.encrypt(input.apiKey.trim()),
      });
    }
    const existing = this.settingsRepo.get<{
      agentHandle?: string;
      recipientEmail?: string;
      recipientPhone?: string;
      triageNumber?: string | null;
      connectCommand?: string | null;
    }>('inkbox_config');
    this.settingsRepo.set('inkbox_config', {
      agentHandle: input.agentHandle?.trim() ?? existing?.agentHandle ?? '',
      recipientEmail: input.recipientEmail?.trim() ?? existing?.recipientEmail ?? '',
      recipientPhone: input.recipientPhone?.trim() ?? existing?.recipientPhone ?? '',
      triageNumber:
        input.triageNumber !== undefined ? input.triageNumber : (existing?.triageNumber ?? null),
      connectCommand:
        input.connectCommand !== undefined
          ? input.connectCommand
          : (existing?.connectCommand ?? null),
    });
  }

  isConfigured(): boolean {
    return this.loadConfig() !== null;
  }

  /**
   * Inbound iMessage polling is intentionally handled solely by @jobpilot/mypi-gateway,
   * so InkboxChannel cannot synchronously wait on a reply to askQuestion().
   */
  canAskQuestions(): boolean {
    return false;
  }

  private handleInkboxSendError(err: unknown): never {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unanswered_message_quota_exceeded|consecutive unanswered-message limit/i.test(msg)) {
      this.unansweredQuotaPausedUntil = Date.now() + 60 * 60_000;
      throw new Error(
        'iMessage notification paused: Inkbox reached its 30 consecutive unanswered-message limit. Reply once in iMessage to reset the quota.',
      );
    }
    throw err instanceof Error ? err : new Error(msg);
  }

  async setupIMessage(input: {
    apiKey?: string;
    agentHandle: string;
    recipientPhone: string;
    recipientEmail?: string;
  }): Promise<InkboxSetupResult> {
    const raw = this.loadRawConfig();
    const rawSource = input.apiKey?.trim()
      ? 'form'
      : this.settingsRepo.get<{ ciphertext?: string }>('inkbox_api_key')?.ciphertext
        ? 'db'
        : process.env.INKBOX_API_KEY
          ? 'env'
          : 'none';
    const cleanKey = (input.apiKey?.trim() || raw.apiKey || '')
      .replace(/^["']|["']$/g, '')
      .replace(/^Bearer\s+/i, '')
      .trim();
    if (!cleanKey) {
      throw new Error('Inkbox API key is required');
    }

    const handle = input.agentHandle.trim().toLowerCase().replace(/^@/, '');
    const client = new Inkbox({ apiKey: cleanKey });

    try {
      await client.whoami();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/401|Unauthorized/i.test(msg)) {
        const hasDot = cleanKey.includes('.');
        const startsOk = cleanKey.startsWith('ApiKey_');
        throw new Error(
          `Inkbox rejected the API key (${rawSource}, len=${cleanKey.length}, prefixOk=${startsOk}, hasSecretSuffix=${hasDot}). Clear the box and paste the full ApiKey_<id>.<secret> string.`,
        );
      }
      throw err;
    }

    let identity;
    try {
      identity = await client.getIdentity(handle);
      if (!identity.imessageEnabled) {
        await identity.update({ imessageEnabled: true });
        identity = await identity.refresh();
      }
    } catch {
      identity = await client.createIdentity(handle, {
        displayName: 'jobpilot',
        imessageEnabled: true,
      });
    }

    const triage = await client.imessages.getTriageNumber().catch(() => null);
    const numbers = await client.imessages.listNumbers().catch(() => []);
    const triageNumber = triage?.number ?? null;
    const connectCommand = triageNumber ? `connect @${identity.agentHandle}` : null;

    this.saveConfig({
      enabled: true,
      apiKey: cleanKey,
      agentHandle: identity.agentHandle,
      recipientPhone: input.recipientPhone.trim(),
      recipientEmail: input.recipientEmail?.trim(),
      triageNumber,
      connectCommand,
    });

    await this.stop();
    await this.start();

    return {
      ok: true,
      agentHandle: identity.agentHandle,
      imessageEnabled: identity.imessageEnabled,
      triageNumber,
      connectCommand,
      dedicatedNumbers: numbers.map((n) => n.number),
      message: connectCommand
        ? `Identity @${identity.agentHandle} ready. From iPhone Messages, text "${connectCommand}" to ${triageNumber}.`
        : `Identity @${identity.agentHandle} ready.`,
    };
  }

  /**
   * Resolves a pending interactive question (e.g. from dashboard or MyPiAgent API relay).
   */
  submitAnswer(text: string): boolean {
    if (!this.pendingAnswerResolve) return false;
    const resolve = this.pendingAnswerResolve;
    this.pendingAnswerResolve = null;
    this.pendingAnswerReject = null;
    resolve(text.trim());
    return true;
  }

  async start(): Promise<void> {
    if (this.running) return;
    const cfg = this.loadConfig();
    if (!cfg || !cfg.recipientPhone) return;
    // Outbound-only: inbound iMessages are handled exclusively by @jobpilot/mypi-gateway.
    this.running = true;
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.pendingAnswerReject) {
      this.pendingAnswerReject(new Error('Inkbox channel stopped'));
      this.pendingAnswerResolve = null;
      this.pendingAnswerReject = null;
    }
  }

  async sendApprovalRequest(payload: ApprovalRequestPayload): Promise<string | null> {
    const cfg = this.loadConfig();
    if (!cfg) return null;

    // Per-job approval notifications to iMessage are disabled by outbound policy (Phase 2).
    // Approvals stay in the Dashboard and are surfaced via the run digest, detail replies, and explicit YES <code> confirmation.
    if (cfg.recipientPhone) {
      return null;
    }

    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);

    if (cfg.recipientEmail) {
      const msg = await identity.sendEmail({
        to: [cfg.recipientEmail],
        subject: `[jobpilot] Review: ${payload.job.title} at ${payload.job.company}`,
        bodyText: `${payload.job.title} at ${payload.job.company} (${payload.job.location}). Open the Dashboard Approvals page to review or decide.`,
      });
      return msg.id;
    }

    return null;
  }

  async sendOutreachApprovalRequest(payload: OutreachApprovalPayload): Promise<string | null> {
    const cfg = this.loadConfig();
    if (!cfg) return null;
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);
    const text = formatOutreachApprovalText(payload);

    if (cfg.recipientPhone) {
      const msg = await identity.sendIMessage({
        to: cfg.recipientPhone,
        text,
      });
      return msg.id;
    }

    if (cfg.recipientEmail) {
      const msg = await identity.sendEmail({
        to: [cfg.recipientEmail],
        subject: `[jobpilot] Email Approval: ${payload.subject}`,
        bodyText: text,
      });
      return msg.id;
    }

    return null;
  }

  async sendNotification(message: string): Promise<void> {
    const cfg = this.loadConfig();
    if (!cfg) return;
    if (Date.now() < this.unansweredQuotaPausedUntil) {
      return;
    }
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);

    if (cfg.recipientPhone) {
      try {
        await identity.sendIMessage({
          to: cfg.recipientPhone,
          text: message,
        });
      } catch (err) {
        this.handleInkboxSendError(err);
      }
      return;
    }

    if (cfg.recipientEmail) {
      await identity.sendEmail({
        to: [cfg.recipientEmail],
        subject: '[jobpilot] Notification',
        bodyText: message,
      });
    }
  }

  async askQuestion(prompt: string, timeoutMs = 120_000): Promise<string> {
    const cfg = this.loadConfig();
    if (!cfg || !cfg.recipientPhone) {
      throw new Error('Inkbox iMessage phone number is not configured');
    }
    if (!this.canAskQuestions()) {
      throw new Error(
        'InkboxChannel is outbound-only; answer missing fields via Dashboard Answer Bank or MyPiAgent chat.',
      );
    }
    if (Date.now() < this.unansweredQuotaPausedUntil) {
      throw new Error(
        'iMessage notification paused after 30 consecutive unanswered messages. Reply in iMessage or answer on Dashboard.',
      );
    }
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);
    try {
      await identity.sendIMessage({
        to: cfg.recipientPhone,
        text: prompt,
      });
    } catch (err) {
      this.handleInkboxSendError(err);
    }

    if (!this.running) {
      await this.start();
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingAnswerReject) {
          this.pendingAnswerResolve = null;
          this.pendingAnswerReject = null;
          reject(new Error('Timed out waiting for iMessage reply'));
        }
      }, timeoutMs);

      this.pendingAnswerResolve = (val: string) => {
        clearTimeout(timer);
        resolve(val);
      };
      this.pendingAnswerReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  }
}
