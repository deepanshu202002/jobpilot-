import {
  blob,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const providerConfigs = sqliteTable('provider_configs', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  model: text('model').notNull(),
  embeddingModel: text('embedding_model'),
  priority: integer('priority').notNull().default(10),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  localOnly: integer('local_only', { mode: 'boolean' }).notNull().default(false),
  keySecretRef: text('key_secret_ref'),
  rpmLimit: integer('rpm_limit').notNull().default(30),
  dailyLimit: integer('daily_limit').notNull().default(1000),
});

export const providerUsage = sqliteTable(
  'provider_usage',
  {
    id: text('id').primaryKey(),
    providerId: text('provider_id')
      .notNull()
      .references(() => providerConfigs.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    requests: integer('requests').notNull().default(0),
    tokens: integer('tokens').notNull().default(0),
    errors: integer('errors').notNull().default(0),
  },
  (table) => [uniqueIndex('provider_usage_provider_day_idx').on(table.providerId, table.day)],
);

export const profile = sqliteTable('profile', {
  id: integer('id').primaryKey(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull().default(''),
  phone: text('phone').notNull().default(''),
  location: text('location').notNull().default(''),
  linksJson: text('links_json').notNull().default('{}'),
  preferencesJson: text('preferences_json').notNull().default('{}'),
  updatedAt: text('updated_at').notNull(),
});

export const resumes = sqliteTable(
  'resumes',
  {
    id: text('id').primaryKey(),
    roleTag: text('role_tag').notNull(),
    label: text('label').notNull(),
    filename: text('filename').notNull(),
    filePath: text('file_path').notNull(),
    parsedJson: text('parsed_json'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('resumes_role_tag_idx').on(table.roleTag)],
);

export const profileFacts = sqliteTable(
  'profile_facts',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    text: text('text').notNull(),
    structuredJson: text('structured_json').notNull().default('{}'),
    sourceResumeId: text('source_resume_id').references(() => resumes.id, {
      onDelete: 'set null',
    }),
    embedding: blob('embedding', { mode: 'buffer' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('profile_facts_kind_idx').on(table.kind)],
);

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    url: text('url').notNull(),
    company: text('company').notNull(),
    title: text('title').notNull(),
    location: text('location').notNull().default(''),
    remote: integer('remote', { mode: 'boolean' }).notNull().default(false),
    description: text('description').notNull(),
    salaryText: text('salary_text'),
    postedAt: text('posted_at'),
    fetchedAt: text('fetched_at').notNull(),
    dedupeHash: text('dedupe_hash').notNull(),
    status: text('status').notNull().default('new'),
    searchQuery: text('search_query'),
  },
  (table) => [
    uniqueIndex('jobs_dedupe_hash_idx').on(table.dedupeHash),
    index('jobs_status_posted_idx').on(table.status, table.postedAt),
    index('jobs_company_idx').on(table.company),
  ],
);

export const jobScores = sqliteTable(
  'job_scores',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    resumeId: text('resume_id').references(() => resumes.id, { onDelete: 'set null' }),
    score: real('score').notNull(),
    reasonsJson: text('reasons_json').notNull().default('[]'),
    hardMismatchesJson: text('hard_mismatches_json').notNull().default('[]'),
    detailsJson: text('details_json').notNull().default('{}'),
    model: text('model').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('job_scores_job_id_idx').on(table.jobId)],
);

export const jobRequirementsCache = sqliteTable('job_requirements_cache', {
  dedupeHash: text('dedupe_hash').primaryKey(),
  requirementsJson: text('requirements_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const tailoredDocuments = sqliteTable('tailored_documents', {
  id: text('id').primaryKey(),
  jobId: text('job_id')
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  resumeId: text('resume_id')
    .notNull()
    .references(() => resumes.id, { onDelete: 'cascade' }),
  resumePdfPath: text('resume_pdf_path'),
  coverLetterPdfPath: text('cover_letter_pdf_path'),
  contentJson: text('content_json').notNull(),
  factIdsJson: text('fact_ids_json').notNull().default('[]'),
  validationStatus: text('validation_status').notNull().default('passed'),
  isStale: integer('is_stale', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const approvals = sqliteTable(
  'approvals',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('pending'),
    messageRef: text('message_ref'),
    requestedAt: text('requested_at').notNull(),
    decidedAt: text('decided_at'),
  },
  (table) => [index('approvals_status_idx').on(table.status)],
);

export const applications = sqliteTable(
  'applications',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    tailoredDocumentId: text('tailored_document_id').references(() => tailoredDocuments.id, {
      onDelete: 'set null',
    }),
    mode: text('mode').notNull().default('dry_run'),
    status: text('status').notNull(),
    submittedAt: text('submitted_at'),
    screenshotPath: text('screenshot_path'),
    error: text('error'),
  },
  (table) => [uniqueIndex('applications_job_id_unique_idx').on(table.jobId)],
);

export const answerBank = sqliteTable(
  'answer_bank',
  {
    id: text('id').primaryKey(),
    questionText: text('question_text').notNull(),
    questionNorm: text('question_norm').notNull(),
    answerText: text('answer_text').notNull(),
    factIdsJson: text('fact_ids_json').notNull().default('[]'),
    embedding: blob('embedding', { mode: 'buffer' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('answer_bank_question_norm_idx').on(table.questionNorm)],
);

export const emailTemplates = sqliteTable('email_templates', {
  id: text('id').primaryKey(),
  roleTag: text('role_tag').notNull(),
  subjectTemplate: text('subject_template').notNull(),
  bodyTemplate: text('body_template').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const outreach = sqliteTable('outreach', {
  id: text('id').primaryKey(),
  jobId: text('job_id')
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  toEmail: text('to_email').notNull(),
  templateId: text('template_id').references(() => emailTemplates.id, {
    onDelete: 'set null',
  }),
  gmailDraftId: text('gmail_draft_id'),
  status: text('status').notNull().default('drafted'),
  createdAt: text('created_at').notNull(),
});

export const emails = sqliteTable(
  'emails',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').notNull(),
    threadId: text('thread_id'),
    fromAddr: text('from_addr').notNull(),
    subject: text('subject').notNull(),
    classification: text('classification').notNull(),
    applicationId: text('application_id').references(() => applications.id, {
      onDelete: 'set null',
    }),
    receivedAt: text('received_at').notNull(),
  },
  (table) => [
    uniqueIndex('emails_message_id_unique_idx').on(table.messageId),
    index('emails_application_id_idx').on(table.applicationId),
  ],
);

export const runs = sqliteTable('runs', {
  id: text('id').primaryKey(),
  trigger: text('trigger').notNull(),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  status: text('status').notNull().default('running'),
  statsJson: text('stats_json').notNull().default('{}'),
});

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    ts: text('ts').notNull(),
    runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    target: text('target').notNull(),
    payloadJson: text('payload_json').notNull().default('{}'),
  },
  (table) => [
    index('audit_log_ts_idx').on(table.ts),
    index('audit_log_run_id_idx').on(table.runId),
  ],
);

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull(),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
});
