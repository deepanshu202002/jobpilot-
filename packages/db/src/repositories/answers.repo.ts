import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { AnswerBankEntry, AnswerBankInput } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { answerBank } from '../schema.js';

export function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class AnswerBankRepository {
  constructor(private readonly db: JobpilotDb) {}

  list(): Array<AnswerBankEntry & { embedding: Buffer | null }> {
    const rows = this.db.select().from(answerBank).orderBy(desc(answerBank.createdAt)).all();
    return rows.map((r) => ({
      id: r.id,
      questionText: r.questionText,
      questionNorm: r.questionNorm,
      answerText: r.answerText,
      factIds: JSON.parse(r.factIdsJson || '[]') as string[],
      embedding: r.embedding ?? null,
      createdAt: r.createdAt,
    }));
  }

  findExact(questionText: string): AnswerBankEntry | null {
    const norm = normalizeQuestion(questionText);
    const r = this.db.select().from(answerBank).where(eq(answerBank.questionNorm, norm)).get();
    if (!r) return null;
    return {
      id: r.id,
      questionText: r.questionText,
      questionNorm: r.questionNorm,
      answerText: r.answerText,
      factIds: JSON.parse(r.factIdsJson || '[]') as string[],
      createdAt: r.createdAt,
    };
  }

  create(input: AnswerBankInput & { embedding?: Buffer | null }): AnswerBankEntry {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const questionNorm = normalizeQuestion(input.questionText);
    this.db
      .insert(answerBank)
      .values({
        id,
        questionText: input.questionText,
        questionNorm,
        answerText: input.answerText,
        factIdsJson: JSON.stringify(input.factIds ?? []),
        embedding: input.embedding ?? null,
        createdAt,
      })
      .run();

    return {
      id,
      questionText: input.questionText,
      questionNorm,
      answerText: input.answerText,
      factIds: input.factIds ?? [],
      createdAt,
    };
  }

  update(id: string, patch: Partial<AnswerBankInput>): AnswerBankEntry | null {
    const existing = this.db.select().from(answerBank).where(eq(answerBank.id, id)).get();
    if (!existing) return null;

    const questionText = patch.questionText ?? existing.questionText;
    const questionNorm = normalizeQuestion(questionText);
    this.db
      .update(answerBank)
      .set({
        questionText,
        questionNorm,
        ...(patch.answerText !== undefined ? { answerText: patch.answerText } : {}),
        ...(patch.factIds !== undefined ? { factIdsJson: JSON.stringify(patch.factIds) } : {}),
      })
      .where(eq(answerBank.id, id))
      .run();

    const updated = this.db.select().from(answerBank).where(eq(answerBank.id, id)).get();
    if (!updated) return null;
    return {
      id: updated.id,
      questionText: updated.questionText,
      questionNorm: updated.questionNorm,
      answerText: updated.answerText,
      factIds: JSON.parse(updated.factIdsJson || '[]') as string[],
      createdAt: updated.createdAt,
    };
  }

  delete(id: string): boolean {
    const res = this.db.delete(answerBank).where(eq(answerBank.id, id)).run();
    return res.changes > 0;
  }
}
