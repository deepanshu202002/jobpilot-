import crypto from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { JobpilotDb } from '../client.js';
import { applications, jobs, questions } from '../schema.js';

export interface QuestionRow {
  id: string;
  applicationId: string | null;
  jobId: string | null;
  fieldKey: string;
  label: string;
  fieldType: string;
  options: string[];
  suggestions: string[];
  reason: string;
  status: 'open' | 'answered' | 'expired';
  answer: string | null;
  scope: string;
  askedAt: string | null;
  answeredAt: string | null;
}

export class QuestionRepository {
  constructor(private readonly db: JobpilotDb) {}

  openQuestion(input: {
    applicationId?: string | null;
    jobId?: string | null;
    fieldKey: string;
    label: string;
    fieldType: string;
    options?: string[];
    suggestions?: string[];
    reason: string;
    scope?: string;
  }): QuestionRow {
    const existing = input.applicationId
      ? this.db
          .select()
          .from(questions)
          .where(
            and(
              eq(questions.applicationId, input.applicationId),
              eq(questions.fieldKey, input.fieldKey),
              eq(questions.status, 'open'),
            ),
          )
          .get()
      : null;
    if (existing) return this.map(existing);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .insert(questions)
      .values({
        id,
        applicationId: input.applicationId ?? null,
        jobId: input.jobId ?? null,
        fieldKey: input.fieldKey,
        label: input.label,
        fieldType: input.fieldType,
        optionsJson: JSON.stringify(input.options ?? []),
        suggestionsJson: JSON.stringify(input.suggestions ?? []),
        reason: input.reason,
        status: 'open',
        answer: null,
        scope: input.scope ?? 'global',
        askedAt: now,
        answeredAt: null,
      })
      .run();

    return this.getById(id)!;
  }

  getById(id: string): QuestionRow | null {
    const r = this.db.select().from(questions).where(eq(questions.id, id)).get();
    return r ? this.map(r) : null;
  }

  listOpen(): QuestionRow[] {
    return this.db
      .select()
      .from(questions)
      .where(eq(questions.status, 'open'))
      .orderBy(asc(questions.askedAt))
      .all()
      .map((r) => this.map(r));
  }

  getOldestOpen(): QuestionRow | null {
    return this.listOpen()[0] ?? null;
  }

  answerQuestion(id: string, answer: string, scope?: string): QuestionRow | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .update(questions)
      .set({
        status: 'answered',
        answer,
        scope: scope ?? existing.scope,
        answeredAt: now,
      })
      .where(eq(questions.id, id))
      .run();
    return this.getById(id);
  }

  expireStaleQuestions(ttlHours = 72, nowMs = Date.now()): QuestionRow[] {
    const cutoff = nowMs - ttlHours * 3_600_000;
    const open = this.listOpen();
    const expired: QuestionRow[] = [];
    for (const q of open) {
      const askedMs = q.askedAt ? Date.parse(q.askedAt) : 0;
      if (!Number.isFinite(askedMs) || askedMs > cutoff) continue;
      this.db.update(questions).set({ status: 'expired' }).where(eq(questions.id, q.id)).run();
      if (q.applicationId) {
        this.db
          .update(applications)
          .set({ status: 'failed', error: 'question_timeout' })
          .where(eq(applications.id, q.applicationId))
          .run();
      }
      if (q.jobId) {
        this.db.update(jobs).set({ status: 'queued' }).where(eq(jobs.id, q.jobId)).run();
      }
      expired.push(this.getById(q.id)!);
    }
    return expired;
  }

  private map(r: typeof questions.$inferSelect): QuestionRow {
    return {
      id: r.id,
      applicationId: r.applicationId ?? null,
      jobId: r.jobId ?? null,
      fieldKey: r.fieldKey,
      label: r.label,
      fieldType: r.fieldType,
      options: JSON.parse(r.optionsJson || '[]') as string[],
      suggestions: JSON.parse(r.suggestionsJson || '[]') as string[],
      reason: r.reason,
      status: r.status as 'open' | 'answered' | 'expired',
      answer: r.answer ?? null,
      scope: r.scope,
      askedAt: r.askedAt ?? null,
      answeredAt: r.answeredAt ?? null,
    };
  }
}
