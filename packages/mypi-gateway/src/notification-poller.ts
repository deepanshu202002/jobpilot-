import { createHash } from 'node:crypto';
import type { AgentNotificationRecord } from '@jobpilot/shared';
import type { RedactedGatewayLogger } from './allowlist.js';
import type { ReplySenderFn } from './gateway.js';

export interface NotificationPollerOptions {
  jobpilotApiUrl: string;
  jobpilotToken: string;
  resolveTarget: () => Promise<string | null> | string | null;
  replySender: ReplySenderFn;
  logger: RedactedGatewayLogger;
  pollIntervalMs?: number;
  minDispatchIntervalMs?: number;
  maxPerHour?: number;
  maxPerDay?: number;
  maxBatchSize?: number;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
}

export interface NotificationFlushResult {
  fetched: number;
  delivered: number;
  deferred: number;
  skippedReason?: string;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function stripMarkdownSafe(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim()
    .slice(0, 18_000);
}

/**
 * Formats one or more backend notifications verbatim (without passing through an LLM),
 * preserving backend-rendered plain-text notification content cleanly.
 */
export function formatNotificationBatchVerbatim(
  batch: readonly Pick<AgentNotificationRecord, 'verbatimText'>[],
): string {
  if (batch.length === 0) return '';
  if (batch.length === 1) {
    return stripMarkdownSafe(batch[0]!.verbatimText);
  }
  const lines = batch.map((item, idx) => `${idx + 1}. ${stripMarkdownSafe(item.verbatimText)}`);
  return stripMarkdownSafe(`[JobPilot Updates (${batch.length})]\n\n${lines.join('\n\n')}`);
}

export class NotificationPoller {
  private readonly apiBaseUrl: string;
  private readonly serviceToken: string;
  private readonly pollIntervalMs: number;
  private readonly minDispatchIntervalMs: number;
  private readonly maxPerHour: number;
  private readonly maxPerDay: number;
  private readonly maxBatchSize: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;
  private readonly dispatchTimestamps: number[] = [];
  private readonly dailyDispatchTimestamps: number[] = [];
  private lastDispatchAt = 0;
  private unansweredQuotaPausedUntil = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private activeFlush: Promise<NotificationFlushResult> | null = null;
  private stopped = false;

  constructor(private readonly opts: NotificationPollerOptions) {
    this.apiBaseUrl = opts.jobpilotApiUrl.replace(/\/+$/, '');
    this.serviceToken = opts.jobpilotToken;
    this.pollIntervalMs = Math.max(1000, opts.pollIntervalMs ?? 15_000);
    this.minDispatchIntervalMs = Math.max(0, opts.minDispatchIntervalMs ?? 10_000);
    this.maxPerHour = Math.max(1, opts.maxPerHour ?? 12);
    this.maxPerDay = Math.max(1, Math.min(24, opts.maxPerDay ?? 6));
    this.maxBatchSize = Math.max(1, Math.min(10, opts.maxBatchSize ?? 5));
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.nowFn = opts.nowFn ?? Date.now;
  }

  noteUserReplied(): void {
    this.unansweredQuotaPausedUntil = 0;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      void this.flushOnce();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.flushOnce();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeFlush) {
      await this.activeFlush.catch(() => undefined);
    }
  }

  flushOnce(): Promise<NotificationFlushResult> {
    if (this.activeFlush) return this.activeFlush;
    const p = this.runFlush().finally(() => {
      if (this.activeFlush === p) {
        this.activeFlush = null;
      }
    });
    this.activeFlush = p;
    return p;
  }

  private nextAllowedDispatchMs(now: number): number | null {
    // Prune timestamps older than 1 hour and 24 hours
    const hourAgo = now - 3_600_000;
    while (this.dispatchTimestamps.length > 0 && this.dispatchTimestamps[0]! <= hourAgo) {
      this.dispatchTimestamps.shift();
    }
    const dayAgo = now - 86_400_000;
    while (this.dailyDispatchTimestamps.length > 0 && this.dailyDispatchTimestamps[0]! <= dayAgo) {
      this.dailyDispatchTimestamps.shift();
    }

    if (this.lastDispatchAt > 0 && now - this.lastDispatchAt < this.minDispatchIntervalMs) {
      return this.lastDispatchAt + this.minDispatchIntervalMs;
    }
    if (this.dispatchTimestamps.length >= this.maxPerHour) {
      return this.dispatchTimestamps[0]! + 3_600_000;
    }
    if (this.dailyDispatchTimestamps.length >= this.maxPerDay) {
      return this.dailyDispatchTimestamps[0]! + 86_400_000;
    }
    return null;
  }

