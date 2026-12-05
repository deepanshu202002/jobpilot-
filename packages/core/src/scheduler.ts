import { Cron } from 'croner';

export interface SchedulerJob {
  name: string;
  cron: string;
  nextRunAt: string | null;
  running: boolean;
}

export class Scheduler {
  private readonly jobs = new Map<string, { cron: Cron; expression: string }>();

  schedule(name: string, expression: string, handler: () => Promise<void> | void): void {
    this.cancel(name);
    const job = new Cron(expression, { protect: true }, async () => {
      await handler();
    });
    this.jobs.set(name, { cron: job, expression });
  }

  cancel(name: string): void {
    const existing = this.jobs.get(name);
    if (existing) {
      existing.cron.stop();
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
      const next = entry.cron.nextRun();
      out.push({
        name,
        cron: entry.expression,
        nextRunAt: next ? next.toISOString() : null,
        running: entry.cron.isRunning(),
      });
    }
    return out;
  }
}
