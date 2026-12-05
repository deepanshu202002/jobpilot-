import crypto from 'node:crypto';
import { desc, eq, gte, sql } from 'drizzle-orm';
import type { Application, ApplicationMode, ApplicationStatus } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { applications } from '../schema.js';

export class ApplicationRepository {
  constructor(private readonly db: JobpilotDb) {}

  upsert(input: {
    jobId: string;
    tailoredDocumentId?: string | null;
    mode: ApplicationMode;
    status: ApplicationStatus;
    submittedAt?: string | null;
    screenshotPath?: string | null;
    error?: string | null;
  }): Application {
    const existing = this.getByJobId(input.jobId);
    const id = existing?.id ?? crypto.randomUUID();
    this.db
      .insert(applications)
      .values({
        id,
        jobId: input.jobId,
        tailoredDocumentId: input.tailoredDocumentId ?? null,
        mode: input.mode,
        status: input.status,
        submittedAt: input.submittedAt ?? null,
        screenshotPath: input.screenshotPath ?? null,
        error: input.error ?? null,
      })
      .onConflictDoUpdate({
        target: applications.jobId,
        set: {
          tailoredDocumentId: input.tailoredDocumentId ?? null,
          mode: input.mode,
          status: input.status,
          submittedAt: input.submittedAt ?? null,
          screenshotPath: input.screenshotPath ?? null,
          error: input.error ?? null,
        },
      })
      .run();

    const saved = this.getByJobId(input.jobId);
    if (!saved) throw new Error('Failed to upsert application');
    return saved;
  }

  getById(id: string): Application | null {
    const r = this.db.select().from(applications).where(eq(applications.id, id)).get();
    return r ? this.map(r) : null;
  }

  getByJobId(jobId: string): Application | null {
    const r = this.db.select().from(applications).where(eq(applications.jobId, jobId)).get();
    return r ? this.map(r) : null;
  }

  list(): Application[] {
    return this.db
      .select()
      .from(applications)
      .orderBy(desc(applications.submittedAt))
      .all()
      .map((r) => this.map(r));
  }

  countSince(sinceIso: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(applications)
      .where(gte(applications.submittedAt, sinceIso))
      .get();
    return Number(row?.count ?? 0);
  }

  private map(r: typeof applications.$inferSelect): Application {
    return {
      id: r.id,
      jobId: r.jobId,
      tailoredDocumentId: r.tailoredDocumentId ?? null,
      mode: r.mode as ApplicationMode,
      status: r.status as ApplicationStatus,
      submittedAt: r.submittedAt ?? null,
      screenshotPath: r.screenshotPath ?? null,
      error: r.error ?? null,
    };
  }
}