  private async ackNotifications(payload: {
    deliveredIds: string[];
    retryIds: Array<{ id: string; nextAttemptIso: string; rateLimited: boolean }>;
  }): Promise<void> {
    const res = await this.fetchImpl(`${this.apiBaseUrl}/api/agent/notifications/ack`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.serviceToken}`,
        'content-type': 'application/json',
        'x-request-id': sha256(`ack:${payload.deliveredIds.join(',')}:${this.nowFn()}`).slice(
          0,
          16,
        ),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      this.opts.logger.warn({
        event: 'notification_ack_failed',
        status: res.status,
      });
    }
  }

  private async runFlush(): Promise<NotificationFlushResult> {
    if (this.stopped || !this.serviceToken || !this.apiBaseUrl) {
      return { fetched: 0, delivered: 0, deferred: 0, skippedReason: 'disabled' };
    }

    let due: AgentNotificationRecord[] = [];
    try {
      const url = `${this.apiBaseUrl}/api/agent/notifications?limit=${this.maxBatchSize * 2}`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${this.serviceToken}`,
          'x-request-id': sha256(`poll:${this.nowFn()}`).slice(0, 16),
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.opts.logger.warn({
          event: 'notification_poll_http_error',
          status: res.status,
        });
        return { fetched: 0, delivered: 0, deferred: 0, skippedReason: `http_${res.status}` };
      }
      const data = (await res.json()) as { notifications?: AgentNotificationRecord[] };
      due = Array.isArray(data.notifications) ? data.notifications : [];
    } catch (err) {
      this.opts.logger.warn({
        event: 'notification_poll_unreachable',
        error: err instanceof Error ? err.message : String(err),
      });
      return { fetched: 0, delivered: 0, deferred: 0, skippedReason: 'backend_unreachable' };
    }

    if (due.length === 0) {
      return { fetched: 0, delivered: 0, deferred: 0 };
    }

    const conversationId = await this.opts.resolveTarget();
    if (!conversationId) {
      this.opts.logger.info({
        event: 'notification_deferred_no_target',
        pendingCount: due.length,
      });
      return {
        fetched: due.length,
        delivered: 0,
        deferred: 0,
        skippedReason: 'no_target_conversation',
      };
    }

    const now = this.nowFn();
    if (now < this.unansweredQuotaPausedUntil) {
      const nextAttemptIso = new Date(this.unansweredQuotaPausedUntil).toISOString();
      await this.ackNotifications({
        deliveredIds: [],
        retryIds: due.map((n) => ({
          id: n.id,
          nextAttemptIso,
          rateLimited: true,
        })),
      }).catch(() => undefined);
      return {
        fetched: due.length,
        delivered: 0,
        deferred: due.length,
        skippedReason: 'unanswered_quota_paused',
      };
    }
    const batch = due.slice(0, this.maxBatchSize);
    const overflow = due.slice(this.maxBatchSize);
    const blockedUntil = this.nextAllowedDispatchMs(now);

    if (blockedUntil !== null) {
      const nextAttemptIso = new Date(blockedUntil).toISOString();
      await this.ackNotifications({
        deliveredIds: [],
        retryIds: due.map((n) => ({
          id: n.id,
          nextAttemptIso,
          rateLimited: true,
        })),
      });
      this.opts.logger.info({
        event: 'notification_rate_limited',
        deferredCount: due.length,
        nextAttemptIso,
      });
      return {
        fetched: due.length,
        delivered: 0,
        deferred: due.length,
        skippedReason: 'rate_limited',
      };
    }

    const rawParts =
      batch.length === 1 && Array.isArray(batch[0]?.metadata?.digestParts)
        ? (batch[0]!.metadata.digestParts as unknown[])
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .slice(0, 2)
        : [];
    const messagesToSend =
      rawParts.length > 0 ? rawParts.map((p) => stripMarkdownSafe(p)) : [formatNotificationBatchVerbatim(batch)];
    const batchKey = sha256(`batch:${batch.map((b) => b.id).join(',')}`);

    try {
      for (let i = 0; i < messagesToSend.length; i++) {
        await this.opts.replySender({
          conversationId,
          text: messagesToSend[i]!,
          idempotencyKey: i === 0 ? batchKey : sha256(`${batchKey}:${i}`),
        });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isUnansweredQuota =
        /unanswered_message_quota_exceeded|consecutive unanswered-message limit/i.test(errMsg);
      const maxAttempts = batch.reduce((m, b) => Math.max(m, b.attempts), 0);
      const backoffMs = isUnansweredQuota
        ? 6 * 3_600_000
        : Math.min(900_000, 15_000 * 2 ** Math.min(maxAttempts, 6));
      if (isUnansweredQuota) {
        this.unansweredQuotaPausedUntil = now + backoffMs;
      }
      const nextAttemptIso = new Date(now + backoffMs).toISOString();
      await this.ackNotifications({
        deliveredIds: [],
        retryIds: batch.map((n) => ({
          id: n.id,
          nextAttemptIso,
          rateLimited: isUnansweredQuota,
        })),
      }).catch(() => undefined);
      this.opts.logger.warn({
        event: isUnansweredQuota
          ? 'notification_paused_unanswered_quota'
          : 'notification_send_failed',
        batchSize: batch.length,
        nextAttemptIso,
        error: errMsg,
      });
      return {
        fetched: due.length,
        delivered: 0,
        deferred: batch.length,
        skippedReason: isUnansweredQuota ? 'unanswered_quota_paused' : 'send_failed',
      };
    }

    this.lastDispatchAt = now;
    this.dispatchTimestamps.push(now);
    this.dailyDispatchTimestamps.push(now);

    const overflowRetry =
      overflow.length > 0
        ? overflow.map((n) => ({
          id: n.id,
          nextAttemptIso: new Date(
            now + Math.max(1000, this.minDispatchIntervalMs),
          ).toISOString(),
          rateLimited: true,
        }))
        : [];

    await this.ackNotifications({
      deliveredIds: batch.map((b) => b.id),
      retryIds: overflowRetry,
    });

    this.opts.logger.info({
      event: 'notification_batch_delivered',
      deliveredCount: batch.length,
      deferredCount: overflowRetry.length,
    });

    return {
      fetched: due.length,
      delivered: batch.length,
      deferred: overflowRetry.length,
    };
  }
}
