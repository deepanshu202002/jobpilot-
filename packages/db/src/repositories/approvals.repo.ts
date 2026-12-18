import crypto from 'node:crypto';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Approval, ApprovalKind, ApprovalStatus } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { approvals } from '../schema.js';
import { hashAgentSecret, stableJsonHash } from './agent.repo.js';

export type VerifyApprovalCodeResult =
  | { ok: true; approval: Approval; actionPayload: Record<string, unknown> }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'already_used'
        | 'expired'
        | 'hash_mismatch'
        | 'kind_mismatch'
        | 'not_pending';
      message: string;
    };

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

  /**
   * Generates a single-use, short-lived confirmation code bound to the exact
   * hash of the rendered action payload. Plaintext code is returned once for
   * outbound-only delivery; only its SHA-256 hash is stored.
   */
  issueSingleUseCode(
    approvalId: string,
    params: {
      actionPayload: Record<string, unknown>;
      renderedSummary: string;
      ttlSeconds?: number;
      codeFormat?: 'jp_hex' | 'short_numeric';
    },
  ): { approval: Approval; code: string; actionHash: string } {
    const actionHash = stableJsonHash(params.actionPayload);
    let rawCode: string;
    if (params.codeFormat === 'short_numeric') {
      // Pick a 4-digit numeric code not colliding with any currently pending confirmation hash
      const pendingHashes = new Set(
        this.db
          .select({ confirmationCodeHash: approvals.confirmationCodeHash })
          .from(approvals)
          .where(eq(approvals.status, 'pending'))
          .all()
          .map((r) => r.confirmationCodeHash)
          .filter((h): h is string => Boolean(h)),
      );
      let candidate = String(crypto.randomInt(1000, 10_000));
      for (let i = 0; i < 20; i++) {
        if (!pendingHashes.has(hashAgentSecret(candidate))) break;
        candidate = String(crypto.randomInt(1000, 10_000));
      }
      rawCode = candidate;
    } else {
      rawCode = `JP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    }
    const confirmationCodeHash = hashAgentSecret(rawCode);
    const codeExpiresAt = new Date(Date.now() + (params.ttlSeconds ?? 900) * 1000).toISOString();

    this.db
      .update(approvals)
      .set({
        actionPayloadJson: JSON.stringify(params.actionPayload),
        actionHash,
        renderedSummary: params.renderedSummary,
        confirmationCodeHash,
        codeExpiresAt,
        codeConsumedAt: null,
      })
      .where(eq(approvals.id, approvalId))
      .run();

    const updated = this.getById(approvalId);
    if (!updated) throw new Error('Approval not found');
    return { approval: updated, code: rawCode, actionHash };
  }

  /**
   * Verifies a single-use confirmation code inside an atomic transaction and
   * marks it consumed immediately. Any mismatch in action hash, expiry, or replay
   * fails closed.
   */
  verifyAndConsumeCode(params: {
    code: string;
    approvalId?: string;
    expectedActionPayload?: Record<string, unknown>;
    expectedActionHash?: string;
    kind?: ApprovalKind;
  }): VerifyApprovalCodeResult {
    const codeClean = params.code.trim().toUpperCase();
    if (!codeClean) {
      return { ok: false, reason: 'not_found', message: 'Confirmation code is required.' };
    }
    const candidateHash = hashAgentSecret(codeClean);

    return this.db.transaction((tx) => {
      const row = params.approvalId
        ? tx.select().from(approvals).where(eq(approvals.id, params.approvalId)).get()
        : tx
            .select()
            .from(approvals)
            .where(eq(approvals.confirmationCodeHash, candidateHash))
            .get();

      if (!row || !row.confirmationCodeHash) {
        return { ok: false, reason: 'not_found', message: 'Approval confirmation code not found.' };
      }

      const a = Buffer.from(row.confirmationCodeHash, 'hex');
      const b = Buffer.from(candidateHash, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'not_found', message: 'Invalid confirmation code.' };
      }

      if (row.codeConsumedAt) {
        return {
          ok: false,
          reason: 'already_used',
          message: 'Confirmation code was already used (replay rejected).',
        };
      }

      if (row.status !== 'pending') {
        return {
          ok: false,
          reason: 'not_pending',
          message: `Approval is no longer pending (status: ${row.status}).`,
        };
      }

      if (params.kind && row.kind !== params.kind) {
        return {
          ok: false,
          reason: 'kind_mismatch',
          message: `Approval kind mismatch (expected ${params.kind}, got ${row.kind}).`,
        };
      }

      if (!row.codeExpiresAt || new Date(row.codeExpiresAt).getTime() <= Date.now()) {
        tx.update(approvals)
          .set({ status: 'expired', decidedAt: new Date().toISOString() })
          .where(eq(approvals.id, row.id))
          .run();
        return { ok: false, reason: 'expired', message: 'Confirmation code has expired.' };
      }

      const expectedHash =
        params.expectedActionHash ??
        (params.expectedActionPayload
          ? stableJsonHash(params.expectedActionPayload)
          : row.actionHash);

      if (!row.actionHash || !expectedHash || row.actionHash !== expectedHash) {
        return {
          ok: false,
          reason: 'hash_mismatch',
          message: 'Action payload changed after approval was issued; approval is void.',
        };
      }

      const now = new Date().toISOString();
      tx.update(approvals)
        .set({
          codeConsumedAt: now,
          status: 'approved',
          decidedAt: now,
        })
        .where(eq(approvals.id, row.id))
        .run();

      const updated = tx.select().from(approvals).where(eq(approvals.id, row.id)).get()!;
      return {
        ok: true,
        approval: this.map(updated),
        actionPayload: JSON.parse(updated.actionPayloadJson || '{}') as Record<string, unknown>,
      };
    });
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
