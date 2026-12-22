import crypto from 'node:crypto';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Approval, ApprovalKind, ApprovalStatus } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { approvals } from '../schema.js';
import { stableJsonHash } from './agent.repo.js';

export class ApprovalRepository {
  constructor(private readonly db: JobpilotDb) {}

  create(input: {
    jobId?: string | null;
    kind?: ApprovalKind;
    targetId?: string | null;
    actionPayload?: Record<string, unknown>;
    actionHash?: string | null;
    renderedSummary?: string | null;
    confirmationCodeHash?: string | null;
    codeExpiresAt?: string | null;
    channel: string;
    messageRef?: string | null;
  }): Approval {
    const id = crypto.randomUUID();
    const requestedAt = new Date().toISOString();
    const kind = input.kind ?? 'application';
    const targetId = input.targetId ?? input.jobId ?? null;
    const actionPayload = input.actionPayload ?? {};
    const actionHash =
      input.actionHash ??
      (Object.keys(actionPayload).length > 0 ? stableJsonHash(actionPayload) : null);

    this.db
      .insert(approvals)
      .values({
        id,
        jobId: input.jobId ?? null,
        kind,
        targetId,
        actionPayloadJson: JSON.stringify(actionPayload),
        actionHash,
        renderedSummary: input.renderedSummary ?? null,
        confirmationCodeHash: input.confirmationCodeHash ?? null,
        codeExpiresAt: input.codeExpiresAt ?? null,
        codeConsumedAt: null,
        channel: input.channel,
        status: 'pending',
        messageRef: input.messageRef ?? null,
        requestedAt,
        decidedAt: null,
      })
      .run();

    const created = this.getById(id);
    if (!created) throw new Error('Failed to create approval');
    return created;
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

  getLatestByKindAndTarget(kind: ApprovalKind, targetId: string): Approval | null {
    const r = this.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.kind, kind), eq(approvals.targetId, targetId)))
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
      jobId: r.jobId ?? null,
      kind: (r.kind as ApprovalKind) ?? 'application',
      targetId: r.targetId ?? null,
      actionHash: r.actionHash ?? null,
      renderedSummary: r.renderedSummary ?? null,
      codeExpiresAt: r.codeExpiresAt ?? null,
      codeConsumedAt: r.codeConsumedAt ?? null,
      channel: r.channel,
      status: r.status as ApprovalStatus,
      messageRef: r.messageRef ?? null,
      requestedAt: r.requestedAt,
      decidedAt: r.decidedAt ?? null,
    };
  }
}
