import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { JobpilotDb } from '../client.js';
import { applications, outcomes, tuningRuns } from '../schema.js';

export type OutcomeKind = 'rejection' | 'screen' | 'interview' | 'offer' | 'ghosted' | 'withdrawn';

export class OutcomeRepository {
  constructor(private readonly db: JobpilotDb) {}

  recordOutcome(input: {
    jobId: string;
    kind: OutcomeKind;
    source: 'email' | 'portal' | 'user' | 'manual';
    occurredAt?: string;
    note?: string | null;
  }): { id: string; inserted: boolean } {
    const occurredAt = input.occurredAt ?? new Date().toISOString();
    const id = crypto.randomUUID();
    const res = this.db
      .insert(outcomes)
      .values({
        id,
        jobId: input.jobId,
        kind: input.kind,
        source: input.source,
        occurredAt,
        note: input.note ?? null,
      })
      .onConflictDoNothing()
      .run();
    return { id, inserted: res.changes > 0 };
  }

  listByJob(jobId: string): Array<typeof outcomes.$inferSelect> {
    return this.db.select().from(outcomes).where(eq(outcomes.jobId, jobId)).all();
  }

  /**
   * Computes progression precision by score band ONLY for jobs actually applied to
   * (Section 3 #14: joins on submitted/confirmed applications).
   */
  computeBandPrecision(days = 90): Array<{ band: string; n: number; precision: number }> {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const rows = this.db.all<{ band: string; n: number; precision: number }>(sql`
      WITH banded AS (
        SELECT j.id AS job_id,
               CASE
                 WHEN s.score >= 85 OR s.score >= 8.5 THEN 'A'
                 WHEN s.score >= 75 OR s.score >= 7.5 THEN 'B'
                 WHEN s.score >= 70 OR s.score >= 7.0 THEN 'C'
                 ELSE 'D'
               END AS band,
               MAX(CASE WHEN o.kind IN ('screen', 'interview', 'offer') THEN 1 ELSE 0 END) AS progressed
        FROM jobs j
        INNER JOIN applications a
          ON a.job_id = j.id AND a.status IN ('submitted', 'confirmed')
        INNER JOIN job_scores s
          ON s.job_id = j.id
        LEFT JOIN outcomes o
          ON o.job_id = j.id
        WHERE s.created_at >= ${cutoff}
        GROUP BY j.id
      )
      SELECT band, COUNT(*) AS n, AVG(progressed) AS precision
      FROM banded
      GROUP BY band
      ORDER BY band
    `);
    return rows;
  }

  /**
   * Marks submitted/confirmed applications with no outcome after 45 days as 'ghosted'.
   */
  inferGhostedAfterDays(days = 45, nowMs = Date.now()): number {
    const cutoffIso = new Date(nowMs - days * 86_400_000).toISOString();
    const apps = this.db
      .select()
      .from(applications)
      .all()
      .filter(
        (a) =>
          (a.status === 'submitted' || a.status === 'confirmed') &&
          a.submittedAt !== null &&
          a.submittedAt <= cutoffIso,
      );
    let count = 0;
    for (const a of apps) {
      if (this.listByJob(a.jobId).length === 0) {
        const res = this.recordOutcome({
          jobId: a.jobId,
          kind: 'ghosted',
          source: 'manual',
          occurredAt: new Date(nowMs).toISOString(),
          note: `No outcome after ${days} days`,
        });
        if (res.inserted) count += 1;
      }
    }
    return count;
  }

  recordTuningRun(input: {
    params: Record<string, unknown>;
    metrics: Record<string, unknown>;
    note?: string | null;
  }): string {
    const id = crypto.randomUUID();
    this.db
      .insert(tuningRuns)
      .values({
        id,
        createdAt: new Date().toISOString(),
        paramsJson: JSON.stringify(input.params),
        metricsJson: JSON.stringify(input.metrics),
        note: input.note ?? null,
      })
      .run();
    return id;
  }
}
