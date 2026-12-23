import { Cron } from 'croner';

export interface SchedulerJob {
  name: string;
  cron: string;
  nextRunAt: string | null;
  running: boolean;
}

export function computeNextCronRun(
  expression: string,
  timeZone = 'UTC',
  fromDate: Date = new Date(),
): Date | null {
  const job = new Cron(expression, { timezone: timeZone, paused: true });
  try {
    return job.nextRun(fromDate);
  } finally {
    job.stop();
  }
}

interface SchedulerEntry {
  expression: string;
  stop: () => void;
  nextRunAt: () => string | null;
  isRunning: () => boolean;
}

function parseIntervalMs(expression: string): number | null {
  const match = expression.trim().match(/^(?:interval:)?(\d+)\s*(s|m|h)$/i);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  if (!Number.isFinite(value) || value <= 0) return null;
  const mult = unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1_000;
  return value * mult;
}

export class Scheduler {
  private readonly jobs = new Map<string, SchedulerEntry>();

  schedule(
    name: string,
    expression: string,
    handler: () => Promise<void> | void,
    options?: { timeZone?: string },
  ): void {
    this.cancel(name);
    const intervalMs = parseIntervalMs(expression);
    if (intervalMs !== null) {
      let running = false;
      let nextTs = Date.now() + intervalMs;
      const timer = setInterval(() => {
        if (running) return;
        running = true;
        nextTs = Date.now() + intervalMs;
        void Promise.resolve(handler()).finally(() => {
          running = false;
        });
      }, intervalMs);
      this.jobs.set(name, {
        expression,
        stop: () => clearInterval(timer),
        nextRunAt: () => new Date(nextTs).toISOString(),
        isRunning: () => running,
      });
      return;
    }

    const job = new Cron(
      expression,
      { protect: true, ...(options?.timeZone ? { timezone: options.timeZone } : {}) },
      async () => {
        await handler();
      },
    );
    this.jobs.set(name, {
      expression,
      stop: () => job.stop(),
      nextRunAt: () => {
        const next = job.nextRun();
        return next ? next.toISOString() : null;
      },
      isRunning: () => job.isRunning(),
    });
  }

  cancel(name: string): void {
    const existing = this.jobs.get(name);
    if (existing) {
      existing.stop();
      this.jobs.delete(name);
    }
  }

  stopAll(): void {
    for (const [name] of this.jobs) {
      this.cancel(name);
    }
  }

  list(): SchedulerJob[] {
    const out: SchedulerJob[] = [];
    for (const [name, entry] of this.jobs.entries()) {
      out.push({
        name,
        cron: entry.expression,
        nextRunAt: entry.nextRunAt(),
        running: entry.isRunning(),
      });
    }
    return out;
  }
}
