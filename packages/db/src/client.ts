import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';
import { runSqliteMigrations } from './migrations.js';

export type JobpilotDb = BetterSQLite3Database<typeof schema>;

export interface DatabaseHandle {
  db: JobpilotDb;
  sqlite: Database.Database;
  isPostgres: boolean;
  close(): void;
  backup(backupsDir: string, label?: string): Promise<string>;
  checkIntegrity(): boolean;
}

export function createSqliteDatabase(options: {
  dbPath: string;
  backupsDir?: string;
}): DatabaseHandle {
  if (options.dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
  }

  const sqlite = new Database(options.dbPath);
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');

  runSqliteMigrations(sqlite, {
    dbPath: options.dbPath,
    backupsDir: options.backupsDir,
  });

  const db = drizzle(sqlite, { schema });

  return {
    db,
    sqlite,
    isPostgres: false,
    close() {
      sqlite.close();
    },
    async backup(backupsDir: string, label = 'nightly'): Promise<string> {
      fs.mkdirSync(backupsDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const targetPath = path.join(backupsDir, `${label}-${stamp}.db`);
      await sqlite.backup(targetPath);
      return targetPath;
    },
    checkIntegrity(): boolean {
      const row = sqlite.pragma('integrity_check', { simple: true });
      return row === 'ok';
    },
  };
}
