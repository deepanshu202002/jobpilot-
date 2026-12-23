import crypto from 'node:crypto';
import { and, desc, eq, gte, inArray, like, notInArray, or, sql } from 'drizzle-orm';
import {
  type AlternateJobLink,
  type DocumentGenerationStatus,
  type GateResult,
  type Job,
  type JobMatchFeedback,
  type JobQuery,
  type JobRequirements,
  type JobScore,
  type JobStatus,
  type MatchExplanation,
  type RequirementMatchRow,
  type RubricSubScores,
  type TailoredContent,
  type TailoredDocument,
  type ValidationStatus,
  canonicalizeJobUrl,
  cleanJobFieldText,
  computeCleanDedupeHash,
  inferJobExperienceMeta,
  isLocationRejectedJob,
  matchesExperienceFilter,
  matchesLocationFilter,
  parsePostedDateWithText,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { jobRequirementsCache, jobScores, jobSources, jobs, tailoredDocuments } from '../schema.js';

export interface ScoreDetailsPayload {
  requirements?: JobRequirements | null;
  gate?: GateResult | null;
  requirementTable?: RequirementMatchRow[];
  subScores?: RubricSubScores | null;
  matchExplanation?: MatchExplanation | null;
  feedback?: JobMatchFeedback | null;
}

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
  sourcePostedText?: string | null;
  fetchedAt?: string;
  dedupeHash: string;
  status?: JobStatus;
  searchQuery?: string | null;
  alternateLinks?: AlternateJobLink[];
}

export class JobRepository {
  constructor(private readonly db: JobpilotDb) {}

