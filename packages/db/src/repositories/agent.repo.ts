import crypto from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import type {
  AgentNotificationRecord,
  AgentNotificationType,
  AgentServiceTokenRecord,
  AgentTaskKind,
  AgentTaskRecord,
  AgentTaskStatus,
  AgentTokenScope,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { agentIdempotency, agentNotifications, agentServiceTokens, agentTasks } from '../schema.js';

export function hashAgentSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function stableJsonHash(value: unknown): string {
  const sort = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sort);
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(node as Record<string, unknown>).sort()) {
        out[key] = sort((node as Record<string, unknown>)[key]);
      }
      return out;
    }
    return node;
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(sort(value)))
    .digest('hex');
}

export class AgentRepository {
  constructor(private readonly db: JobpilotDb) {}

  // -------------------- Scoped Service Tokens --------------------

  createToken(input: {
    label: string;
    scopes: readonly AgentTokenScope[];
    allowedIps?: readonly string[];
    expiresInDays?: number;
  }): { record: AgentServiceTokenRecord; plaintextToken: string } {
    const id = crypto.randomUUID();
    const plaintextToken = `jpa_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = hashAgentSecret(plaintextToken);
    const createdAt = new Date().toISOString();
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
      : null;

    this.db
      .insert(agentServiceTokens)
      .values({
        id,
        label: input.label.trim(),
        tokenHash,
        scopesJson: JSON.stringify(Array.from(new Set(input.scopes))),
        allowedIpsJson: JSON.stringify(input.allowedIps ?? []),
        revokedAt: null,
        expiresAt,
        lastUsedAt: null,
        createdAt,
      })
      .run();

    const record = this.getTokenById(id);
    if (!record) throw new Error('Failed to create agent service token');
    return { record, plaintextToken };
  }

  getTokenById(id: string): AgentServiceTokenRecord | null {
    const row = this.db
      .select()
      .from(agentServiceTokens)
      .where(eq(agentServiceTokens.id, id))
      .get();
    return row ? this.mapToken(row) : null;
  }

  listTokens(): AgentServiceTokenRecord[] {
    return this.db
      .select()
      .from(agentServiceTokens)
      .orderBy(desc(agentServiceTokens.createdAt))
      .all()
      .map((r) => this.mapToken(r));
  }

  verifyToken(plaintextToken: string): AgentServiceTokenRecord | null {
    const trimmed = plaintextToken.trim();
    if (!trimmed) return null;
    const candidateHash = hashAgentSecret(trimmed);
    const row = this.db
      .select()
      .from(agentServiceTokens)
      .where(eq(agentServiceTokens.tokenHash, candidateHash))
      .get();
    if (!row) return null;

    const a = Buffer.from(row.tokenHash, 'hex');
    const b = Buffer.from(candidateHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    if (row.revokedAt) return null;
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return null;

    this.db
      .update(agentServiceTokens)
      .set({ lastUsedAt: new Date().toISOString() })
      .where(eq(agentServiceTokens.id, row.id))
      .run();

    return this.mapToken(row);
  }

  revokeToken(id: string): boolean {
    const res = this.db
      .update(agentServiceTokens)
      .set({ revokedAt: new Date().toISOString() })
      .where(and(eq(agentServiceTokens.id, id), isNull(agentServiceTokens.revokedAt)))
      .run();
    return res.changes > 0;
  }

  private mapToken(row: typeof agentServiceTokens.$inferSelect): AgentServiceTokenRecord {
    return {
      id: row.id,
      label: row.label,
      scopes: JSON.parse(row.scopesJson || '[]') as AgentTokenScope[],
      allowedIps: JSON.parse(row.allowedIpsJson || '[]') as string[],
      revokedAt: row.revokedAt ?? null,
      expiresAt: row.expiresAt ?? null,
      lastUsedAt: row.lastUsedAt ?? null,
      createdAt: row.createdAt,
    };
  }

  // -------------------- Idempotency Keys --------------------

  beginIdempotent(
    idempotencyKey: string,
    actionName: string,
    requestHash: string,
    ttlMs = 24 * 3600_000,
  ):
    | { outcome: 'acquired' }
    | { outcome: 'duplicate_completed'; response: unknown }
    | { outcome: 'in_progress' }
    | { outcome: 'hash_mismatch' } {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    return this.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(agentIdempotency)
        .where(eq(agentIdempotency.idempotencyKey, idempotencyKey))
        .get();

      if (existing) {
        if (new Date(existing.expiresAt).getTime() <= now.getTime()) {
          tx.delete(agentIdempotency)
            .where(eq(agentIdempotency.idempotencyKey, idempotencyKey))
            .run();
        } else if (existing.actionName !== actionName || existing.requestHash !== requestHash) {
          return { outcome: 'hash_mismatch' as const };
        } else if (existing.status === 'completed') {
          return {
            outcome: 'duplicate_completed' as const,
            response: existing.responseJson ? (JSON.parse(existing.responseJson) as unknown) : {},
          };
        } else {
          return { outcome: 'in_progress' as const };
        }
      }

      tx.insert(agentIdempotency)
        .values({
          idempotencyKey,
          actionName,
          requestHash,
          status: 'pending',
          responseJson: null,
          createdAt: nowIso,
          expiresAt,
        })
        .run();

      return { outcome: 'acquired' as const };
    });
  }

  completeIdempotent(idempotencyKey: string, response: unknown): void {
    this.db
      .update(agentIdempotency)
      .set({
        status: 'completed',
        responseJson: JSON.stringify(response),
      })
      .where(eq(agentIdempotency.idempotencyKey, idempotencyKey))
      .run();
  }

  abortIdempotent(idempotencyKey: string): void {
    this.db
      .delete(agentIdempotency)
      .where(
        and(
          eq(agentIdempotency.idempotencyKey, idempotencyKey),
          eq(agentIdempotency.status, 'pending'),
        ),
      )
      .run();
  }

  // -------------------- Async Agent Tasks --------------------

  createTask(input: {
    kind: AgentTaskKind;
    status?: AgentTaskStatus;
    runId?: string | null;
    jobId?: string | null;
    idempotencyKey?: string | null;
    progress?: Record<string, unknown>;
  }): AgentTaskRecord {
    const id = `tsk_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db
      .insert(agentTasks)
      .values({
        id,
        kind: input.kind,
        status: input.status ?? 'queued',
        runId: input.runId ?? null,
        jobId: input.jobId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        progressJson: JSON.stringify(input.progress ?? {}),
        resultSummaryJson: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      })
      .run();
    const created = this.getTask(id);
    if (!created) throw new Error('Failed to create agent task');
    return created;
  }

