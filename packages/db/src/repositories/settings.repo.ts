import { eq } from 'drizzle-orm';
import type { JobpilotDb } from '../client.js';
import { settings } from '../schema.js';

export class SettingsRepository {
  constructor(private readonly db: JobpilotDb) {}

  get<T>(key: string): T | null {
    const row = this.db.select().from(settings).where(eq(settings.key, key)).get();
    if (!row) return null;
    return JSON.parse(row.valueJson) as T;
  }

  set<T>(key: string, value: T): void {
    const now = new Date().toISOString();
    const valueJson = JSON.stringify(value);
    this.db
      .insert(settings)
      .values({ key, valueJson, updatedAt: now })
      .onConflictDoUpdate({
        target: settings.key,
        set: { valueJson, updatedAt: now },
      })
      .run();
  }

  getAll(): Record<string, unknown> {
    const rows = this.db.select().from(settings).all();
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      out[row.key] = JSON.parse(row.valueJson);
    }
    return out;
  }

  delete(key: string): void {
    this.db.delete(settings).where(eq(settings.key, key)).run();
  }
}
