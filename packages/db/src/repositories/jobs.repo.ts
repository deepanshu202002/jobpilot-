import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, like, or, sql } from 'drizzle-orm';
import type {
  Job,
  JobQuery,
  JobScore,
  JobStatus,
  TailoredContent,
  TailoredDocument,
  ValidationStatus,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { jobScores, jobs, tailoredDocuments } from '../schema.js';

export interface CreateJobInput {
  id?: string;
  source: string;
  externalId: string;
  url: string;
  company: string;
  title: string;
  location: string;
  remote: boolean;
  description: string;
  salaryText?: string | null;
  postedAt?: string | null;
  fetchedAt?: string;
  dedupeHash: string;
  status?: JobStatus;
}

export class JobRepository {
  constructor(private readonly db: JobpilotDb) {}

  upsertByDedupeHash(input: CreateJobInput): { job: Job; inserted: boolean } {
    const existing = this.db.select().from(jobs).where(eq(jobs.dedupeHash, input.dedupeHash)).get();
    if (existing) {
      return { job: this.mapJob(existing), inserted: false };
    }

    const id = input.id ?? crypto.randomUUID();
    const fetchedAt = input.fetchedAt ?? new Date().toISOString();
    this.db
      .insert(jobs)
      .values({
        id,
        source: input.source,
        externalId: input.externalId,
        url: input.url,
        company: input.company,
        title: input.title,
        location: input.location,
        remote: input.remote,
        description: input.description,
        salaryText: input.salaryText ?? null,
        postedAt: input.postedAt ?? null,
        fetchedAt,
        dedupeHash: input.dedupeHash,
        status: input.status ?? 'new',
      })
      .run();

    const created = this.getById(id);
    if (!created) throw new Error('Failed to create job');
    return { job: created, inserted: true };
  }

  getById(id: string): Job | null {
    const row = this.db.select().from(jobs).where(eq(jobs.id, id)).get();
    return row ? this.mapJob(row) : null;
  }

  list(query: Partial<JobQuery> = {}): {
    items: Array<Job & { latestScore: JobScore | null }>;
    total: number;
  } {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const conditions = [];

    if (query.status) {
      conditions.push(eq(jobs.status, query.status));
    }
    if (query.source) {
      conditions.push(eq(jobs.source, query.source));
    }
    if (query.search && query.search.trim().length > 0) {
      const pattern = `%${query.search.trim()}%`;
      conditions.push(
        or(like(jobs.title, pattern), like(jobs.company, pattern), like(jobs.location, pattern)),
      );
    }

    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
    const allMatching = whereExpr
      ? this.db.select().from(jobs).where(whereExpr).all()
      : this.db.select().from(jobs).all();

    const withScores = allMatching.map((row) => {
      const mapped = this.mapJob(row);
      const latestScore = this.getLatestScore(mapped.id);
      return { ...mapped, latestScore };
    });

    const filtered =
      query.minScore !== undefined
        ? withScores.filter((item) => (item.latestScore?.score ?? -1) >= query.minScore!)
        : withScores;

    const sortDir = query.sortDir ?? 'desc';
    const mult = sortDir === 'asc' ? 1 : -1;
    const sortBy = query.sortBy ?? 'fetchedAt';

    filtered.sort((a, b) => {
      if (sortBy === 'score') {
        return ((a.latestScore?.score ?? -1) - (b.latestScore?.score ?? -1)) * mult;
      }
      if (sortBy === 'company') {
        return a.company.localeCompare(b.company) * mult;
      }
      if (sortBy === 'postedAt') {
        return (a.postedAt ?? '').localeCompare(b.postedAt ?? '') * mult;
      }
      return a.fetchedAt.localeCompare(b.fetchedAt) * mult;
    });

    const total = filtered.length;
    const start = (page - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);
    return { items, total };
  }

  updateStatus(id: string, status: JobStatus): Job | null {
    this.db.update(jobs).set({ status }).where(eq(jobs.id, id)).run();
    return this.getById(id);
  }

  addScore(input: {
    jobId: string;
    resumeId: string | null;
    score: number;
    reasons: string[];
    hardMismatches: string[];
    model: string;
  }): JobScore {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .insert(jobScores)
      .values({
        id,
        jobId: input.jobId,
        resumeId: input.resumeId,
        score: input.score,
        reasonsJson: JSON.stringify(input.reasons),
        hardMismatchesJson: JSON.stringify(input.hardMismatches),
        model: input.model,
        createdAt,
      })
      .run();

    return {
      id,
      jobId: input.jobId,
      resumeId: input.resumeId,
      score: input.score,
      reasons: input.reasons,
      hardMismatches: input.hardMismatches,
      model: input.model,
      createdAt,
    };
  }

  getLatestScore(jobId: string): JobScore | null {
    const row = this.db
      .select()
      .from(jobScores)
      .where(eq(jobScores.jobId, jobId))
      .orderBy(desc(jobScores.createdAt))
      .limit(1)
      .get();
    if (!row) return null;
    return {
      id: row.id,
      jobId: row.jobId,
      resumeId: row.resumeId ?? null,
      score: row.score,
      reasons: JSON.parse(row.reasonsJson || '[]') as string[],
      hardMismatches: JSON.parse(row.hardMismatchesJson || '[]') as string[],
      model: row.model,
      createdAt: row.createdAt,
    };
  }

  createTailoredDocument(input: {
    jobId: string;
    resumeId: string;
    resumePdfPath?: string | null;
    coverLetterPdfPath?: string | null;
    content: TailoredContent;
    factIds: string[];
    validationStatus: ValidationStatus;
  }): TailoredDocument & { isStale: boolean } {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .insert(tailoredDocuments)
      .values({
        id,
        jobId: input.jobId,
        resumeId: input.resumeId,
        resumePdfPath: input.resumePdfPath ?? null,
        coverLetterPdfPath: input.coverLetterPdfPath ?? null,
        contentJson: JSON.stringify(input.content),
        factIdsJson: JSON.stringify(input.factIds),
        validationStatus: input.validationStatus,
        isStale: false,
        createdAt,
      })
      .run();

    return {
      id,
      jobId: input.jobId,
      resumeId: input.resumeId,
      resumePdfPath: input.resumePdfPath ?? null,
      coverLetterPdfPath: input.coverLetterPdfPath ?? null,
      content: input.content,
      factIds: input.factIds,
      validationStatus: input.validationStatus,
      isStale: false,
      createdAt,
    };
  }

  getLatestTailoredDocument(jobId: string): (TailoredDocument & { isStale: boolean }) | null {
    const row = this.db
      .select()
      .from(tailoredDocuments)
      .where(eq(tailoredDocuments.jobId, jobId))
      .orderBy(desc(tailoredDocuments.createdAt))
      .limit(1)
      .get();
    if (!row) return null;
    return {
      id: row.id,
      jobId: row.jobId,
      resumeId: row.resumeId,
      resumePdfPath: row.resumePdfPath ?? null,
      coverLetterPdfPath: row.coverLetterPdfPath ?? null,
      content: JSON.parse(row.contentJson) as TailoredContent,
      factIds: JSON.parse(row.factIdsJson || '[]') as string[],
      validationStatus: row.validationStatus as ValidationStatus,
      isStale: row.isStale,
      createdAt: row.createdAt,
    };
  }

  countByStatus(): Record<string, number> {
    const rows = this.db
      .select({ status: jobs.status, count: sql<number>`count(*)` })
      .from(jobs)
      .groupBy(jobs.status)
      .all();
    const out: Record<string, number> = {};
    for (const r of rows) {
      out[r.status] = Number(r.count);
    }
    return out;
  }

  listRecentByStatus(status: JobStatus, limit = 50): Job[] {
    return this.db
      .select()
      .from(jobs)
      .where(eq(jobs.status, status))
      .orderBy(asc(jobs.fetchedAt))
      .limit(limit)
      .all()
      .map((r) => this.mapJob(r));
  }

  countFetchedSince(sinceIso: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(gte(jobs.fetchedAt, sinceIso))
      .get();
    return Number(row?.count ?? 0);
  }

  private mapJob(row: typeof jobs.$inferSelect): Job {
    return {
      id: row.id,
      source: row.source,
      externalId: row.externalId,
      url: row.url,
      company: row.company,
      title: row.title,
      location: row.location,
      remote: row.remote,
      description: row.description,
      salaryText: row.salaryText ?? null,
      postedAt: row.postedAt ?? null,
      fetchedAt: row.fetchedAt,
      dedupeHash: row.dedupeHash,
      status: row.status as JobStatus,
    };
  }
}
