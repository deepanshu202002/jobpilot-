import type { TakeoverSessionRecord } from '@jobpilot/shared';
import type { AuditLogger, EventBus } from '@jobpilot/core';
import type { BrowserManager } from '@jobpilot/apply';
import type { AccountConnectionsRepository, AgentRepository } from '@jobpilot/db';
import type { AccountConnectionManager } from './connections-manager.js';

export interface TakeoverManagerDeps {
  connectionsRepo: AccountConnectionsRepository;
  agentRepo: AgentRepository;
  connectionManager: AccountConnectionManager;
  browserManager: BrowserManager;
  auditLogger: AuditLogger;
  eventBus: EventBus;
}

export class TakeoverManager {
  private readonly reminderCounts = new Map<string, number>();
  private readonly lastReminderAt = new Map<string, number>();
  private readonly promptNumbers = new Map<string, string>();

  constructor(private readonly deps: TakeoverManagerDeps) {}

  getPromptNumber(takeoverId: string): string | null {
    return this.promptNumbers.get(takeoverId) ?? null;
  }

  setPromptNumber(takeoverId: string, promptNumber: string | null): void {
    if (promptNumber) {
      this.promptNumbers.set(takeoverId, promptNumber);
    } else {
      this.promptNumbers.delete(takeoverId);
    }
  }

