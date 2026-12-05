import crypto from 'node:crypto';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Approval, ApprovalStatus } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { approvals } from '../schema.js';

export class ApprovalRepository {
  constructor(private readonly db: JobpilotDb) {}

  create(input: { jobId: string; channel: string; messageRef?: string | null }): Approval {
    const id = crypto.randomUUID();
    const requestedAt = new Date().toISOString();
    this.db
      .insert(approvals)
      .values({
        id,
        jobId: input.jobId,
        channel: input.channel,
        status: 'pending',
        messageRef: input.messageRef ?? null,
        requestedAt,
        decidedAt: null,
      })
      .run();

    return {
      id,
      jobId: input.jobId,
      channel: input.channel,
      status: 'pending',
      messageRef: input.messageRef ?? null,
      requestedAt,
      decidedAt: null,
    };
  }

  getById(id: string): Approval | null {
    const r = this.db.select().from(approvals).where(eq(approvals.id, id)).get();
    return r ? this.map(r) : null;
  }

  getLatestByJobId(jobId: string): Approval | null {
    const r = this.db
      .select()
      .from(approvals)
      .where(eq(approvals.jobId, jobId))
      .orderBy(desc(approvals.requestedAt))
      .limit(1)
      .get();
    return r ? this.map(r) : null;
  }

  list(status?: ApprovalStatus): Approval[] {
    const rows = status
      ? this.db
          .select()
          .from(approvals)
          .where(eq(approvals.status, status))
          .orderBy(desc(approvals.requestedAt))
          .all()
      : this.db.select().from(approvals).orderBy(desc(approvals.requestedAt)).all();
    return rows.map((r) => this.map(r));
  }

  decide(id: string, status: 'approved' | 'skipped'): Approval | null {
    const decidedAt = new Date().toISOString();
    this.db.update(approvals).set({ status, decidedAt }).where(eq(approvals.id, id)).run();
    return this.getById(id);
  }

  updateMessageRef(id: string, messageRef: string): void {
    this.db.update(approvals).set({ messageRef }).where(eq(approvals.id, id)).run();
  }

  expireOlderThan(cutoffIso: string): number {
    const decidedAt = new Date().toISOString();
    const res = this.db
      .update(approvals)
      .set({ status: 'expired', decidedAt })
      .where(and(eq(approvals.status, 'pending'), lt(approvals.requestedAt, cutoffIso)))
      .run();
    return res.changes;
  }

  private map(r: typeof approvals.$inferSelect): Approval {
    return {
      id: r.id,
      jobId: r.jobId,
      channel: r.channel,
      status: r.status as ApprovalStatus,
      messageRef: r.messageRef ?? null,
      requestedAt: r.requestedAt,
      decidedAt: r.decidedAt ?? null,
    };
  }
}
