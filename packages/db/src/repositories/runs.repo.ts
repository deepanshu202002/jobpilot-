import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { AuditActor, AuditLogEntry, RunRecord, RunStatus, RunTrigger } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { auditLog, runs } from '../schema.js';

export class RunRepository {
  constructor(private readonly db: JobpilotDb) {}

  createRun(trigger: RunTrigger): RunRecord {
    const id = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    this.db
      .insert(runs)
      .values({
        id,
        trigger,
        startedAt,
        finishedAt: null,
        status: 'running',
        statsJson: '{}',
      })
      .run();

    return {
      id,
      trigger,
      startedAt,
      finishedAt: null,
      status: 'running',
      stats: {},
    };
  }

  finishRun(
    id: string,
    status: Exclude<RunStatus, 'running'>,
    stats: Record<string, unknown>,
  ): RunRecord | null {
    const finishedAt = new Date().toISOString();
    this.db
      .update(runs)
      .set({
        finishedAt,
        status,
        statsJson: JSON.stringify(stats),
      })
      .where(eq(runs.id, id))
      .run();
    return this.getRun(id);
  }

  getRun(id: string): RunRecord | null {
    const r = this.db.select().from(runs).where(eq(runs.id, id)).get();
    if (!r) return null;
    return {
      id: r.id,
      trigger: r.trigger as RunTrigger,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt ?? null,
      status: r.status as RunStatus,
      stats: JSON.parse(r.statsJson || '{}') as Record<string, unknown>,
    };
  }

  listRuns(limit = 50): RunRecord[] {
    return this.db
      .select()
      .from(runs)
      .orderBy(desc(runs.startedAt))
      .limit(limit)
      .all()
      .map((r) => ({
        id: r.id,
        trigger: r.trigger as RunTrigger,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt ?? null,
        status: r.status as RunStatus,
        stats: JSON.parse(r.statsJson || '{}') as Record<string, unknown>,
      }));
  }

  insertAuditLog(entry: {
    ts: string;
    runId: string | null;
    actor: AuditActor;
    action: string;
    target: string;
    payload: Record<string, unknown>;
  }): AuditLogEntry {
    const id = crypto.randomUUID();
    this.db
      .insert(auditLog)
      .values({
        id,
        ts: entry.ts,
        runId: entry.runId,
        actor: entry.actor,
        action: entry.action,
        target: entry.target,
        payloadJson: JSON.stringify(entry.payload),
      })
      .run();
    return { id, ...entry };
  }

  listAuditLogs(options?: { runId?: string; limit?: number }): AuditLogEntry[] {
    const limit = options?.limit ?? 100;
    const rows = options?.runId
      ? this.db
          .select()
          .from(auditLog)
          .where(eq(auditLog.runId, options.runId))
          .orderBy(desc(auditLog.ts))
          .limit(limit)
          .all()
      : this.db.select().from(auditLog).orderBy(desc(auditLog.ts)).limit(limit).all();

    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      runId: r.runId ?? null,
      actor: r.actor as AuditActor,
      action: r.action,
      target: r.target,
      payload: JSON.parse(r.payloadJson || '{}') as Record<string, unknown>,
    }));
  }
}
