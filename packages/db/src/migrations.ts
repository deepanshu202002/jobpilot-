import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

export interface Migration {
  id: string;
  sql: string;
}

export const SQLITE_MIGRATIONS: readonly Migration[] = [
  {
    id: '0001_initial',
    sql: `
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_configs (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        embedding_model TEXT,
        priority INTEGER NOT NULL DEFAULT 10,
        enabled INTEGER NOT NULL DEFAULT 1,
        local_only INTEGER NOT NULL DEFAULT 0,
        key_secret_ref TEXT,
        rpm_limit INTEGER NOT NULL DEFAULT 30,
        daily_limit INTEGER NOT NULL DEFAULT 1000
      );

      CREATE TABLE IF NOT EXISTS provider_usage (
        id TEXT PRIMARY KEY NOT NULL,
        provider_id TEXT NOT NULL REFERENCES provider_configs(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        tokens INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX IF NOT EXISTS provider_usage_provider_day_idx
        ON provider_usage(provider_id, day);

      CREATE TABLE IF NOT EXISTS profile (
        id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
        full_name TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        links_json TEXT NOT NULL DEFAULT '{}',
        preferences_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS resumes (
        id TEXT PRIMARY KEY NOT NULL,
        role_tag TEXT NOT NULL,
        label TEXT NOT NULL,
        filename TEXT NOT NULL,
        file_path TEXT NOT NULL,
        parsed_json TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS resumes_role_tag_idx ON resumes(role_tag);

      CREATE TABLE IF NOT EXISTS profile_facts (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        structured_json TEXT NOT NULL DEFAULT '{}',
        source_resume_id TEXT REFERENCES resumes(id) ON DELETE SET NULL,
        embedding BLOB,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS profile_facts_kind_idx ON profile_facts(kind);

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY NOT NULL,
        source TEXT NOT NULL,
        external_id TEXT NOT NULL,
        url TEXT NOT NULL,
        company TEXT NOT NULL,
        title TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        remote INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL,
        salary_text TEXT,
        posted_at TEXT,
        fetched_at TEXT NOT NULL,
        dedupe_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new'
      );
      CREATE UNIQUE INDEX IF NOT EXISTS jobs_dedupe_hash_idx ON jobs(dedupe_hash);
      CREATE INDEX IF NOT EXISTS jobs_status_posted_idx ON jobs(status, posted_at);
      CREATE INDEX IF NOT EXISTS jobs_company_idx ON jobs(company);

      CREATE TABLE IF NOT EXISTS job_scores (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        resume_id TEXT REFERENCES resumes(id) ON DELETE SET NULL,
        score REAL NOT NULL,
        reasons_json TEXT NOT NULL DEFAULT '[]',
        hard_mismatches_json TEXT NOT NULL DEFAULT '[]',
        model TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS job_scores_job_id_idx ON job_scores(job_id);

      CREATE TABLE IF NOT EXISTS tailored_documents (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
        resume_pdf_path TEXT,
        cover_letter_pdf_path TEXT,
        content_json TEXT NOT NULL,
        fact_ids_json TEXT NOT NULL DEFAULT '[]',
        validation_status TEXT NOT NULL DEFAULT 'passed',
        is_stale INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        channel TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        message_ref TEXT,
        requested_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status);

      CREATE TABLE IF NOT EXISTS applications (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        tailored_document_id TEXT REFERENCES tailored_documents(id) ON DELETE SET NULL,
        mode TEXT NOT NULL DEFAULT 'dry_run',
        status TEXT NOT NULL,
        submitted_at TEXT,
        screenshot_path TEXT,
        error TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS applications_job_id_unique_idx ON applications(job_id);

      CREATE TABLE IF NOT EXISTS answer_bank (
        id TEXT PRIMARY KEY NOT NULL,
        question_text TEXT NOT NULL,
        question_norm TEXT NOT NULL,
        answer_text TEXT NOT NULL,
        fact_ids_json TEXT NOT NULL DEFAULT '[]',
        embedding BLOB,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS answer_bank_question_norm_idx ON answer_bank(question_norm);

      CREATE TABLE IF NOT EXISTS email_templates (
        id TEXT PRIMARY KEY NOT NULL,
        role_tag TEXT NOT NULL,
        subject_template TEXT NOT NULL,
        body_template TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outreach (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        to_email TEXT NOT NULL,
        template_id TEXT REFERENCES email_templates(id) ON DELETE SET NULL,
        gmail_draft_id TEXT,
        status TEXT NOT NULL DEFAULT 'drafted',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS emails (
        id TEXT PRIMARY KEY NOT NULL,
        message_id TEXT NOT NULL,
        thread_id TEXT,
        from_addr TEXT NOT NULL,
        subject TEXT NOT NULL,
        classification TEXT NOT NULL,
        application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
        received_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS emails_message_id_unique_idx ON emails(message_id);
      CREATE INDEX IF NOT EXISTS emails_application_id_idx ON emails(application_id);

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY NOT NULL,
        trigger TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        stats_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY NOT NULL,
        ts TEXT NOT NULL,
        run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS audit_log_ts_idx ON audit_log(ts);
      CREATE INDEX IF NOT EXISTS audit_log_run_id_idx ON audit_log(run_id);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY NOT NULL,
        token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 'v2_matching_redesign',
    sql: `
      ALTER TABLE jobs ADD COLUMN search_query TEXT;
      ALTER TABLE job_scores ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}';
      CREATE TABLE IF NOT EXISTS job_requirements_cache (
        dedupe_hash TEXT PRIMARY KEY NOT NULL,
        requirements_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jobs_search_query_idx ON jobs(search_query);
    `,
  },
];

export function runSqliteMigrations(
  sqlite: Database.Database,
  options?: { dbPath?: string; backupsDir?: string },
): string[] {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS _jobpilot_migrations (
      id TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = sqlite.prepare('SELECT id FROM _jobpilot_migrations').all() as Array<{
    id: string;
  }>;
  const applied = new Set(appliedRows.map((r) => r.id));

  const pending = SQLITE_MIGRATIONS.filter((m) => !applied.has(m.id));
  if (pending.length === 0) {
    return [];
  }

  // Backup existing database file before applying migrations
  if (
    options?.dbPath &&
    options.dbPath !== ':memory:' &&
    fs.existsSync(options.dbPath) &&
    options.backupsDir
  ) {
    fs.mkdirSync(options.backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = path.join(options.backupsDir, `pre-migration-${stamp}.db`);
    fs.copyFileSync(options.dbPath, backupFile);
  }

  const newlyApplied: string[] = [];
  const applyTx = sqlite.transaction((migrations: readonly Migration[]) => {
    const insertStmt = sqlite.prepare(
      'INSERT INTO _jobpilot_migrations (id, applied_at) VALUES (?, ?)',
    );
    for (const migration of migrations) {
      sqlite.exec(migration.sql);
      insertStmt.run(migration.id, new Date().toISOString());
      newlyApplied.push(migration.id);
    }
  });

  applyTx(pending);
  return newlyApplied;
}
