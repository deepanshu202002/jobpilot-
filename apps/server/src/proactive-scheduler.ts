import type { ScheduledAgentTaskRecord, ScheduledTaskKind } from '@jobpilot/shared';
import { computeNextCronRun, type AuditLogger } from '@jobpilot/core';
import type {
  AgentRepository,
  ApprovalRepository,
  JobRepository,
  MailRepository,
} from '@jobpilot/db';

export interface ProactiveSchedulerDeps {
  agentRepo: AgentRepository;
  jobRepo: JobRepository;
  approvalRepo: ApprovalRepository;
  mailRepo: MailRepository;
  auditLogger: AuditLogger;
  onExecuteTask?: (task: ScheduledAgentTaskRecord) => Promise<string | null>;
  onCheckTakeovers?: (now: Date) => Promise<unknown>;
}

export function getHourInTimeZone(date: Date, timeZone: string): number {
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      hour: '2-digit',
    }).format(date);
    const parsed = Number(formatted);
    return Number.isFinite(parsed) ? parsed % 24 : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

export function isInsideQuietHours(
  date: Date,
  timeZone: string,
  quietStartHour: number | null,
  quietEndHour: number | null,
): boolean {
  if (quietStartHour === null || quietEndHour === null) return false;
  if (quietStartHour === quietEndHour) return false;
  const hour = getHourInTimeZone(date, timeZone);
  if (quietStartHour < quietEndHour) {
    return hour >= quietStartHour && hour < quietEndHour;
  }
  // Wraps past midnight (e.g., 22 -> 07)
  return hour >= quietStartHour || hour < quietEndHour;
}

export class ProactiveAgentScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(private readonly deps: ProactiveSchedulerDeps) {}

  scheduleTask(input: {
    name: string;
    kind?: ScheduledTaskKind;
    prompt: string;
    cron?: string | null;
    tz?: string;
    atIso?: string | null;
    quietStartHour?: number | null;
    quietEndHour?: number | null;
    now?: Date;
  }): ScheduledAgentTaskRecord {
    const now = input.now ?? new Date();
    const tz = input.tz || 'UTC';
    let nextRunAt: string | null = input.atIso ? new Date(input.atIso).toISOString() : null;
    if (input.cron) {
      const next = computeNextCronRun(input.cron, tz, now);
      if (!next) throw new Error(`Cron "${input.cron}" produces no valid next run`);
      nextRunAt = next.toISOString();
    }
    if (!nextRunAt) {
      throw new Error('Either cron expression or future ISO timestamp atIso is required');
    }

    return this.deps.agentRepo.createSchedule({
      name: input.name,
      kind: input.kind ?? 'custom',
      prompt: input.prompt,
      cron: input.cron ?? null,
      tz,
      nextRunAt,
      oneShot: !input.cron,
      quietStartHour: input.quietStartHour ?? null,
      quietEndHour: input.quietEndHour ?? null,
    });
  }

  async tickDue(now: Date = new Date()): Promise<{
    executedIds: string[];
    deferredIds: string[];
  }> {
    if (this.ticking) return { executedIds: [], deferredIds: [] };
    this.ticking = true;
    const executedIds: string[] = [];
    const deferredIds: string[] = [];

    try {
      const due = this.deps.agentRepo.listDueSchedules(now.toISOString());
      for (const item of due) {
        if (isInsideQuietHours(now, item.tz, item.quietStartHour, item.quietEndHour)) {
          // Defer cleanly by 30 minutes until outside quiet hours
          const deferredAt = new Date(now.getTime() + 30 * 60_000).toISOString();
          this.deps.agentRepo.deferScheduleNextRun(item.id, deferredAt);
          deferredIds.push(item.id);
          continue;
        }

        const slotKey = item.nextRunAt ?? now.toISOString().slice(0, 16);
        let text: string | null = null;
        if (this.deps.onExecuteTask) {
          text = await this.deps.onExecuteTask(item);
        } else {
          text = this.buildDefaultProactiveMessage(item);
        }

        if (text && text.trim()) {
          this.deps.agentRepo.enqueueNotification({
            eventType: 'task_completed',
            dedupeKey: `schedule:${item.id}:${slotKey}`,
            verbatimText: text.trim(),
            metadata: { scheduleId: item.id, kind: item.kind, name: item.name },
          });
        }

        const next =
          item.cron && !item.oneShot
            ? (computeNextCronRun(item.cron, item.tz, now)?.toISOString() ?? null)
            : null;
        this.deps.agentRepo.markScheduleRan(item.id, now.toISOString(), next, true);
        executedIds.push(item.id);

        await this.deps.auditLogger.log({
          actor: 'system',
          action: 'proactive_schedule.ran',
          target: item.id,
          payload: { name: item.name, kind: item.kind, nextRunAt: next },
        });
      }
      if (this.deps.onCheckTakeovers) {
        await this.deps.onCheckTakeovers(now).catch(() => undefined);
      }
      return { executedIds, deferredIds };
    } finally {
      this.ticking = false;
    }
  }

  private buildDefaultProactiveMessage(item: ScheduledAgentTaskRecord): string {
    if (item.kind === 'briefing') {
      const pendingApprovals = this.deps.approvalRepo.list('pending').length;
      const totalJobs = this.deps.jobRepo.list({ page: 1, pageSize: 1 }).total;
      const resumable = this.deps.agentRepo.listResumableTasks(10).length;
      return [
        `Daily briefing (${item.name}):`,
        `${totalJobs} jobs tracked, ${pendingApprovals} pending approval(s), ${resumable} active/paused task(s).`,
        item.prompt ? `Focus: ${item.prompt}` : 'Reply "show digest" or "details 1" anytime.',
      ].join(' ');
    }
    if (item.kind === 'inbox_check') {
      const outreach = this.deps.mailRepo.listOutreach();
      const replied = outreach.filter((o) => o.status === 'replied').length;
      return `Inbox check (${item.name}): ${replied} recruiter reply thread(s) logged. ${item.prompt}`.trim();
    }
    return `Reminder (${item.name}): ${item.prompt}`;
  }

  start(intervalMs = 60_000): () => void {
    this.stop();
    this.timer = setInterval(() => {
      void this.tickDue().catch(() => undefined);
    }, Math.max(5_000, intervalMs));
    this.timer.unref?.();
    return () => this.stop();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
