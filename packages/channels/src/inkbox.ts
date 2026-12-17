import { Inkbox } from '@inkbox/sdk';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import type { DecisionHandler } from './telegram.js';
import { formatApprovalText, formatOutreachApprovalText } from './templates.js';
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

function normalizePhoneDigits(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D+/g, '').slice(-10);
}

/**
 * Inkbox SDK channel plugin supporting two-way iMessage approvals/Q&A and outbound email.
 * OFF by default; requires an INKBOX_API_KEY and agent identity to activate.
 */
export class InkboxChannel implements Channel {
  readonly id = 'inkbox';
  readonly name = 'Inkbox (iMessage / Email)';

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollBusy = false;
  private running = false;
  private readonly processedMessageIds = new Set<string>();
  private pendingAnswerResolve: ((text: string) => void) | null = null;
  private pendingAnswerReject: ((err: Error) => void) | null = null;

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
    private readonly onDecision?: DecisionHandler,
    private readonly handlers?: {
      onTriggerRun?: () => Promise<string>;
      onStatus?: () => string;
      onMessage?: (text: string, sessionId: string) => Promise<string>;
    },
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

  private recordShortCode(approvalId: string): string {
    const state = this.settingsRepo.get<{ next?: number; map?: Record<string, string> }>(
      'inkbox_approval_codes',
    ) ?? { next: 1, map: {} };
    const code = String(state.next ?? 1);
    const map = { ...(state.map ?? {}), [code]: approvalId };
    // Keep last 50 codes bounded
    const keys = Object.keys(map);
    if (keys.length > 50) {
      for (const old of keys.slice(0, keys.length - 50)) {
        delete map[old];
      }
    }
    this.settingsRepo.set('inkbox_approval_codes', {
      next: (state.next ?? 1) + 1,
      latestApprovalId: approvalId,
      map,
    });
    return code;
  }

  private resolveApprovalCode(code?: string): string | null {
    const state = this.settingsRepo.get<{
      latestApprovalId?: string;
      map?: Record<string, string>;
    }>('inkbox_approval_codes');
    if (!state) return null;
    if (code && state.map?.[code]) {
      return state.map[code]!;
    }
    return state.latestApprovalId ?? null;
  }

