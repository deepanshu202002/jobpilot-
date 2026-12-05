import crypto from 'node:crypto';
import { eq, lt } from 'drizzle-orm';
import type { JobpilotDb } from '../client.js';
import { sessions } from '../schema.js';

export class SessionRepository {
  constructor(private readonly db: JobpilotDb) {}

  create(tokenHash: string, expiresAt: string): { id: string; expiresAt: string } {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.db.insert(sessions).values({ id, tokenHash, createdAt, expiresAt }).run();
    return { id, expiresAt };
  }

  findValid(tokenHash: string): { id: string; expiresAt: string } | null {
    const row = this.db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).get();
    if (!row) return null;
    if (row.expiresAt <= new Date().toISOString()) {
      this.db.delete(sessions).where(eq(sessions.id, row.id)).run();
      return null;
    }
    return { id: row.id, expiresAt: row.expiresAt };
  }

  deleteByTokenHash(tokenHash: string): void {
    this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
  }

  deleteExpired(): number {
    return this.db.delete(sessions).where(lt(sessions.expiresAt, new Date().toISOString())).run()
      .changes;
  }

  deleteAll(): void {
    this.db.delete(sessions).run();
  }
}
