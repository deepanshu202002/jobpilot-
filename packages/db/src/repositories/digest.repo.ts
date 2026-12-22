import crypto from 'node:crypto';
import { asc, desc, eq } from 'drizzle-orm';
import type { DigestPickItem, DigestRecord, DigestSummary } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { agentDigestItems, agentDigests } from '../schema.js';

export type DigestResolveResult =
  | { status: 'ok'; digest: DigestRecord; item: DigestPickItem }
  | { status: 'no_digest' }
  | { status: 'expired'; digest: DigestRecord }
  | { status: 'item_not_found'; digest: DigestRecord };

export class DigestRepository {
  constructor(private readonly db: JobpilotDb) {}

  saveDigest(input: {
    runId?: string | null;
    kind?: 'run' | 'daily' | 'filtered';
    summary: DigestSummary;
    items: DigestPickItem[];
    messages: string[];
    ttlHours?: number;
  }): DigestRecord {
    const id = `dg_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + (input.ttlHours ?? 48) * 3_600_000).toISOString();

    this.db.transaction((tx) => {
      tx.insert(agentDigests)
        .values({
          id,
          runId: input.runId ?? null,
          kind: input.kind ?? 'run',
          summaryJson: JSON.stringify(input.summary),
          messagesJson: JSON.stringify(input.messages),
          expiresAt,
          createdAt,
        })
        .run();

      for (const item of input.items) {
        tx.insert(agentDigestItems)
          .values({
            id: `dgi_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            digestId: id,
            itemNumber: item.itemNumber,
            jobId: item.jobId,
            score: item.score !== null ? Math.round(item.score) : null,
            band: item.band,
            postedFriendly: item.postedFriendly,
            snapshotJson: JSON.stringify({
              title: item.title,
              company: item.company,
              location: item.location,
              remote: item.remote,
              source: item.source,
              url: item.url,
              roleFamily: item.roleFamily,
              seniority: item.seniority,
            }),
            expiresAt,
          })
          .run();
      }
    });

    return {
      id,
      runId: input.runId ?? null,
      kind: input.kind ?? 'run',
      summary: input.summary,
      items: input.items,
      messages: input.messages,
      expiresAt,
      createdAt,
    };
  }

  private mapDigestRow(row: typeof agentDigests.$inferSelect): DigestRecord {
    const itemRows = this.db
      .select()
      .from(agentDigestItems)
      .where(eq(agentDigestItems.digestId, row.id))
      .orderBy(asc(agentDigestItems.itemNumber))
      .all();

    const items: DigestPickItem[] = itemRows.map((ir) => {
      const snap = JSON.parse(ir.snapshotJson || '{}') as {
        title?: string;
        company?: string;
        location?: string;
        remote?: boolean;
        source?: string;
        url?: string;
        roleFamily?: string;
        seniority?: string;
      };
      return {
        itemNumber: ir.itemNumber,
        jobId: ir.jobId,
        title: snap.title ?? '',
        company: snap.company ?? '',
        location: snap.location ?? '',
        remote: Boolean(snap.remote),
        source: snap.source ?? '',
        url: snap.url ?? '',
        score: ir.score ?? null,
        band: (ir.band === 'review' ? 'review' : 'apply') as 'apply' | 'review',
        postedFriendly: ir.postedFriendly,
        roleFamily: snap.roleFamily ?? 'general',
        seniority: snap.seniority ?? 'unknown',
      };
    });

    return {
      id: row.id,
      runId: row.runId ?? null,
      kind: (row.kind as DigestRecord['kind']) || 'run',
      summary: JSON.parse(row.summaryJson) as DigestSummary,
      items,
      messages: JSON.parse(row.messagesJson || '[]') as string[],
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }

  getById(id: string): DigestRecord | null {
    const row = this.db.select().from(agentDigests).where(eq(agentDigests.id, id)).get();
    return row ? this.mapDigestRow(row) : null;
  }

  getByRunId(runId: string): DigestRecord | null {
    const row = this.db
      .select()
      .from(agentDigests)
      .where(eq(agentDigests.runId, runId))
      .orderBy(desc(agentDigests.createdAt))
      .limit(1)
      .get();
    return row ? this.mapDigestRow(row) : null;
  }

  getLatest(options?: { includeExpired?: boolean; nowMs?: number }): DigestRecord | null {
    const rows = this.db
      .select()
      .from(agentDigests)
      .orderBy(desc(agentDigests.createdAt))
      .limit(5)
      .all();
    if (rows.length === 0) return null;
    const nowMs = options?.nowMs ?? Date.now();
    for (const r of rows) {
      if (options?.includeExpired || Date.parse(r.expiresAt) > nowMs) {
        return this.mapDigestRow(r);
      }
    }
    return null;
  }

  resolveItemNumber(
    itemNumber: number,
    options?: { digestId?: string; nowMs?: number },
  ): DigestResolveResult {
    const nowMs = options?.nowMs ?? Date.now();
    const digest = options?.digestId
      ? this.getById(options.digestId)
      : this.getLatest({ includeExpired: true, nowMs });
    if (!digest) {
      return { status: 'no_digest' };
    }
    if (Date.parse(digest.expiresAt) <= nowMs) {
      return { status: 'expired', digest };
    }
    const item = digest.items.find((i) => i.itemNumber === itemNumber);
    if (!item) {
      return { status: 'item_not_found', digest };
    }
    return { status: 'ok', digest, item };
  }
}