  async requestTakeover(input: {
    provider: string;
    reason: TakeoverSessionRecord['reason'];
    targetUrl: string;
    taskId?: string | null;
    jobId?: string | null;
    detail?: string;
    promptNumber?: string | null;
    screenshotPath?: string | null;
  }): Promise<TakeoverSessionRecord> {
    const promptNumber = input.promptNumber?.trim() || null;
    const detailText =
      input.detail?.trim() ||
      (input.reason === 'google_approval' && promptNumber
        ? `Google asked to verify sign-in for ${input.provider}: tap ${promptNumber} on your phone.`
        : `Manual action required on ${input.provider} (${input.reason}). Please sign in or finish verification in JobPilot's browser window.`);

    const session = this.deps.connectionsRepo.createTakeover({
      provider: input.provider,
      taskId: input.taskId ?? null,
      jobId: input.jobId ?? null,
      reason: input.reason,
      targetUrl: input.targetUrl,
      detail: detailText,
      screenshotPath: input.screenshotPath ?? null,
    });

    this.reminderCounts.set(session.id, 0);
    this.lastReminderAt.set(session.id, Date.now());
    if (promptNumber) {
      this.promptNumbers.set(session.id, promptNumber);
    }

    if (input.taskId) {
      this.deps.agentRepo.pauseTask(input.taskId, detailText, {
        status: 'session_needed',
        cursor: {
          takeoverId: session.id,
          provider: input.provider,
          reason: input.reason,
          targetUrl: input.targetUrl,
          promptNumber,
        },
      });
      this.deps.connectionsRepo.attachPendingTask(
        input.provider,
        'browser_session',
        input.taskId,
      );
    }

    await this.deps.connectionManager.markNeedsAttention(
      input.provider,
      detailText,
      'needs_attention',
    );

    let verbatimText: string;
    if (input.reason === 'google_approval' && promptNumber) {
      verbatimText = `Google asked to verify sign-in for ${input.provider}: tap ${promptNumber} on your phone now. Reply "RETRY LOGIN" if the prompt expired, or "DONE" once signed in.`;
    } else if (input.reason === 'otp' || input.reason === 'mfa') {
      verbatimText = `Verification code needed for ${input.provider} (${input.reason.toUpperCase()}): reply with the code (for example "CODE 123456"), or complete verification at ${input.targetUrl} and reply DONE.`;
    } else {
      verbatimText = `Action needed on ${input.provider} (${input.reason}): ${detailText} Open JobPilot Dashboard -> Approvals/Connections or log into ${input.targetUrl} manually, then reply DONE or click Complete.`;
    }

    this.deps.agentRepo.enqueueNotification({
      eventType: 'session_needed',
      dedupeKey: `takeover:${session.id}`,
      verbatimText,
      metadata: {
        takeoverId: session.id,
        provider: input.provider,
        reason: input.reason,
        promptNumber,
        taskId: input.taskId ?? null,
      },
    });

    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'takeover.requested',
      target: session.id,
      payload: {
        provider: input.provider,
        reason: input.reason,
        taskId: input.taskId ?? null,
      },
    });

    this.deps.eventBus.emit({
      type: 'run.log',
      ts: new Date().toISOString(),
      runId: input.taskId ?? 'takeover',
      level: 'warn',
      stage: 'takeover',
      message: detailText,
    });

    return session;
  }

  getTakeover(id: string): TakeoverSessionRecord | null {
    return this.deps.connectionsRepo.getTakeover(id);
  }

  listTakeovers(status?: TakeoverSessionRecord['status']): TakeoverSessionRecord[] {
    return this.deps.connectionsRepo.listTakeovers(status);
  }

  async launchHumanBrowser(takeoverId: string): Promise<TakeoverSessionRecord> {
    const existing = this.deps.connectionsRepo.getTakeover(takeoverId);
    if (!existing) throw new Error('Takeover session not found');
    const updated = this.deps.connectionsRepo.updateTakeoverStatus(takeoverId, 'human_in_control');
    void this.deps.browserManager.openInteractiveLogin(existing.targetUrl).catch(() => undefined);
    await this.deps.auditLogger.log({
      actor: 'user',
      action: 'takeover.browser_opened',
      target: takeoverId,
      payload: { provider: existing.provider, targetUrl: existing.targetUrl },
    });
    return updated ?? existing;
  }

  async completeTakeover(
    takeoverId: string,
    outcome: 'completed' | 'failed' | 'cancelled' = 'completed',
    detail?: string,
  ): Promise<{ session: TakeoverSessionRecord; resumedTaskIds: string[] }> {
    const existing = this.deps.connectionsRepo.getTakeover(takeoverId);
    if (!existing) throw new Error('Takeover session not found');

    this.reminderCounts.delete(takeoverId);
    this.lastReminderAt.delete(takeoverId);
    this.promptNumbers.delete(takeoverId);

    const updated =
      this.deps.connectionsRepo.updateTakeoverStatus(takeoverId, outcome, detail) ?? existing;

    let resumedTaskIds: string[] = [];
    if (outcome === 'completed') {
      const connRes = await this.deps.connectionManager.markConnected(existing.provider);
      resumedTaskIds = [...connRes.resumedTaskIds];
      if (existing.taskId && !resumedTaskIds.includes(existing.taskId)) {
        const task = this.deps.agentRepo.resumeTask(existing.taskId, 'running');
        if (task) resumedTaskIds.push(task.id);
      }
    } else if (existing.taskId) {
      this.deps.agentRepo.checkpointTask(existing.taskId, {
        status: outcome === 'cancelled' ? 'cancelled' : 'failed',
        blockedReason: detail || `Human takeover ended with outcome: ${outcome}`,
      });
    }

    await this.deps.auditLogger.log({
      actor: 'user',
      action: `takeover.${outcome}`,
      target: takeoverId,
      payload: { provider: existing.provider, resumedTaskIds },
    });

    return { session: updated, resumedTaskIds };
  }

  /**
   * Sends at most 2 verification reminders for pending OTP/MFA/Google-prompt takeovers
   * before pausing the task cleanly until the user replies with a code or "RETRY LOGIN".
   */
  async processPendingVerificationReminders(
    now: Date = new Date(),
    reminderIntervalMs = 5 * 60_000,
  ): Promise<{ remindedIds: string[]; pausedIds: string[] }> {
    const remindedIds: string[] = [];
    const pausedIds: string[] = [];
    const waiting = this.deps.connectionsRepo.listTakeovers('waiting_for_human');
    const nowMs = now.getTime();

    for (const session of waiting) {
      if (
        session.reason !== 'otp' &&
        session.reason !== 'mfa' &&
        session.reason !== 'google_approval'
      ) {
        continue;
      }

      const lastAt = this.lastReminderAt.get(session.id) ?? Date.parse(session.createdAt);
      if (!Number.isFinite(lastAt) || nowMs - lastAt < reminderIntervalMs) {
        continue;
      }

      const remindersSent = this.reminderCounts.get(session.id) ?? 0;
      const promptNumber = this.promptNumbers.get(session.id) ?? null;

      if (remindersSent < 2) {
        const nextCount = remindersSent + 1;
        this.reminderCounts.set(session.id, nextCount);
        this.lastReminderAt.set(session.id, nowMs);

        const reminderText =
          session.reason === 'google_approval' && promptNumber
            ? `Reminder ${nextCount}/2: Google is still waiting for tap ${promptNumber} on your phone for ${session.provider}. Reply "RETRY LOGIN" if the prompt expired.`
            : `Reminder ${nextCount}/2: Still waiting for your ${session.reason.toUpperCase()} verification code for ${session.provider}. Reply "CODE <your code>" or DONE once signed in.`;

        this.deps.agentRepo.enqueueNotification({
          eventType: 'session_needed',
          dedupeKey: `takeover_reminder:${session.id}:${nextCount}`,
          verbatimText: reminderText,
          metadata: {
            takeoverId: session.id,
            provider: session.provider,
            reason: session.reason,
            reminderNumber: nextCount,
            taskId: session.taskId ?? null,
          },
        });
        await this.deps.auditLogger.log({
          actor: 'system',
          action: 'takeover.verification_reminder',
          target: session.id,
          payload: { provider: session.provider, reminderNumber: nextCount },
        });
        remindedIds.push(session.id);
      } else {
        this.reminderCounts.delete(session.id);
        this.lastReminderAt.delete(session.id);
        this.promptNumbers.delete(session.id);

        const pauseDetail = `Paused login for ${session.provider} after 2 reminders waiting for verification.`;
        this.deps.connectionsRepo.updateTakeoverStatus(session.id, 'failed', pauseDetail);
        if (session.taskId) {
          this.deps.agentRepo.checkpointTask(session.taskId, {
            status: 'paused',
            blockedReason: pauseDetail,
          });
        }
        this.deps.agentRepo.enqueueNotification({
          eventType: 'session_needed',
          dedupeKey: `takeover_paused:${session.id}`,
          verbatimText: `Paused login for ${session.provider} after waiting for your verification code. Reply "RETRY LOGIN" whenever you are ready to try again.`,
          metadata: {
            takeoverId: session.id,
            provider: session.provider,
            reason: session.reason,
            pausedAfterReminders: true,
            taskId: session.taskId ?? null,
          },
        });
        await this.deps.auditLogger.log({
          actor: 'system',
          action: 'takeover.verification_paused',
          target: session.id,
          payload: { provider: session.provider, taskId: session.taskId ?? null },
        });
        pausedIds.push(session.id);
      }
    }

    return { remindedIds, pausedIds };
  }
}
