import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type {
  AccountConnectionRecord,
  ConnectionStatus,
  ConnectionType,
  TakeoverSessionRecord,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { accountConnections, takeoverSessions } from '../schema.js';

export class AccountConnectionsRepository {
  constructor(private readonly db: JobpilotDb) {}

  get(provider: string): AccountConnectionRecord | null {
    const row = this.db
      .select()
      .from(accountConnections)
      .where(eq(accountConnections.provider, provider))
      .get();
    return row ? this.map(row) : null;
  }

  list(): AccountConnectionRecord[] {
    return this.db
      .select()
      .from(accountConnections)
      .all()
      .map((r) => this.map(r));
  }

  upsertState(input: {
    provider: string;
    connectionType: ConnectionType;
    status: ConnectionStatus;
    accountLabel?: string | null;
    scopes?: readonly string[];
    pendingAuthUrl?: string | null;
    pendingTaskIds?: readonly string[];
    lastCheckedAt?: string | null;
    lastError?: string | null;
    expiresAt?: string | null;
    metadata?: Record<string, unknown>;
  }): AccountConnectionRecord {
    const existing = this.get(input.provider);
    const now = new Date().toISOString();

    const accountLabel =
      input.accountLabel !== undefined ? input.accountLabel : (existing?.accountLabel ?? null);
    const scopes =
      input.scopes !== undefined ? Array.from(new Set(input.scopes)) : (existing?.scopes ?? []);
    const pendingAuthUrl =
      input.pendingAuthUrl !== undefined
        ? input.pendingAuthUrl
        : (existing?.pendingAuthUrl ?? null);
    const pendingTaskIds =
      input.pendingTaskIds !== undefined
        ? Array.from(new Set(input.pendingTaskIds))
        : (existing?.pendingTaskIds ?? []);
    const lastCheckedAt =
      input.lastCheckedAt !== undefined
        ? input.lastCheckedAt
        : (existing?.lastCheckedAt ?? now);
    const lastError =
      input.lastError !== undefined ? input.lastError : (existing?.lastError ?? null);
    const expiresAt =
      input.expiresAt !== undefined ? input.expiresAt : (existing?.expiresAt ?? null);
    const metadata =
      input.metadata !== undefined ? input.metadata : (existing?.metadata ?? {});

    this.db
      .insert(accountConnections)
      .values({
        provider: input.provider,
        connectionType: input.connectionType,
        status: input.status,
        accountLabel,
        scopesJson: JSON.stringify(scopes),
        pendingAuthUrl,
        pendingTaskIdsJson: JSON.stringify(pendingTaskIds),
        lastCheckedAt,
        lastError,
        expiresAt,
        metadataJson: JSON.stringify(metadata),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: accountConnections.provider,
        set: {
          connectionType: input.connectionType,
          status: input.status,
          accountLabel,
          scopesJson: JSON.stringify(scopes),
          pendingAuthUrl,
          pendingTaskIdsJson: JSON.stringify(pendingTaskIds),
          lastCheckedAt,
          lastError,
          expiresAt,
          metadataJson: JSON.stringify(metadata),
          updatedAt: now,
        },
      })
      .run();

    const saved = this.get(input.provider);
    if (!saved) throw new Error(`Failed to persist account connection "${input.provider}"`);
    return saved;
  }

  attachPendingTask(
    provider: string,
    connectionType: ConnectionType,
    taskId: string,
  ): AccountConnectionRecord {
    const existing = this.get(provider);
    const taskIds = Array.from(new Set([...(existing?.pendingTaskIds ?? []), taskId]));
    return this.upsertState({
      provider,
      connectionType: existing?.connectionType ?? connectionType,
      status: existing?.status ?? 'pending',
      pendingTaskIds: taskIds,
    });
  }

  drainPendingTasks(provider: string): string[] {
    return this.db.transaction((tx) => {
      const row = tx
        .select()
        .from(accountConnections)
        .where(eq(accountConnections.provider, provider))
        .get();
      if (!row) return [];
      const ids = JSON.parse(row.pendingTaskIdsJson || '[]') as string[];
      if (ids.length === 0) return [];
      tx.update(accountConnections)
        .set({ pendingTaskIdsJson: '[]', updatedAt: new Date().toISOString() })
        .where(eq(accountConnections.provider, provider))
        .run();
      return ids;
    });
  }

  // -------------------- Human Takeover Sessions --------------------

  createTakeover(input: {
    provider: string;
    taskId?: string | null;
    jobId?: string | null;
    reason: TakeoverSessionRecord['reason'];
    targetUrl: string;
    detail?: string;
    screenshotPath?: string | null;
  }): TakeoverSessionRecord {
    const id = `tkv_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const now = new Date().toISOString();
    this.db
      .insert(takeoverSessions)
      .values({
        id,
        provider: input.provider,
        taskId: input.taskId ?? null,
        jobId: input.jobId ?? null,
        reason: input.reason,
        targetUrl: input.targetUrl,
        status: 'waiting_for_human',
        detail: input.detail ?? '',
        screenshotPath: input.screenshotPath ?? null,
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
      })
      .run();
    const created = this.getTakeover(id);
    if (!created) throw new Error('Failed to create takeover session');
    return created;
  }

  getTakeover(id: string): TakeoverSessionRecord | null {
    const row = this.db
      .select()
      .from(takeoverSessions)
      .where(eq(takeoverSessions.id, id))
      .get();
    return row ? this.mapTakeover(row) : null;
  }

  listTakeovers(status?: TakeoverSessionRecord['status']): TakeoverSessionRecord[] {
    const base = this.db.select().from(takeoverSessions);
    const rows = status
      ? base.where(eq(takeoverSessions.status, status)).orderBy(desc(takeoverSessions.updatedAt)).all()
      : base.orderBy(desc(takeoverSessions.updatedAt)).all();
    return rows.map((r) => this.mapTakeover(r));
  }

  updateTakeoverStatus(
    id: string,
    status: TakeoverSessionRecord['status'],
    detail?: string,
  ): TakeoverSessionRecord | null {
    const existing = this.getTakeover(id);
    if (!existing) return null;
    const terminal = status === 'completed' || status === 'cancelled' || status === 'failed';
    const now = new Date().toISOString();
    this.db
      .update(takeoverSessions)
      .set({
        status,
        ...(detail !== undefined ? { detail } : {}),
        updatedAt: now,
        ...(terminal ? { resolvedAt: now } : {}),
      })
      .where(eq(takeoverSessions.id, id))
      .run();
    return this.getTakeover(id);
  }

  private mapTakeover(row: typeof takeoverSessions.$inferSelect): TakeoverSessionRecord {
    return {
      id: row.id,
      provider: row.provider,
      taskId: row.taskId ?? null,
      jobId: row.jobId ?? null,
      reason: row.reason as TakeoverSessionRecord['reason'],
      targetUrl: row.targetUrl,
      status: row.status as TakeoverSessionRecord['status'],
      detail: row.detail,
      screenshotPath: row.screenshotPath ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      resolvedAt: row.resolvedAt ?? null,
    };
  }

  private map(row: typeof accountConnections.$inferSelect): AccountConnectionRecord {
    return {
      provider: row.provider,
      connectionType: row.connectionType as ConnectionType,
      status: row.status as ConnectionStatus,
      accountLabel: row.accountLabel ?? null,
      scopes: JSON.parse(row.scopesJson || '[]') as string[],
      pendingAuthUrl: row.pendingAuthUrl ?? null,
      pendingTaskIds: JSON.parse(row.pendingTaskIdsJson || '[]') as string[],
      lastCheckedAt: row.lastCheckedAt ?? null,
      lastError: row.lastError ?? null,
      expiresAt: row.expiresAt ?? null,
      metadata: JSON.parse(row.metadataJson || '{}') as Record<string, unknown>,
      updatedAt: row.updatedAt,
    };
  }
}