  getTask(id: string): AgentTaskRecord | null {
    const row = this.db.select().from(agentTasks).where(eq(agentTasks.id, id)).get();
    return row ? this.mapTask(row) : null;
  }

  getTaskByRunId(runId: string): AgentTaskRecord | null {
    const row = this.db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.runId, runId))
      .orderBy(desc(agentTasks.createdAt))
      .limit(1)
      .get();
    return row ? this.mapTask(row) : null;
  }

  updateTask(
    id: string,
    patch: {
      status?: AgentTaskStatus;
      runId?: string | null;
      progress?: Record<string, unknown>;
      resultSummary?: Record<string, unknown> | null;
      error?: string | null;
      finishedAt?: string | null;
    },
  ): AgentTaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    this.db
      .update(agentTasks)
      .set({
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.runId !== undefined ? { runId: patch.runId } : {}),
        ...(patch.progress !== undefined ? { progressJson: JSON.stringify(patch.progress) } : {}),
        ...(patch.resultSummary !== undefined
          ? {
              resultSummaryJson: patch.resultSummary ? JSON.stringify(patch.resultSummary) : null,
            }
          : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(agentTasks.id, id))
      .run();
    return this.getTask(id);
  }

  private mapTask(row: typeof agentTasks.$inferSelect): AgentTaskRecord {
    return {
      id: row.id,
      kind: row.kind as AgentTaskKind,
      status: row.status as AgentTaskStatus,
      runId: row.runId ?? null,
      jobId: row.jobId ?? null,
      idempotencyKey: row.idempotencyKey ?? null,
      progress: JSON.parse(row.progressJson || '{}') as Record<string, unknown>,
      resultSummary: row.resultSummaryJson
        ? (JSON.parse(row.resultSummaryJson) as Record<string, unknown>)
        : null,
      error: row.error ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      finishedAt: row.finishedAt ?? null,
    };
  }

  // -------------------- Proactive Notification Outbox --------------------

  enqueueNotification(input: {
    eventType: AgentNotificationType;
    dedupeKey: string;
    verbatimText: string;
    metadata?: Record<string, unknown>;
  }): { notification: AgentNotificationRecord; created: boolean } {
    const existing = this.db
      .select()
      .from(agentNotifications)
      .where(eq(agentNotifications.dedupeKey, input.dedupeKey))
      .get();
    if (existing) {
      return { notification: this.mapNotification(existing), created: false };
    }

    const id = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db
      .insert(agentNotifications)
      .values({
        id,
        eventType: input.eventType,
        dedupeKey: input.dedupeKey,
        verbatimText: input.verbatimText,
        metadataJson: JSON.stringify(input.metadata ?? {}),
        status: 'pending',
        attempts: 0,
        nextAttemptAt: now,
        deliveredAt: null,
        createdAt: now,
      })
      .run();

    const row = this.db
      .select()
      .from(agentNotifications)
      .where(eq(agentNotifications.id, id))
      .get();
    if (!row) throw new Error('Failed to enqueue notification');
    return { notification: this.mapNotification(row), created: true };
  }

  countDeliveredNotificationsSince(
    sinceIso: string,
    options?: { eventTypes?: readonly AgentNotificationType[] },
  ): number {
    const conds = [
      eq(agentNotifications.status, 'delivered'),
      gte(agentNotifications.deliveredAt, sinceIso),
    ];
    if (options?.eventTypes && options.eventTypes.length > 0) {
      conds.push(inArray(agentNotifications.eventType, [...options.eventTypes]));
    }
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentNotifications)
      .where(and(...conds))
      .get();
    return Number(row?.count ?? 0);
  }

  listDueNotifications(
    limit = 10,
    nowIso = new Date().toISOString(),
    options?: { excludeEventTypes?: readonly AgentNotificationType[] },
  ): AgentNotificationRecord[] {
    const conds = [
      or(eq(agentNotifications.status, 'pending'), eq(agentNotifications.status, 'rate_limited')),
      or(isNull(agentNotifications.nextAttemptAt), lte(agentNotifications.nextAttemptAt, nowIso)),
    ];
    if (options?.excludeEventTypes && options.excludeEventTypes.length > 0) {
      conds.push(notInArray(agentNotifications.eventType, [...options.excludeEventTypes]));
    }
    const rows = this.db
      .select()
      .from(agentNotifications)
      .where(and(...conds))
      .orderBy(agentNotifications.createdAt)
      .limit(limit)
      .all();
    return rows.map((r) => this.mapNotification(r));
  }

  markNotificationsDelivered(ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const now = new Date().toISOString();
    let count = 0;
    this.db.transaction((tx) => {
      for (const id of ids) {
        const res = tx
          .update(agentNotifications)
          .set({ status: 'delivered', deliveredAt: now })
          .where(eq(agentNotifications.id, id))
          .run();
        count += res.changes;
      }
    });
    return count;
  }

  markNotificationRetry(id: string, nextAttemptIso: string, rateLimited = false): void {
    const existing = this.db
      .select()
      .from(agentNotifications)
      .where(eq(agentNotifications.id, id))
      .get();
    if (!existing) return;
    this.db
      .update(agentNotifications)
      .set({
        status: rateLimited ? 'rate_limited' : 'pending',
        attempts: existing.attempts + 1,
        nextAttemptAt: nextAttemptIso,
      })
      .where(eq(agentNotifications.id, id))
      .run();
  }

  private mapNotification(row: typeof agentNotifications.$inferSelect): AgentNotificationRecord {
    return {
      id: row.id,
      eventType: row.eventType as AgentNotificationType,
      dedupeKey: row.dedupeKey,
      verbatimText: row.verbatimText,
      metadata: JSON.parse(row.metadataJson || '{}') as Record<string, unknown>,
      status: row.status as AgentNotificationRecord['status'],
      attempts: row.attempts,
      nextAttemptAt: row.nextAttemptAt ?? null,
      deliveredAt: row.deliveredAt ?? null,
      createdAt: row.createdAt,
    };
  }
}
