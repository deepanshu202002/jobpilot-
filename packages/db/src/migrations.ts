import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  canonicalizeJobUrl,
  cleanJobFieldText,
  computeCleanDedupeHash,
  parsePostedDateWithText,
  validateJobForMessage,
} from '@jobpilot/shared';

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
  {
    id: 'v3_high_recall_matching',
    sql: `
      ALTER TABLE jobs ADD COLUMN alternate_links_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    id: 'v4_tailored_document_meta',
    sql: `
      ALTER TABLE tailored_documents ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
      ALTER TABLE tailored_documents ADD COLUMN error_message TEXT;
      ALTER TABLE tailored_documents ADD COLUMN violations_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE tailored_documents ADD COLUMN resume_pdf_bytes INTEGER;
      ALTER TABLE tailored_documents ADD COLUMN resume_pdf_pages INTEGER;
      ALTER TABLE tailored_documents ADD COLUMN cover_letter_pdf_bytes INTEGER;
      ALTER TABLE tailored_documents ADD COLUMN cover_letter_pdf_pages INTEGER;
      ALTER TABLE tailored_documents ADD COLUMN generation_ms INTEGER;
      ALTER TABLE tailored_documents ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    id: 'v5_mail_outreach',
    sql: `
      CREATE TABLE IF NOT EXISTS companies (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        norm_name TEXT NOT NULL,
        domain TEXT,
        careers_url TEXT,
        context_json TEXT NOT NULL DEFAULT '[]',
        fetched_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS companies_norm_name_unique_idx ON companies(norm_name);
      CREATE INDEX IF NOT EXISTS companies_domain_idx ON companies(domain);

      CREATE TABLE IF NOT EXISTS contacts (
        id TEXT PRIMARY KEY NOT NULL,
        company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
        company_name TEXT NOT NULL,
        job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
        email TEXT NOT NULL,
        name TEXT,
        role_title TEXT,
        type TEXT NOT NULL,
        source_url TEXT NOT NULL,
        source_snippet TEXT NOT NULL DEFAULT '',
        verified_mx TEXT NOT NULL DEFAULT 'unverified',
        role_based INTEGER NOT NULL DEFAULT 1,
        domain_match INTEGER NOT NULL DEFAULT 0,
        confidence TEXT NOT NULL DEFAULT 'medium',
        confidence_score REAL NOT NULL DEFAULT 0.5,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        found_at TEXT NOT NULL,
        last_checked TEXT NOT NULL,
        expires_at TEXT
      );
      CREATE INDEX IF NOT EXISTS contacts_company_idx ON contacts(company_id, company_name);
      CREATE INDEX IF NOT EXISTS contacts_email_idx ON contacts(email);
      CREATE INDEX IF NOT EXISTS contacts_status_idx ON contacts(status);
      CREATE INDEX IF NOT EXISTS contacts_job_id_idx ON contacts(job_id);

      ALTER TABLE email_templates ADD COLUMN tone TEXT NOT NULL DEFAULT 'concise';
      ALTER TABLE email_templates ADD COLUMN kind TEXT NOT NULL DEFAULT 'application';
      ALTER TABLE email_templates ADD COLUMN variables_json TEXT NOT NULL DEFAULT '[]';

      ALTER TABLE outreach ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE SET NULL;
      ALTER TABLE outreach ADD COLUMN contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL;
      ALTER TABLE outreach ADD COLUMN kind TEXT NOT NULL DEFAULT 'application';
      ALTER TABLE outreach ADD COLUMN subject TEXT NOT NULL DEFAULT '';
      ALTER TABLE outreach ADD COLUMN subject_options_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE outreach ADD COLUMN body TEXT NOT NULL DEFAULT '';
      ALTER TABLE outreach ADD COLUMN tone TEXT NOT NULL DEFAULT 'concise';
      ALTER TABLE outreach ADD COLUMN cover_letter_text TEXT NOT NULL DEFAULT '';
      ALTER TABLE outreach ADD COLUMN cover_letter_path TEXT;
      ALTER TABLE outreach ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE outreach ADD COLUMN fact_ids_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE outreach ADD COLUMN company_fact_ids_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE outreach ADD COLUMN grounding_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE outreach ADD COLUMN validation_status TEXT NOT NULL DEFAULT 'passed';
      ALTER TABLE outreach ADD COLUMN violations_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE outreach ADD COLUMN approval_hash TEXT;
      ALTER TABLE outreach ADD COLUMN approval_id TEXT;
      ALTER TABLE outreach ADD COLUMN confirmed_sensitive_contact INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE outreach ADD COLUMN gmail_message_id TEXT;
      ALTER TABLE outreach ADD COLUMN gmail_thread_id TEXT;
      ALTER TABLE outreach ADD COLUMN sent_at TEXT;
      ALTER TABLE outreach ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
      ALTER TABLE outreach ADD COLUMN error TEXT;

      CREATE INDEX IF NOT EXISTS outreach_company_idx ON outreach(company_id);
      CREATE INDEX IF NOT EXISTS outreach_email_idx ON outreach(to_email);
      CREATE INDEX IF NOT EXISTS outreach_status_idx ON outreach(status);
      CREATE INDEX IF NOT EXISTS outreach_job_id_idx ON outreach(job_id);
      CREATE INDEX IF NOT EXISTS outreach_thread_id_idx ON outreach(gmail_thread_id);

      CREATE TABLE IF NOT EXISTS outreach_events (
        id TEXT PRIMARY KEY NOT NULL,
        outreach_id TEXT NOT NULL REFERENCES outreach(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        ts TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS outreach_events_outreach_id_idx ON outreach_events(outreach_id, ts);

      CREATE TABLE IF NOT EXISTS suppression_list (
        id TEXT PRIMARY KEY NOT NULL,
        email_or_domain TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'email',
        reason TEXT NOT NULL,
        source_message_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS suppression_list_target_unique_idx
        ON suppression_list(email_or_domain);

      ALTER TABLE emails ADD COLUMN body_text TEXT;
      ALTER TABLE emails ADD COLUMN outreach_id TEXT REFERENCES outreach(id) ON DELETE SET NULL;
      ALTER TABLE emails ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound';
      CREATE INDEX IF NOT EXISTS emails_thread_id_idx ON emails(thread_id);
      CREATE INDEX IF NOT EXISTS emails_outreach_id_idx ON emails(outreach_id);
    `,
  },
  {
    id: 'v6_agent_layer',
    sql: `
      ALTER TABLE profile_facts ADD COLUMN provenance_source TEXT NOT NULL DEFAULT 'user_confirmed';
      ALTER TABLE profile_facts ADD COLUMN provenance_channel TEXT NOT NULL DEFAULT 'dashboard';
      ALTER TABLE profile_facts ADD COLUMN provenance_actor TEXT NOT NULL DEFAULT 'user';
      ALTER TABLE profile_facts ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE profile_facts ADD COLUMN confirmed_at TEXT;

      CREATE TABLE IF NOT EXISTS profile_fact_versions (
        id TEXT PRIMARY KEY NOT NULL,
        fact_id TEXT NOT NULL REFERENCES profile_facts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        structured_json TEXT NOT NULL DEFAULT '{}',
        provenance_source TEXT NOT NULL,
        provenance_channel TEXT NOT NULL,
        provenance_actor TEXT NOT NULL,
        confirmed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS profile_fact_versions_fact_id_idx
        ON profile_fact_versions(fact_id, version);

      CREATE TABLE IF NOT EXISTS approvals_v6 (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'application',
        target_id TEXT,
        action_payload_json TEXT NOT NULL DEFAULT '{}',
        action_hash TEXT,
        rendered_summary TEXT,
        confirmation_code_hash TEXT,
        code_expires_at TEXT,
        code_consumed_at TEXT,
        channel TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        message_ref TEXT,
        requested_at TEXT NOT NULL,
        decided_at TEXT
      );
      INSERT INTO approvals_v6 (
        id, job_id, kind, target_id, channel, status, message_ref, requested_at, decided_at
      )
      SELECT id, job_id, 'application', job_id, channel, status, message_ref, requested_at, decided_at
      FROM approvals;
      DROP TABLE approvals;
      ALTER TABLE approvals_v6 RENAME TO approvals;
      CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status);
      CREATE INDEX IF NOT EXISTS approvals_kind_target_idx ON approvals(kind, target_id);

      CREATE TABLE IF NOT EXISTS agent_service_tokens (
        id TEXT PRIMARY KEY NOT NULL,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '["read"]',
        allowed_ips_json TEXT NOT NULL DEFAULT '[]',
        revoked_at TEXT,
        expires_at TEXT,
        last_used_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS agent_service_tokens_hash_idx
        ON agent_service_tokens(token_hash);

      CREATE TABLE IF NOT EXISTS agent_idempotency (
        idempotency_key TEXT PRIMARY KEY NOT NULL,
        action_name TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        response_json TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        run_id TEXT,
        job_id TEXT,
        idempotency_key TEXT,
        progress_json TEXT NOT NULL DEFAULT '{}',
        result_summary_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS agent_tasks_status_idx ON agent_tasks(status);
      CREATE INDEX IF NOT EXISTS agent_tasks_run_id_idx ON agent_tasks(run_id);

      CREATE TABLE IF NOT EXISTS agent_notifications (
        id TEXT PRIMARY KEY NOT NULL,
        event_type TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        verbatim_text TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        delivered_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS agent_notifications_dedupe_unique_idx
        ON agent_notifications(dedupe_key);
      CREATE INDEX IF NOT EXISTS agent_notifications_status_idx
        ON agent_notifications(status, next_attempt_at);
    `,
  },
  {
    id: 'v7_clean_job_fields',
    sql: `
      ALTER TABLE jobs ADD COLUMN source_posted_text TEXT;
      CREATE INDEX IF NOT EXISTS jobs_fetched_at_idx ON jobs(fetched_at);
    `,
  },
  {
    id: 'v8_agent_digests',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_digests (
        id TEXT PRIMARY KEY NOT NULL,
        run_id TEXT,
        kind TEXT NOT NULL DEFAULT 'run',
        summary_json TEXT NOT NULL,
        messages_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_digests_created_at_idx ON agent_digests(created_at);
      CREATE INDEX IF NOT EXISTS agent_digests_run_id_idx ON agent_digests(run_id);

      CREATE TABLE IF NOT EXISTS agent_digest_items (
        id TEXT PRIMARY KEY NOT NULL,
        digest_id TEXT NOT NULL REFERENCES agent_digests(id) ON DELETE CASCADE,
        item_number INTEGER NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        score INTEGER,
        band TEXT NOT NULL DEFAULT 'apply',
        posted_friendly TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS agent_digest_items_num_unique_idx
        ON agent_digest_items(digest_id, item_number);
      CREATE INDEX IF NOT EXISTS agent_digest_items_job_id_idx
        ON agent_digest_items(job_id);
    `,
  },
  {
    id: 'v9_durable_task_checkpoints',
    sql: `
      ALTER TABLE agent_tasks ADD COLUMN goal_text TEXT;
      ALTER TABLE agent_tasks ADD COLUMN conversation_key TEXT;
      ALTER TABLE agent_tasks ADD COLUMN step_index INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE agent_tasks ADD COLUMN cursor_json TEXT;
      ALTER TABLE agent_tasks ADD COLUMN blocked_reason TEXT;
      ALTER TABLE agent_tasks ADD COLUMN checkpointed_at TEXT;
      ALTER TABLE agent_tasks ADD COLUMN budget_json TEXT;
      ALTER TABLE agent_tasks ADD COLUMN usage_json TEXT;
      CREATE INDEX IF NOT EXISTS agent_tasks_updated_idx ON agent_tasks(updated_at);
    `,
  },
  {
    id: 'v10_account_connections',
    sql: `
      CREATE TABLE IF NOT EXISTS account_connections (
        provider TEXT PRIMARY KEY NOT NULL,
        connection_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'not_connected',
        account_label TEXT,
        scopes_json TEXT NOT NULL DEFAULT '[]',
        pending_auth_url TEXT,
        pending_task_ids_json TEXT NOT NULL DEFAULT '[]',
        last_checked_at TEXT,
        last_error TEXT,
        expires_at TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 'v11_takeover_sessions',
    sql: `
      CREATE TABLE IF NOT EXISTS takeover_sessions (
        id TEXT PRIMARY KEY NOT NULL,
        provider TEXT NOT NULL,
        task_id TEXT,
        job_id TEXT,
        reason TEXT NOT NULL,
        target_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting_for_human',
        detail TEXT NOT NULL DEFAULT '',
        screenshot_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS takeover_sessions_status_idx
        ON takeover_sessions(status, updated_at);
    `,
  },
  {
    id: 'v12_agent_memory',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_memory (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        memory_key TEXT NOT NULL,
        summary TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'user',
        untrusted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS agent_memory_kind_key_unique_idx
        ON agent_memory(kind, memory_key);
      CREATE INDEX IF NOT EXISTS agent_memory_updated_idx
        ON agent_memory(updated_at);
    `,
  },
  {
    id: 'v13_scheduled_agent_tasks',
    sql: `
      CREATE TABLE IF NOT EXISTS scheduled_agent_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'custom',
        prompt TEXT NOT NULL,
        cron TEXT,
        tz TEXT NOT NULL DEFAULT 'UTC',
        next_run_at TEXT,
        last_run_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        one_shot INTEGER NOT NULL DEFAULT 0,
        quiet_start_hour INTEGER,
        quiet_end_hour INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS scheduled_agent_tasks_due_idx
        ON scheduled_agent_tasks(enabled, next_run_at);
    `,
  },
  {
    id: 'v14_site_credentials_vault',
    sql: `
      CREATE TABLE IF NOT EXISTS site_credentials (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL DEFAULT 'owner',
        site_key TEXT NOT NULL,
        label TEXT NOT NULL,
        domain TEXT NOT NULL,
        allowed_domains_json TEXT NOT NULL DEFAULT '[]',
        login_url TEXT NOT NULL,
        username_ciphertext TEXT NOT NULL,
        username_masked TEXT NOT NULL,
        password_ciphertext TEXT,
        auth_type TEXT NOT NULL DEFAULT 'password',
        last_used_at TEXT,
        last_login_status TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS site_credentials_user_site_unique_idx
        ON site_credentials(user_id, site_key);
      CREATE INDEX IF NOT EXISTS site_credentials_user_domain_idx
        ON site_credentials(user_id, domain);

      CREATE TABLE IF NOT EXISTS encrypted_browser_sessions (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL DEFAULT 'owner',
        site_key TEXT NOT NULL,
        storage_state_ciphertext TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_accessed_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS encrypted_browser_sessions_user_site_idx
        ON encrypted_browser_sessions(user_id, site_key);
      CREATE INDEX IF NOT EXISTS encrypted_browser_sessions_expires_idx
        ON encrypted_browser_sessions(expires_at);
    `,
  },
  {
    id: 'v15_assistant_permissions_and_learning',
    sql: `
      CREATE TABLE IF NOT EXISTS permission_decisions (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT,
        kind TEXT NOT NULL DEFAULT 'application',
        outcome TEXT NOT NULL,
        reason_tag TEXT,
        role_family TEXT NOT NULL DEFAULT 'unknown',
        seniority TEXT NOT NULL DEFAULT 'unknown',
        score INTEGER,
        source TEXT NOT NULL DEFAULT 'unknown',
        remote INTEGER NOT NULL DEFAULT 0,
        company_type TEXT NOT NULL DEFAULT 'unknown',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS permission_decisions_created_idx
        ON permission_decisions(created_at);
      CREATE INDEX IF NOT EXISTS permission_decisions_role_idx
        ON permission_decisions(role_family, outcome);

      CREATE TABLE IF NOT EXISTS automation_rules (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        role_family TEXT NOT NULL,
        seniority TEXT,
        min_score INTEGER NOT NULL DEFAULT 80,
        remote_only INTEGER NOT NULL DEFAULT 0,
        source TEXT,
        status TEXT NOT NULL DEFAULT 'proposed',
        evidence_count INTEGER NOT NULL DEFAULT 0,
        sample_job_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS automation_rules_status_idx
        ON automation_rules(status, updated_at);
    `,
  },
  {
    id: 'v16_conversation_proposals_and_state',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_proposals (
        id TEXT PRIMARY KEY NOT NULL,
        thread_key TEXT NOT NULL,
        approval_id TEXT,
        action_kind TEXT NOT NULL,
        job_ids_json TEXT NOT NULL DEFAULT '[]',
        resume_id TEXT,
        answers_json TEXT NOT NULL DEFAULT '{}',
        payload_json TEXT NOT NULL DEFAULT '{}',
        summary TEXT NOT NULL,
        shown_in_message_id TEXT,
        shown_at TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        expires_at TEXT NOT NULL,
        evidence_message_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_proposals_thread_status_idx
        ON agent_proposals(thread_key, status, expires_at);

      CREATE TABLE IF NOT EXISTS conversation_messages (
        id TEXT PRIMARY KEY NOT NULL,
        thread_key TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        topic TEXT,
        proposal_ids_json TEXT NOT NULL DEFAULT '[]',
        external_message_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_messages_thread_created_idx
        ON conversation_messages(thread_key, created_at);

      CREATE TABLE IF NOT EXISTS conversation_state (
        thread_key TEXT PRIMARY KEY NOT NULL,
        active_job_ids_json TEXT NOT NULL DEFAULT '[]',
        active_proposal_ids_json TEXT NOT NULL DEFAULT '[]',
        last_assistant_topic TEXT,
        last_assistant_message_id TEXT,
        last_shown_items_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 'v17_inbound_evidence_messages',
    sql: `
      CREATE TABLE IF NOT EXISTS inbound_evidence_messages (
        id TEXT PRIMARY KEY NOT NULL,
        thread_key TEXT NOT NULL,
        sender TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'imessage',
        text TEXT NOT NULL,
        webhook_verified INTEGER NOT NULL DEFAULT 1,
        allowlisted_sender INTEGER NOT NULL DEFAULT 1,
        source_kind TEXT NOT NULL DEFAULT 'webhook',
        received_at TEXT NOT NULL,
        consumed_at TEXT,
        consumed_for_proposal_id TEXT,
        consumed_for_action TEXT
      );
      CREATE INDEX IF NOT EXISTS inbound_evidence_thread_received_idx
        ON inbound_evidence_messages(thread_key, received_at);
    `,
  },
  {
    id: 'v18_standing_instructions',
    sql: `
      CREATE TABLE IF NOT EXISTS standing_instructions (
        id TEXT PRIMARY KEY NOT NULL,
        thread_key TEXT NOT NULL,
        label TEXT NOT NULL,
        action_scope TEXT NOT NULL,
        min_score INTEGER NOT NULL DEFAULT 85,
        role_families_json TEXT NOT NULL DEFAULT '[]',
        allowed_sites_json TEXT NOT NULL DEFAULT '[]',
        daily_cap INTEGER NOT NULL DEFAULT 10,
        duration_days INTEGER,
        expires_at TEXT,
        read_back_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_confirmation',
        proposal_message_id TEXT,
        confirm_message_id TEXT,
        created_at TEXT NOT NULL,
        confirmed_at TEXT,
        revoked_at TEXT,
        revoked_by TEXT
      );
      CREATE INDEX IF NOT EXISTS standing_instructions_status_idx
        ON standing_instructions(status, created_at);
      CREATE INDEX IF NOT EXISTS standing_instructions_thread_idx
        ON standing_instructions(thread_key, status);
    `,
  },
  {
    id: 'v19_application_audit_fields',
    sql: `
      ALTER TABLE applications ADD COLUMN resume_id TEXT;
      ALTER TABLE applications ADD COLUMN confirmation_ref TEXT;
      ALTER TABLE applications ADD COLUMN answers_json TEXT;
    `,
  },
  {
    id: 'v20_spec_foundation',
    sql: `
      DROP INDEX IF EXISTS applications_job_id_unique_idx;
      ALTER TABLE applications ADD COLUMN resume_version_id TEXT;
      ALTER TABLE applications ADD COLUMN ats TEXT;
      ALTER TABLE applications ADD COLUMN submit_key TEXT;
      ALTER TABLE applications ADD COLUMN confirmation_code TEXT;
      ALTER TABLE applications ADD COLUMN confirmation_text TEXT;
      ALTER TABLE applications ADD COLUMN final_url TEXT;
      ALTER TABLE applications ADD COLUMN started_at TEXT;
      CREATE INDEX IF NOT EXISTS applications_submit_key_idx ON applications(submit_key);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_applications_job_open
        ON applications(job_id) WHERE status NOT IN ('failed', 'withdrawn');

      ALTER TABLE conversation_messages ADD COLUMN dedupe_key TEXT;
      ALTER TABLE conversation_messages ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'sent';
      ALTER TABLE conversation_messages ADD COLUMN provider_id TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS conversation_messages_dedupe_idx
        ON conversation_messages(dedupe_key);

      CREATE TABLE IF NOT EXISTS job_sources (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        source_job_id TEXT NOT NULL,
        url TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS job_sources_source_id_unique_idx
        ON job_sources(source, source_job_id);
      CREATE INDEX IF NOT EXISTS job_sources_job_idx ON job_sources(job_id);

      CREATE TABLE IF NOT EXISTS resume_versions (
        id TEXT PRIMARY KEY NOT NULL,
        resume_id TEXT NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
        job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
        plan_json TEXT NOT NULL,
        rendered_json TEXT NOT NULL,
        pdf_path TEXT,
        verifier_ok INTEGER NOT NULL DEFAULT 0,
        verifier_report TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS resume_versions_job_idx ON resume_versions(job_id);

      CREATE TABLE IF NOT EXISTS questions (
        id TEXT PRIMARY KEY NOT NULL,
        application_id TEXT REFERENCES applications(id) ON DELETE CASCADE,
        job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
        field_key TEXT NOT NULL,
        label TEXT NOT NULL,
        field_type TEXT NOT NULL,
        options_json TEXT,
        suggestions_json TEXT,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        answer TEXT,
        scope TEXT NOT NULL DEFAULT 'global',
        asked_at TEXT,
        answered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS questions_open_idx ON questions(status, asked_at);

      CREATE TABLE IF NOT EXISTS host_budget (
        host TEXT PRIMARY KEY NOT NULL,
        tokens REAL NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outcomes (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        note TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS outcomes_unique_idx
        ON outcomes(job_id, kind, occurred_at);

      CREATE TABLE IF NOT EXISTS tuning_runs (
        id TEXT PRIMARY KEY NOT NULL,
        created_at TEXT NOT NULL,
        params_json TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        note TEXT
      );
    `,
  },
];

function reconcileAndNormalizeStoredJobs(sqlite: Database.Database): void {
  const rows = sqlite
    .prepare(
      `SELECT id, source, url, company, title, location, posted_at, source_posted_text, fetched_at, dedupe_hash, status, alternate_links_json
       FROM jobs
       ORDER BY fetched_at DESC, id ASC`,
    )
    .all() as Array<{
    id: string;
    source: string;
    url: string;
    company: string;
    title: string;
    location: string;
    posted_at: string | null;
    source_posted_text: string | null;
    fetched_at: string;
    dedupe_hash: string;
    status: string;
    alternate_links_json: string;
  }>;

  if (rows.length === 0) return;

  // Stage 1: park dedupe_hash values to avoid transient unique collisions while collapsing duplicates.
  const parkStmt = sqlite.prepare('UPDATE jobs SET dedupe_hash = ? WHERE id = ?');
  for (const r of rows) {
    parkStmt.run(`__reconcile_${r.id}`, r.id);
  }

  const updateSurvivorStmt = sqlite.prepare(
    `UPDATE jobs
     SET url = ?, company = ?, title = ?, location = ?, posted_at = ?, source_posted_text = ?, dedupe_hash = ?, status = ?, alternate_links_json = ?
     WHERE id = ?`,
  );
  const updateAltStmt = sqlite.prepare('UPDATE jobs SET alternate_links_json = ? WHERE id = ?');
  const deleteDupStmt = sqlite.prepare('DELETE FROM jobs WHERE id = ?');
  const repointTables = [
    'UPDATE job_scores SET job_id = ? WHERE job_id = ?',
    'UPDATE tailored_documents SET job_id = ? WHERE job_id = ?',
    'UPDATE approvals SET job_id = ? WHERE job_id = ?',
    'UPDATE applications SET job_id = ? WHERE job_id = ?',
    'UPDATE outreach SET job_id = ? WHERE job_id = ?',
    'UPDATE contacts SET job_id = ? WHERE job_id = ?',
    'UPDATE agent_tasks SET job_id = ? WHERE job_id = ?',
  ].map((sql) => sqlite.prepare(sql));

  const survivors = new Map<
    string,
    { id: string; altLinks: Array<{ source: string; url: string; fetchedAt?: string }> }
  >();
  const survivorsByRole = new Map<
    string,
    { id: string; altLinks: Array<{ source: string; url: string; fetchedAt?: string }> }
  >();

  for (const r of rows) {
    const cleanUrl = canonicalizeJobUrl(r.url);
    const cleanCompany = cleanJobFieldText(r.company, 'company') || r.company.trim();
    const cleanTitle = cleanJobFieldText(r.title, 'title') || r.title.trim();
    const cleanLocation = cleanJobFieldText(r.location, 'location');
    const parsedDate = r.posted_at
      ? {
          postedAt: r.posted_at,
          sourcePostedText: r.source_posted_text ?? r.posted_at.slice(0, 10),
        }
      : parsePostedDateWithText(r.source_posted_text);
    const validity = validateJobForMessage({
      title: cleanTitle,
      company: cleanCompany,
      url: cleanUrl,
      postedAt: parsedDate.postedAt,
    });
    const demotable =
      r.status === 'new' ||
      r.status === 'scored' ||
      r.status === 'below_threshold' ||
      r.status === 'rejected_gate';
    const nextStatus = !validity.valid && demotable ? 'incomplete' : r.status;
    const cleanHash = computeCleanDedupeHash(
      cleanCompany,
      cleanTitle,
      cleanLocation || 'See posting',
      cleanUrl,
    );
    const roleKey =
      cleanCompany && cleanTitle && cleanLocation
        ? `${cleanCompany
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()}|${cleanTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()}|${cleanLocation
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()}`
        : null;

    let rowAlt: Array<{ source: string; url: string; fetchedAt?: string }> = [];
    try {
      rowAlt = JSON.parse(r.alternate_links_json || '[]') as typeof rowAlt;
    } catch {
      rowAlt = [];
    }

    const existing =
      survivors.get(cleanHash) ?? (roleKey ? survivorsByRole.get(roleKey) : undefined);
    if (existing) {
      const merged = [...existing.altLinks];
      const candidates = [{ source: r.source, url: cleanUrl, fetchedAt: r.fetched_at }, ...rowAlt];
      for (const c of candidates) {
        if (!merged.some((m) => m.url === c.url)) {
          merged.push(c);
        }
      }
      existing.altLinks = merged;
      updateAltStmt.run(JSON.stringify(merged), existing.id);
      for (const stmt of repointTables) {
        try {
          stmt.run(existing.id, r.id);
        } catch {
          // Ignore optional FK/unique edge cases cleanly before cascade delete
        }
      }
      deleteDupStmt.run(r.id);
    } else {
      const entry = { id: r.id, altLinks: rowAlt };
      survivors.set(cleanHash, entry);
      if (roleKey) survivorsByRole.set(roleKey, entry);
      updateSurvivorStmt.run(
        cleanUrl,
        cleanCompany,
        cleanTitle,
        cleanLocation,
        parsedDate.postedAt,
        parsedDate.sourcePostedText,
        cleanHash,
        nextStatus,
        JSON.stringify(rowAlt),
        r.id,
      );
    }
  }
}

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
      if (migration.id === 'v7_clean_job_fields') {
        reconcileAndNormalizeStoredJobs(sqlite);
      }
      insertStmt.run(migration.id, new Date().toISOString());
      newlyApplied.push(migration.id);
    }
  });

  applyTx(pending);
  return newlyApplied;
}