  private normalizeRolePart(val: string): string {
    return val
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private tokenSet(text: string): Set<string> {
    return new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3),
    );
  }

  private descriptionSimilarity(a: string, b: string): number {
    const ta = this.tokenSet(a.slice(0, 2500));
    const tb = this.tokenSet(b.slice(0, 2500));
    if (ta.size < 8 || tb.size < 8) return 0;
    let hits = 0;
    for (const t of ta) {
      if (tb.has(t)) hits += 1;
    }
    const union = ta.size + tb.size - hits;
    return union > 0 ? hits / union : 0;
  }

  private titleWordsOverlap(normA: string, normB: string): number {
    const wa = new Set(normA.split(' ').filter((w) => w.length >= 2));
    const wb = new Set(normB.split(' ').filter((w) => w.length >= 2));
    if (wa.size === 0 || wb.size === 0) return 0;
    let hits = 0;
    for (const w of wa) {
      if (wb.has(w)) hits += 1;
    }
    return hits / Math.max(wa.size, wb.size);
  }

  private mergeAlternateSource(existing: typeof jobs.$inferSelect, input: CreateJobInput): Job {
    let links: AlternateJobLink[] = [];
    try {
      links = JSON.parse(existing.alternateLinksJson || '[]') as AlternateJobLink[];
    } catch {
      links = [];
    }
    const alreadyTracked = existing.url === input.url || links.some((l) => l.url === input.url);
    if (!alreadyTracked) {
      links.push({
        source: input.source,
        url: input.url,
        fetchedAt: input.fetchedAt ?? new Date().toISOString(),
      });
      this.db
        .update(jobs)
        .set({ alternateLinksJson: JSON.stringify(links) })
        .where(eq(jobs.id, existing.id))
        .run();
      const updated = this.getById(existing.id);
      if (updated) return updated;
    }
    return this.mapJob(existing);
  }

  upsertByDedupeHash(rawInput: CreateJobInput): {
    job: Job;
    inserted: boolean;
    dedupeReason?: string;
  } {
    const cleanUrl = canonicalizeJobUrl(rawInput.url);
    const cleanCompany = cleanJobFieldText(rawInput.company, 'company') || rawInput.company.trim();
    const cleanTitle = cleanJobFieldText(rawInput.title, 'title') || rawInput.title.trim();
    const cleanLocation = cleanJobFieldText(rawInput.location, 'location');
    const cleanDescription = cleanJobFieldText(rawInput.description, 'snippet');
    const cleanHash = computeCleanDedupeHash(cleanCompany, cleanTitle, cleanLocation, cleanUrl);
    const parsedDate = rawInput.postedAt
      ? {
          postedAt: rawInput.postedAt,
          sourcePostedText: rawInput.sourcePostedText ?? rawInput.postedAt.slice(0, 10),
        }
      : parsePostedDateWithText(rawInput.sourcePostedText);
    const input: CreateJobInput = {
      ...rawInput,
      url: cleanUrl,
      company: cleanCompany,
      title: cleanTitle,
      location: cleanLocation,
      description: cleanDescription,
      postedAt: parsedDate.postedAt,
      sourcePostedText: parsedDate.sourcePostedText,
      dedupeHash: cleanHash,
      status: rawInput.status ?? 'new',
    };
    const existingHash = this.db
      .select()
      .from(jobs)
      .where(eq(jobs.dedupeHash, input.dedupeHash))
      .get();
    if (existingHash) {
      return {
        job: this.mergeAlternateSource(existingHash, input),
        inserted: false,
        dedupeReason: 'dedupe_hash',
      };
    }

    const existingUrl = this.db.select().from(jobs).where(eq(jobs.url, input.url)).get();
    if (existingUrl) {
      return {
        job: this.mergeAlternateSource(existingUrl, input),
        inserted: false,
        dedupeReason: 'canonical_url',
      };
    }

    // Company-indexed intelligent duplicate detection across ALL matching company records:
    // merges identical roles (or nearly identical titles + high JD overlap) without merging different positions.
    const targetCompany = this.normalizeRolePart(input.company);
    const targetTitle = this.normalizeRolePart(input.title);
    const targetLoc = this.normalizeRolePart(input.location || '');
    if (targetCompany && targetTitle) {
      const firstWord = targetCompany.split(' ')[0] ?? targetCompany;
      const companyRows =
        firstWord.length >= 2
          ? this.db
              .select()
              .from(jobs)
              .where(like(sql`lower(${jobs.company})`, `%${firstWord}%`))
              .all()
          : this.db.select().from(jobs).orderBy(desc(jobs.fetchedAt)).limit(600).all();

      const sameCompany = companyRows.filter(
        (c) => this.normalizeRolePart(c.company) === targetCompany,
      );

      for (const cand of sameCompany) {
        const candTitle = this.normalizeRolePart(cand.title);
        const exactTitleMatch = candTitle === targetTitle;
        if (exactTitleMatch) {
          const candLoc = this.normalizeRolePart(cand.location || '');
          const compatibleLocation =
            !targetLoc ||
            !candLoc ||
            targetLoc === candLoc ||
            targetLoc.includes(candLoc) ||
            candLoc.includes(targetLoc) ||
            (input.remote && cand.remote);
          if (
            compatibleLocation ||
            this.descriptionSimilarity(cand.description, input.description) >= 0.6
          ) {
            return {
              job: this.mergeAlternateSource(cand, input),
              inserted: false,
              dedupeReason: 'company_title_location',
            };
          }
        } else if (this.titleWordsOverlap(candTitle, targetTitle) >= 0.65) {
          const sim = this.descriptionSimilarity(cand.description, input.description);
          if (sim >= 0.72) {
            return {
              job: this.mergeAlternateSource(cand, input),
              inserted: false,
              dedupeReason: 'description_similarity',
            };
          }
        }
      }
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
        sourcePostedText: input.sourcePostedText ?? null,
        fetchedAt,
        dedupeHash: input.dedupeHash,
        status: input.status ?? 'new',
        searchQuery: input.searchQuery ?? null,
        alternateLinksJson: JSON.stringify(input.alternateLinks ?? []),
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

  resolveRef(ref: string): Job | null {
    const trimmed = ref.trim();
    if (!trimmed) return null;
    const exact = this.getById(trimmed);
    if (exact) return exact;
    const prefix = trimmed.replace(/^J-/i, '').toLowerCase();
    if (prefix.length < 4) return null;
    const rows = this.db
      .select()
      .from(jobs)
      .where(like(jobs.id, `${prefix}%`))
      .limit(2)
      .all();
    return rows.length === 1 ? this.mapJob(rows[0]!) : null;
  }

  list(query: Partial<JobQuery> = {}): {
    items: Array<Job & { latestScore: JobScore | null }>;
    total: number;
  } {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const conditions = [];

    if (query.status === 'rejected_all') {
      conditions.push(
        inArray(jobs.status, ['rejected_gate', 'below_threshold', 'skipped', 'failed']),
      );
    } else if (query.status === 'non_rejected') {
      conditions.push(
        notInArray(jobs.status, [
          'rejected_gate',
          'below_threshold',
          'skipped',
          'failed',
          'expired',
        ]),
      );
    } else if (query.status) {
      conditions.push(eq(jobs.status, query.status));
    }
    if (query.source) {
      const sourceList = query.source
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (sourceList.length === 1) {
        conditions.push(eq(jobs.source, sourceList[0]!));
      } else if (sourceList.length > 1) {
        conditions.push(inArray(jobs.source, sourceList));
      }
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

    const parseBound = (raw: string | undefined, endOfDay: boolean): number | null => {
      if (!raw) return null;
      const trimmed = raw.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        return Date.parse(endOfDay ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`);
      }
      const ts = Date.parse(trimmed);
      return Number.isNaN(ts) ? null : ts;
    };

    const ageCutoffMs =
      query.maxAgeDays !== undefined ? Date.now() - query.maxAgeDays * 86_400_000 : null;
    const fetchedFromMs = parseBound(query.fetchedFrom, false);
    const fetchedToMs = parseBound(query.fetchedTo, true);
    const postedFromMs = parseBound(query.postedFrom, false);
    const postedToMs = parseBound(query.postedTo, true);

    const filtered = withScores.filter((item) => {
      if (ageCutoffMs !== null) {
        const refTs = Date.parse(item.postedAt ?? item.fetchedAt);
        if (!Number.isNaN(refTs) && refTs < ageCutoffMs) {
          return false;
        }
      }
      if (fetchedFromMs !== null || fetchedToMs !== null) {
        const fetchedTs = Date.parse(item.fetchedAt);
        if (Number.isNaN(fetchedTs)) return false;
        if (fetchedFromMs !== null && fetchedTs < fetchedFromMs) return false;
        if (fetchedToMs !== null && fetchedTs > fetchedToMs) return false;
      }
      if (postedFromMs !== null || postedToMs !== null) {
        if (!item.postedAt) return false;
        const postedTs = Date.parse(item.postedAt);
        if (Number.isNaN(postedTs)) return false;
        if (postedFromMs !== null && postedTs < postedFromMs) return false;
        if (postedToMs !== null && postedTs > postedToMs) return false;
      }
      if (query.minScore !== undefined && (item.latestScore?.score ?? -1) < query.minScore) {
        return false;
      }
      if (query.remote === 'remote' && !item.remote && !/\bremote\b/i.test(item.location)) {
        return false;
      }
      if (query.remote === 'onsite' && (item.remote || /\bremote\b/i.test(item.location))) {
        return false;
      }
      if (query.relevantOnly) {
        if (
          item.status === 'below_threshold' ||
          item.status === 'rejected_gate' ||
          item.status === 'skipped' ||
          item.status === 'expired'
        ) {
          return false;
        }
        if (item.latestScore && item.latestScore.hardMismatches.length > 0) {
          return false;
        }
      }
      if (query.gate === 'passed') {
        if (item.status === 'rejected_gate' || item.latestScore?.gate?.passed === false) {
          return false;
        }
      } else if (query.gate === 'rejected') {
        if (item.status !== 'rejected_gate' && item.latestScore?.gate?.passed !== false) {
          return false;
        }
      } else if (query.gate === 'location_rejected') {
        if (!isLocationRejectedJob(item.status, item.latestScore)) {
          return false;
        }
      }
      if (query.seniority && query.seniority !== 'all') {
        const jobSen = item.latestScore?.requirements?.seniority ?? 'unknown';
        if (jobSen !== query.seniority) return false;
      }
      if (
        (query.expRange && query.expRange !== 'all') ||
        query.minExpYears !== undefined ||
        query.maxExpYears !== undefined
      ) {
        const expMeta = inferJobExperienceMeta(item, item.latestScore?.requirements);
        if (
          !matchesExperienceFilter(expMeta, {
            expRange: query.expRange,
            minExpYears: query.minExpYears,
            maxExpYears: query.maxExpYears,
          })
        ) {
          return false;
        }
      }
      if (query.band) {
        const band = item.latestScore?.subScores?.decision;
        if (band !== query.band) return false;
      }
      if (query.matchTier) {
        const tier =
          item.latestScore?.matchExplanation?.matchTier ?? item.latestScore?.subScores?.matchTier;
        if (tier !== query.matchTier) return false;
      }
      if (query.location && query.location.trim().length > 0) {
        if (!matchesLocationFilter(item.location, item.remote, query.location)) {
          return false;
        }
      }
      return true;
    });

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
        return (a.postedAt ?? a.fetchedAt).localeCompare(b.postedAt ?? b.fetchedAt) * mult;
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
    requirements?: JobRequirements | null;
    gate?: GateResult | null;
    requirementTable?: RequirementMatchRow[];
    subScores?: RubricSubScores | null;
    matchExplanation?: MatchExplanation | null;
    feedback?: JobMatchFeedback | null;
  }): JobScore {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const details: ScoreDetailsPayload = {
      ...(input.requirements !== undefined ? { requirements: input.requirements } : {}),
      ...(input.gate !== undefined ? { gate: input.gate } : {}),
      ...(input.requirementTable !== undefined ? { requirementTable: input.requirementTable } : {}),
      ...(input.subScores !== undefined ? { subScores: input.subScores } : {}),
      ...(input.matchExplanation !== undefined ? { matchExplanation: input.matchExplanation } : {}),
      ...(input.feedback !== undefined ? { feedback: input.feedback } : {}),
    };
    this.db
      .insert(jobScores)
      .values({
        id,
        jobId: input.jobId,
        resumeId: input.resumeId,
        score: input.score,
        reasonsJson: JSON.stringify(input.reasons),
        hardMismatchesJson: JSON.stringify(input.hardMismatches),
        detailsJson: JSON.stringify(details),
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
      requirements: input.requirements ?? null,
      gate: input.gate ?? null,
      requirementTable: input.requirementTable ?? [],
      subScores: input.subScores ?? null,
      matchExplanation: input.matchExplanation ?? null,
      feedback: input.feedback ?? null,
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
    const details = JSON.parse(row.detailsJson || '{}') as ScoreDetailsPayload;
    return {
      id: row.id,
      jobId: row.jobId,
      resumeId: row.resumeId ?? null,
      score: row.score,
      reasons: JSON.parse(row.reasonsJson || '[]') as string[],
      hardMismatches: JSON.parse(row.hardMismatchesJson || '[]') as string[],
      model: row.model,
      createdAt: row.createdAt,
      requirements: details.requirements ?? null,
      gate: details.gate ?? null,
      requirementTable: details.requirementTable ?? [],
      subScores: details.subScores ?? null,
      matchExplanation: details.matchExplanation ?? null,
      feedback: details.feedback ?? null,
    };
  }

  setScoreFeedback(jobId: string, feedback: JobMatchFeedback): JobScore | null {
    const latest = this.db
      .select()
      .from(jobScores)
      .where(eq(jobScores.jobId, jobId))
      .orderBy(desc(jobScores.createdAt))
      .limit(1)
      .get();
    if (!latest) return null;
    const details = JSON.parse(latest.detailsJson || '{}') as ScoreDetailsPayload;
    details.feedback = feedback;
    this.db
      .update(jobScores)
      .set({ detailsJson: JSON.stringify(details) })
      .where(eq(jobScores.id, latest.id))
      .run();
    return this.getLatestScore(jobId);
  }

  listLabeledJobs(): Array<Job & { latestScore: JobScore }> {
    const allJobs = this.db.select().from(jobs).all();
    const out: Array<Job & { latestScore: JobScore }> = [];
    for (const row of allJobs) {
      const score = this.getLatestScore(row.id);
      if (score?.feedback) {
        out.push({ ...this.mapJob(row), latestScore: score });
      }
    }
    return out;
  }

  getCachedRequirements(dedupeHash: string): JobRequirements | null {
    const row = this.db
      .select()
      .from(jobRequirementsCache)
      .where(eq(jobRequirementsCache.dedupeHash, dedupeHash))
      .get();
    if (!row) return null;
    try {
      return JSON.parse(row.requirementsJson) as JobRequirements;
    } catch {
      return null;
    }
  }

  setCachedRequirements(dedupeHash: string, req: JobRequirements): void {
    const now = new Date().toISOString();
    this.db
      .insert(jobRequirementsCache)
      .values({
        dedupeHash,
        requirementsJson: JSON.stringify(req),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: jobRequirementsCache.dedupeHash,
        set: {
          requirementsJson: JSON.stringify(req),
          updatedAt: now,
        },
      })
      .run();
  }

  getQueryPrecisionStats(threshold = 75): Array<{
    query: string;
    total: number;
    passedGate: number;
    aboveThreshold: number;
    precision: number;
  }> {
    const allJobs = this.db.select().from(jobs).all();
    const buckets = new Map<
      string,
      { total: number; passedGate: number; aboveThreshold: number }
    >();
    for (const row of allJobs) {
      const q = (row.searchQuery ?? '').trim() || '(default/no query)';
      const b = buckets.get(q) ?? { total: 0, passedGate: 0, aboveThreshold: 0 };
      b.total += 1;
      if (row.status !== 'rejected_gate') {
        const score = this.getLatestScore(row.id);
        if (score?.gate?.passed !== false) {
          b.passedGate += 1;
          if (score && score.score >= threshold) {
            b.aboveThreshold += 1;
          }
        }
      }
      buckets.set(q, b);
    }
    return Array.from(buckets.entries())
      .map(([query, st]) => ({
        query,
        ...st,
        precision: st.total > 0 ? Number((st.aboveThreshold / st.total).toFixed(3)) : 0,
      }))
      .sort((a, b) => b.total - a.total);
  }

  private mapTailoredDocument(
    row: typeof tailoredDocuments.$inferSelect,
  ): TailoredDocument & { isStale: boolean } {
    return {
      id: row.id,
      jobId: row.jobId,
      resumeId: row.resumeId,
      resumePdfPath: row.resumePdfPath ?? null,
      coverLetterPdfPath: row.coverLetterPdfPath ?? null,
      content: JSON.parse(row.contentJson) as TailoredContent,
      factIds: JSON.parse(row.factIdsJson || '[]') as string[],
      validationStatus: row.validationStatus as ValidationStatus,
      status: (row.status || 'ready') as DocumentGenerationStatus,
      errorMessage: row.errorMessage ?? null,
      violations: JSON.parse(row.violationsJson || '[]') as string[],
      resumePdfBytes: row.resumePdfBytes ?? null,
      resumePdfPages: row.resumePdfPages ?? null,
      coverLetterPdfBytes: row.coverLetterPdfBytes ?? null,
      coverLetterPdfPages: row.coverLetterPdfPages ?? null,
      generationMs: row.generationMs ?? null,
      updatedAt: row.updatedAt || row.createdAt,
      isStale: row.isStale,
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
    status?: DocumentGenerationStatus;
    errorMessage?: string | null;
    violations?: string[];
    resumePdfBytes?: number | null;
    resumePdfPages?: number | null;
    coverLetterPdfBytes?: number | null;
    coverLetterPdfPages?: number | null;
    generationMs?: number | null;
  }): TailoredDocument & { isStale: boolean } {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const docStatus = input.status ?? 'ready';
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
        status: docStatus,
        errorMessage: input.errorMessage ?? null,
        violationsJson: JSON.stringify(input.violations ?? []),
        resumePdfBytes: input.resumePdfBytes ?? null,
        resumePdfPages: input.resumePdfPages ?? null,
        coverLetterPdfBytes: input.coverLetterPdfBytes ?? null,
        coverLetterPdfPages: input.coverLetterPdfPages ?? null,
        generationMs: input.generationMs ?? null,
        updatedAt: createdAt,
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
      status: docStatus,
      errorMessage: input.errorMessage ?? null,
      violations: input.violations ?? [],
      resumePdfBytes: input.resumePdfBytes ?? null,
      resumePdfPages: input.resumePdfPages ?? null,
      coverLetterPdfBytes: input.coverLetterPdfBytes ?? null,
      coverLetterPdfPages: input.coverLetterPdfPages ?? null,
      generationMs: input.generationMs ?? null,
      updatedAt: createdAt,
      isStale: false,
      createdAt,
    };
  }

  updateTailoredDocument(
    id: string,
    patch: {
      resumePdfPath?: string | null;
      coverLetterPdfPath?: string | null;
      content?: TailoredContent;
      factIds?: string[];
      validationStatus?: ValidationStatus;
      status?: DocumentGenerationStatus;
      errorMessage?: string | null;
      violations?: string[];
      resumePdfBytes?: number | null;
      resumePdfPages?: number | null;
      coverLetterPdfBytes?: number | null;
      coverLetterPdfPages?: number | null;
      generationMs?: number | null;
      isStale?: boolean;
    },
  ): (TailoredDocument & { isStale: boolean }) | null {
    const updatedAt = new Date().toISOString();
    const sets: Partial<typeof tailoredDocuments.$inferInsert> = { updatedAt };
    if (patch.resumePdfPath !== undefined) sets.resumePdfPath = patch.resumePdfPath;
    if (patch.coverLetterPdfPath !== undefined) sets.coverLetterPdfPath = patch.coverLetterPdfPath;
    if (patch.content !== undefined) sets.contentJson = JSON.stringify(patch.content);
    if (patch.factIds !== undefined) sets.factIdsJson = JSON.stringify(patch.factIds);
    if (patch.validationStatus !== undefined) sets.validationStatus = patch.validationStatus;
    if (patch.status !== undefined) sets.status = patch.status;
    if (patch.errorMessage !== undefined) sets.errorMessage = patch.errorMessage;
    if (patch.violations !== undefined) sets.violationsJson = JSON.stringify(patch.violations);
    if (patch.resumePdfBytes !== undefined) sets.resumePdfBytes = patch.resumePdfBytes;
    if (patch.resumePdfPages !== undefined) sets.resumePdfPages = patch.resumePdfPages;
    if (patch.coverLetterPdfBytes !== undefined)
      sets.coverLetterPdfBytes = patch.coverLetterPdfBytes;
    if (patch.coverLetterPdfPages !== undefined)
      sets.coverLetterPdfPages = patch.coverLetterPdfPages;
    if (patch.generationMs !== undefined) sets.generationMs = patch.generationMs;
    if (patch.isStale !== undefined) sets.isStale = patch.isStale;

    this.db.update(tailoredDocuments).set(sets).where(eq(tailoredDocuments.id, id)).run();
    return this.getTailoredDocumentById(id);
  }

  getTailoredDocumentById(id: string): (TailoredDocument & { isStale: boolean }) | null {
    const row = this.db.select().from(tailoredDocuments).where(eq(tailoredDocuments.id, id)).get();
    return row ? this.mapTailoredDocument(row) : null;
  }

  getLatestTailoredDocument(jobId: string): (TailoredDocument & { isStale: boolean }) | null {
    const row = this.db
      .select()
      .from(tailoredDocuments)
      .where(eq(tailoredDocuments.jobId, jobId))
      .orderBy(desc(tailoredDocuments.createdAt))
      .limit(1)
      .get();
    return row ? this.mapTailoredDocument(row) : null;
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
      .orderBy(desc(jobs.fetchedAt))
      .limit(limit)
      .all()
      .map((r) => this.mapJob(r));
  }

  /**
   * Returns newly inserted jobs from the current run first, followed by newest remaining 'new' jobs
   * so recent discoveries are never starved behind older backlog rows.
   */
  listPrioritizedForMatching(prioritizeIds: readonly string[], limit = 120): Job[] {
    const selected: Job[] = [];
    const seen = new Set<string>();
    if (prioritizeIds.length > 0) {
      const freshRows = this.db
        .select()
        .from(jobs)
        .where(and(inArray(jobs.id, [...prioritizeIds]), eq(jobs.status, 'new')))
        .all();
      for (const r of freshRows) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          selected.push(this.mapJob(r));
        }
      }
    }
    if (selected.length < limit) {
      const recent = this.listRecentByStatus('new', limit);
      for (const j of recent) {
        if (!seen.has(j.id)) {
          seen.add(j.id);
          selected.push(j);
          if (selected.length >= limit) break;
        }
      }
    }
    return selected;
  }

  countFetchedSince(sinceIso: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(gte(jobs.fetchedAt, sinceIso))
      .get();
    return Number(row?.count ?? 0);
  }

  upsertJobSource(input: {
    jobId: string;
    source: string;
    sourceJobId: string;
    url: string;
  }): void {
    const now = new Date().toISOString();
    const existing = this.db
      .select()
      .from(jobSources)
      .where(
        and(eq(jobSources.source, input.source), eq(jobSources.sourceJobId, input.sourceJobId)),
      )
      .get();
    if (existing) {
      this.db
        .update(jobSources)
        .set({ lastSeenAt: now, url: input.url })
        .where(eq(jobSources.id, existing.id))
        .run();
      return;
    }
    this.db
      .insert(jobSources)
      .values({
        id: crypto.randomUUID(),
        jobId: input.jobId,
        source: input.source,
        sourceJobId: input.sourceJobId,
        url: input.url,
        firstSeenAt: now,
        lastSeenAt: now,
      })
      .run();
  }

  findJobBySourceAndId(source: string, sourceJobId: string): Job | null {
    const link = this.db
      .select()
      .from(jobSources)
      .where(and(eq(jobSources.source, source), eq(jobSources.sourceJobId, sourceJobId)))
      .get();
    if (!link) return null;
    return this.getById(link.jobId);
  }

  listJobSources(jobId: string): Array<{
    id: string;
    source: string;
    sourceJobId: string;
    url: string;
    firstSeenAt: string;
    lastSeenAt: string;
  }> {
    return this.db.select().from(jobSources).where(eq(jobSources.jobId, jobId)).all();
  }

  private mapJob(row: typeof jobs.$inferSelect): Job {
    let alternateLinks: AlternateJobLink[] = [];
    try {
      alternateLinks = JSON.parse(row.alternateLinksJson || '[]') as AlternateJobLink[];
    } catch {
      alternateLinks = [];
    }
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
      sourcePostedText: row.sourcePostedText ?? null,
      fetchedAt: row.fetchedAt,
      dedupeHash: row.dedupeHash,
      status: row.status as JobStatus,
      searchQuery: row.searchQuery ?? null,
      alternateLinks,
    };
  }
}
