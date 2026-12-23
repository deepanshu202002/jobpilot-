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
    resumeId?: string | null;
    resumeVersionId?: string | null;
    ats?: string | null;
    submitKey?: string | null;
    confirmationRef?: string | null;
    confirmationCode?: string | null;
    confirmationText?: string | null;
    finalUrl?: string | null;
    answers?: Record<string, string> | null;
    mode: ApplicationMode;
    status: ApplicationStatus;
    startedAt?: string | null;
    submittedAt?: string | null;
    screenshotPath?: string | null;
    error?: string | null;
  }): Application {
    const existing = this.getByJobId(input.jobId);
    const id = existing?.id ?? crypto.randomUUID();
    const answersJson =
      input.answers !== undefined
        ? input.answers
          ? JSON.stringify(input.answers)
          : null
        : existing?.answers
          ? JSON.stringify(existing.answers)
          : null;
    const rowValues = {
      jobId: input.jobId,
      tailoredDocumentId: input.tailoredDocumentId ?? null,
      resumeId: input.resumeId ?? null,
      resumeVersionId: input.resumeVersionId ?? null,
      ats: input.ats ?? null,
      submitKey: input.submitKey ?? null,
      confirmationRef: input.confirmationRef ?? null,
      confirmationCode: input.confirmationCode ?? null,
      confirmationText: input.confirmationText ?? null,
      finalUrl: input.finalUrl ?? null,
      answersJson,
      mode: input.mode,
      status: input.status,
      startedAt: input.startedAt ?? existing?.startedAt ?? new Date().toISOString(),
      submittedAt: input.submittedAt ?? null,
      screenshotPath: input.screenshotPath ?? null,
      error: input.error ?? null,
    };

    if (existing) {
      this.db.update(applications).set(rowValues).where(eq(applications.id, existing.id)).run();
      return this.getById(existing.id)!;
    }

    this.db
      .insert(applications)
      .values({ id, ...rowValues })
      .run();

    const saved = this.getById(id);
    if (!saved) throw new Error('Failed to upsert application');
    return saved;
  }

  /**
   * Claims an open application row before opening any browser.
   * Relies on partial unique index uq_applications_job_open (failed/withdrawn rows allow retry).
   */
  claimApplication(input: {
    jobId: string;
    ats: string;
    resumeId?: string | null;
    resumeVersionId?: string | null;
    submitKey: string;
    mode?: ApplicationMode;
  }): Application | null {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      this.db
        .insert(applications)
        .values({
          id,
          jobId: input.jobId,
          ats: input.ats,
          resumeId: input.resumeId ?? null,
          resumeVersionId: input.resumeVersionId ?? null,
          submitKey: input.submitKey,
          mode: input.mode ?? 'dry_run',
          status: 'claimed',
          startedAt: now,
        })
        .run();
      return this.getById(id);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      const msg = err instanceof Error ? err.message : String(err);
      if (code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/i.test(msg)) {
        return null;
      }
      throw err;
    }
  }

  updateState(
    id: string,
    patch: Partial<{
      status: ApplicationStatus;
      mode: ApplicationMode;
      answers: Record<string, string> | null;
      confirmationRef: string | null;
      confirmationCode: string | null;
      confirmationText: string | null;
      finalUrl: string | null;
      submittedAt: string | null;
      screenshotPath: string | null;
      error: string | null;
    }>,
  ): Application | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const setValues: Record<string, unknown> = {};
    if (patch.status !== undefined) setValues.status = patch.status;
    if (patch.mode !== undefined) setValues.mode = patch.mode;
    if (patch.answers !== undefined) {
      setValues.answersJson = patch.answers ? JSON.stringify(patch.answers) : null;
    }
    if (patch.confirmationRef !== undefined) setValues.confirmationRef = patch.confirmationRef;
    if (patch.confirmationCode !== undefined) setValues.confirmationCode = patch.confirmationCode;
    if (patch.confirmationText !== undefined) setValues.confirmationText = patch.confirmationText;
    if (patch.finalUrl !== undefined) setValues.finalUrl = patch.finalUrl;
    if (patch.submittedAt !== undefined) setValues.submittedAt = patch.submittedAt;
    if (patch.screenshotPath !== undefined) setValues.screenshotPath = patch.screenshotPath;
    if (patch.error !== undefined) setValues.error = patch.error;
    if (Object.keys(setValues).length === 0) return existing;
    this.db.update(applications).set(setValues).where(eq(applications.id, id)).run();
    return this.getById(id);
  }

  /**
   * Startup reconciliation for crashed applications:
   * - 'claimed' (browser never clicked submit) -> 'failed' (safe to retry)
   * - 'filling' / 'submitting' / 'submitted' -> check portal if possible; if unprovable or blank form, mark 'unconfirmed' (NEVER 'failed', NEVER auto-retry)
   */
  async reconcileStuckApplications(options?: {
    maxAgeMs?: number;
    nowMs?: number;
    checkPortalStatus?: (app: Application) => Promise<'confirmed' | 'blank_or_unknown'>;
  }): Promise<Array<{ id: string; fromStatus: ApplicationStatus; toStatus: ApplicationStatus }>> {
    const nowMs = options?.nowMs ?? Date.now();
    const maxAgeMs = options?.maxAgeMs ?? 3_600_000;
    const rows = this.list();
    const changes: Array<{
      id: string;
      fromStatus: ApplicationStatus;
      toStatus: ApplicationStatus;
    }> = [];

    for (const app of rows) {
      if (
        app.status !== 'claimed' &&
        app.status !== 'filling' &&
        app.status !== 'submitting' &&
        app.status !== 'submitted'
      ) {
        continue;
      }
      const refIso = app.submittedAt ?? app.startedAt;
      const ageMs = refIso ? nowMs - Date.parse(refIso) : maxAgeMs + 1;
      if (!Number.isFinite(ageMs) || ageMs < maxAgeMs) continue;

      if (app.status === 'claimed') {
        this.updateState(app.id, {
          status: 'failed',
          error: 'Crash during claim before browser submission; safe to retry.',
        });
        changes.push({ id: app.id, fromStatus: app.status, toStatus: 'failed' });
        continue;
      }

      const checkResult = options?.checkPortalStatus
        ? await options.checkPortalStatus(app).catch(() => 'blank_or_unknown' as const)
        : 'blank_or_unknown';
      const nextStatus: ApplicationStatus =
        checkResult === 'confirmed' ? 'confirmed' : 'unconfirmed';
      this.updateState(app.id, {
        status: nextStatus,
        error:
          nextStatus === 'unconfirmed'
            ? 'Crash/unconfirmed after filling or submitting; blank or unknown portal state stays unconfirmed.'
            : null,
      });
      changes.push({ id: app.id, fromStatus: app.status, toStatus: nextStatus });
    }
    return changes;
  }

  getById(id: string): Application | null {
    const r = this.db.select().from(applications).where(eq(applications.id, id)).get();
    return r ? this.map(r) : null;
  }

  getByJobId(jobId: string): Application | null {
    const r = this.db
      .select()
      .from(applications)
      .where(eq(applications.jobId, jobId))
      .orderBy(desc(applications.startedAt), desc(applications.submittedAt))
      .get();
    return r ? this.map(r) : null;
  }

  list(): Application[] {
    return this.db
      .select()
      .from(applications)
      .orderBy(desc(applications.submittedAt), desc(applications.startedAt))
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
    let answers: Record<string, string> | null = null;
    if (r.answersJson) {
      try {
        answers = JSON.parse(r.answersJson) as Record<string, string>;
      } catch {
        answers = null;
      }
    }
    return {
      id: r.id,
      jobId: r.jobId,
      tailoredDocumentId: r.tailoredDocumentId ?? null,
      resumeId: r.resumeId ?? null,
      resumeVersionId: r.resumeVersionId ?? null,
      ats: r.ats ?? null,
      submitKey: r.submitKey ?? null,
      confirmationRef: r.confirmationRef ?? null,
      confirmationCode: r.confirmationCode ?? null,
      confirmationText: r.confirmationText ?? null,
      finalUrl: r.finalUrl ?? null,
      answers,
      mode: r.mode as ApplicationMode,
      status: r.status as ApplicationStatus,
      startedAt: r.startedAt ?? null,
      submittedAt: r.submittedAt ?? null,
      screenshotPath: r.screenshotPath ?? null,
      error: r.error ?? null,
    };
  }
}