  private async pollInboundIMessages(): Promise<void> {
    if (this.pollBusy) return;
    const cfg = this.loadConfig();
    if (!cfg || !cfg.recipientPhone) return;

    this.pollBusy = true;
    try {
      const client = new Inkbox({ apiKey: cfg.apiKey });
      const identity = await client.getIdentity(cfg.agentHandle);
      const messages = await identity.listIMessages({ isRead: false, limit: 20 });
      const targetDigits = normalizePhoneDigits(cfg.recipientPhone);

      // Process oldest unread first
      const inbound = [...messages]
        .reverse()
        .filter((m) => m.direction === 'inbound' && Boolean(m.content?.trim()));

      for (const msg of inbound) {
        if (this.processedMessageIds.has(msg.id)) {
          continue;
        }
        const senderDigits = normalizePhoneDigits(msg.senderNumber ?? msg.remoteNumber);
        if (targetDigits && senderDigits && senderDigits !== targetDigits) {
          continue;
        }

        this.processedMessageIds.add(msg.id);
        if (this.processedMessageIds.size > 200) {
          const oldest = this.processedMessageIds.values().next().value;
          if (oldest) this.processedMessageIds.delete(oldest);
        }
        await identity.markIMessageConversationRead(msg.conversationId).catch(() => {});
        const text = (msg.content ?? '').trim();

        if (this.pendingAnswerResolve) {
          const resolve = this.pendingAnswerResolve;
          this.pendingAnswerResolve = null;
          this.pendingAnswerReject = null;
          resolve(text);
          continue;
        }

        if (this.handlers?.onMessage) {
          try {
            const sessionId = `imessage:${targetDigits || 'default'}`;
            const reply = await this.handlers.onMessage(text, sessionId);
            if (reply) {
              await identity.sendIMessage({ to: cfg.recipientPhone, text: reply }).catch(() => {});
            }
          } catch (err) {
            await identity
              .sendIMessage({
                to: cfg.recipientPhone,
                text: `Error: ${err instanceof Error ? err.message : String(err)}`,
              })
              .catch(() => {});
          }
          continue;
        }

        const applyMatch = text.match(/^(?:apply|approve|yes)(?:\s+#?(\d+))?$/i);
        if (applyMatch && this.onDecision) {
          const approvalId = this.resolveApprovalCode(applyMatch[1]);
          if (approvalId) {
            try {
              await this.onDecision(approvalId, 'approved');
              await identity
                .sendIMessage({
                  to: cfg.recipientPhone,
                  text: `Approved (#${applyMatch[1] ?? 'latest'}). Starting application now.`,
                })
                .catch(() => {});
            } catch (err) {
              await identity
                .sendIMessage({
                  to: cfg.recipientPhone,
                  text: `Could not approve: ${err instanceof Error ? err.message : String(err)}`,
                })
                .catch(() => {});
            }
          } else {
            await identity
              .sendIMessage({ to: cfg.recipientPhone, text: 'No pending approval found.' })
              .catch(() => {});
          }
          continue;
        }

        const skipMatch = text.match(/^(?:skip|reject|no)(?:\s+#?(\d+))?$/i);
        if (skipMatch && this.onDecision) {
          const approvalId = this.resolveApprovalCode(skipMatch[1]);
          if (approvalId) {
            try {
              await this.onDecision(approvalId, 'skipped');
              await identity
                .sendIMessage({
                  to: cfg.recipientPhone,
                  text: `Skipped (#${skipMatch[1] ?? 'latest'}).`,
                })
                .catch(() => {});
            } catch (err) {
              await identity
                .sendIMessage({
                  to: cfg.recipientPhone,
                  text: `Could not skip: ${err instanceof Error ? err.message : String(err)}`,
                })
                .catch(() => {});
            }
          }
          continue;
        }

        if (/^status$/i.test(text)) {
          const summary = this.handlers?.onStatus?.() ?? 'jobpilot iMessage channel is online.';
          await identity.sendIMessage({ to: cfg.recipientPhone, text: summary }).catch(() => {});
          continue;
        }

        if (/^run$/i.test(text) && this.handlers?.onTriggerRun) {
          const runId = await this.handlers.onTriggerRun().catch((e) => String(e));
          await identity
            .sendIMessage({
              to: cfg.recipientPhone,
              text: `Started jobpilot discovery run: ${runId}`,
            })
            .catch(() => {});
        }
      }
    } catch {
      // Ignore transient network errors during background polling
    } finally {
      this.pollBusy = false;
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    const cfg = this.loadConfig();
    if (!cfg || !cfg.recipientPhone) return;

    this.running = true;
    this.pollTimer = setInterval(() => {
      void this.pollInboundIMessages();
    }, 6_000);
  }

  async stop(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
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
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);

    if (cfg.recipientPhone) {
      this.recordShortCode(payload.approvalId);
      const text = formatApprovalText(payload);
      const msg = await identity.sendIMessage({
        to: cfg.recipientPhone,
        text,
      });
      return msg.id;
    }

    if (cfg.recipientEmail) {
      const msg = await identity.sendEmail({
        to: [cfg.recipientEmail],
        subject: `[jobpilot] Approval: ${payload.job.title} at ${payload.job.company}`,
        bodyText: `${formatApprovalText(payload)}\n\nReview in dashboard to Approve or Skip.`,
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
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);

    if (cfg.recipientPhone) {
      await identity.sendIMessage({
        to: cfg.recipientPhone,
        text: message,
      });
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
    const client = new Inkbox({ apiKey: cfg.apiKey });
    const identity = await client.getIdentity(cfg.agentHandle);
    await identity.sendIMessage({
      to: cfg.recipientPhone,
      text: prompt,
    });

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
