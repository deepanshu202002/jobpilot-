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
    provenanceSource: text('provenance_source').notNull().default('user_confirmed'),
    provenanceChannel: text('provenance_channel').notNull().default('dashboard'),
    provenanceActor: text('provenance_actor').notNull().default('user'),
    version: integer('version').notNull().default(1),
    confirmedAt: text('confirmed_at'),
    embedding: blob('embedding', { mode: 'buffer' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('profile_facts_kind_idx').on(table.kind)],
);

export const profileFactVersions = sqliteTable(
  'profile_fact_versions',
  {
    id: text('id').primaryKey(),
    factId: text('fact_id')
      .notNull()
      .references(() => profileFacts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    kind: text('kind').notNull(),
    text: text('text').notNull(),
    structuredJson: text('structured_json').notNull().default('{}'),
    provenanceSource: text('provenance_source').notNull(),
    provenanceChannel: text('provenance_channel').notNull(),
    provenanceActor: text('provenance_actor').notNull(),
    confirmedAt: text('confirmed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('profile_fact_versions_fact_id_idx').on(table.factId, table.version)],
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
    sourcePostedText: text('source_posted_text'),
    fetchedAt: text('fetched_at').notNull(),
    dedupeHash: text('dedupe_hash').notNull(),
    status: text('status').notNull().default('new'),
    searchQuery: text('search_query'),
    alternateLinksJson: text('alternate_links_json').notNull().default('[]'),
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
  status: text('status').notNull().default('ready'),
  errorMessage: text('error_message'),
  violationsJson: text('violations_json').notNull().default('[]'),
  resumePdfBytes: integer('resume_pdf_bytes'),
  resumePdfPages: integer('resume_pdf_pages'),
  coverLetterPdfBytes: integer('cover_letter_pdf_bytes'),
  coverLetterPdfPages: integer('cover_letter_pdf_pages'),
  generationMs: integer('generation_ms'),
  updatedAt: text('updated_at').notNull().default(''),
  isStale: integer('is_stale', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const approvals = sqliteTable(
  'approvals',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('application'),
    targetId: text('target_id'),
    actionPayloadJson: text('action_payload_json').notNull().default('{}'),
    actionHash: text('action_hash'),
    renderedSummary: text('rendered_summary'),
    confirmationCodeHash: text('confirmation_code_hash'),
    codeExpiresAt: text('code_expires_at'),
    codeConsumedAt: text('code_consumed_at'),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('pending'),
    messageRef: text('message_ref'),
    requestedAt: text('requested_at').notNull(),
    decidedAt: text('decided_at'),
  },
  (table) => [
    index('approvals_status_idx').on(table.status),
    index('approvals_kind_target_idx').on(table.kind, table.targetId),
  ],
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

export const companies = sqliteTable(
  'companies',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    normName: text('norm_name').notNull(),
    domain: text('domain'),
    careersUrl: text('careers_url'),
    contextJson: text('context_json').notNull().default('[]'),
    fetchedAt: text('fetched_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [
    uniqueIndex('companies_norm_name_unique_idx').on(table.normName),
    index('companies_domain_idx').on(table.domain),
  ],
);

export const contacts = sqliteTable(
  'contacts',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id').references(() => companies.id, { onDelete: 'set null' }),
    companyName: text('company_name').notNull(),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    name: text('name'),
    roleTitle: text('role_title'),
    type: text('type').notNull(),
    sourceUrl: text('source_url').notNull(),
    sourceSnippet: text('source_snippet').notNull().default(''),
    verifiedMx: text('verified_mx').notNull().default('unverified'),
    roleBased: integer('role_based', { mode: 'boolean' }).notNull().default(true),
    domainMatch: integer('domain_match', { mode: 'boolean' }).notNull().default(false),
    confidence: text('confidence').notNull().default('medium'),
    confidenceScore: real('confidence_score').notNull().default(0.5),
    reason: text('reason').notNull().default(''),
    status: text('status').notNull().default('active'),
    foundAt: text('found_at').notNull(),
    lastChecked: text('last_checked').notNull(),
    expiresAt: text('expires_at'),
  },
  (table) => [
    index('contacts_company_idx').on(table.companyId, table.companyName),
    index('contacts_email_idx').on(table.email),
    index('contacts_status_idx').on(table.status),
    index('contacts_job_id_idx').on(table.jobId),
  ],
);

export const emailTemplates = sqliteTable('email_templates', {
  id: text('id').primaryKey(),
  roleTag: text('role_tag').notNull(),
  subjectTemplate: text('subject_template').notNull(),
  bodyTemplate: text('body_template').notNull(),
  tone: text('tone').notNull().default('concise'),
  kind: text('kind').notNull().default('application'),
  variablesJson: text('variables_json').notNull().default('[]'),
  updatedAt: text('updated_at').notNull(),
});

export const outreach = sqliteTable(
  'outreach',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    companyId: text('company_id').references(() => companies.id, { onDelete: 'set null' }),
    contactId: text('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    toEmail: text('to_email').notNull(),
    templateId: text('template_id').references(() => emailTemplates.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull().default('application'),
    subject: text('subject').notNull().default(''),
    subjectOptionsJson: text('subject_options_json').notNull().default('[]'),
    body: text('body').notNull().default(''),
    tone: text('tone').notNull().default('concise'),
    coverLetterText: text('cover_letter_text').notNull().default(''),
    coverLetterPath: text('cover_letter_path'),
    attachmentsJson: text('attachments_json').notNull().default('[]'),
    factIdsJson: text('fact_ids_json').notNull().default('[]'),
    companyFactIdsJson: text('company_fact_ids_json').notNull().default('[]'),
    groundingJson: text('grounding_json').notNull().default('[]'),
    validationStatus: text('validation_status').notNull().default('passed'),
    violationsJson: text('violations_json').notNull().default('[]'),
    approvalHash: text('approval_hash'),
    approvalId: text('approval_id'),
    confirmedSensitiveContact: integer('confirmed_sensitive_contact', { mode: 'boolean' })
      .notNull()
      .default(false),
    gmailDraftId: text('gmail_draft_id'),
    gmailMessageId: text('gmail_message_id'),
    gmailThreadId: text('gmail_thread_id'),
    status: text('status').notNull().default('drafted'),
    sentAt: text('sent_at'),
    updatedAt: text('updated_at').notNull().default(''),
    error: text('error'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('outreach_company_idx').on(table.companyId),
    index('outreach_email_idx').on(table.toEmail),
    index('outreach_status_idx').on(table.status),
    index('outreach_job_id_idx').on(table.jobId),
    index('outreach_thread_id_idx').on(table.gmailThreadId),
  ],
);

export const outreachEvents = sqliteTable(
  'outreach_events',
  {
    id: text('id').primaryKey(),
    outreachId: text('outreach_id')
      .notNull()
      .references(() => outreach.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payloadJson: text('payload_json').notNull().default('{}'),
    ts: text('ts').notNull(),
  },
  (table) => [index('outreach_events_outreach_id_idx').on(table.outreachId, table.ts)],
);

export const suppressionList = sqliteTable(
  'suppression_list',
  {
    id: text('id').primaryKey(),
    emailOrDomain: text('email_or_domain').notNull(),
    kind: text('kind').notNull().default('email'),
    reason: text('reason').notNull(),
    sourceMessageId: text('source_message_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('suppression_list_target_unique_idx').on(table.emailOrDomain)],
);

export const emails = sqliteTable(
  'emails',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').notNull(),
    threadId: text('thread_id'),
    fromAddr: text('from_addr').notNull(),
    subject: text('subject').notNull(),
    bodyText: text('body_text'),
    classification: text('classification').notNull(),
    applicationId: text('application_id').references(() => applications.id, {
      onDelete: 'set null',
    }),
    outreachId: text('outreach_id').references(() => outreach.id, { onDelete: 'set null' }),
    direction: text('direction').notNull().default('inbound'),
    receivedAt: text('received_at').notNull(),
  },
  (table) => [
    uniqueIndex('emails_message_id_unique_idx').on(table.messageId),
    index('emails_application_id_idx').on(table.applicationId),
    index('emails_thread_id_idx').on(table.threadId),
    index('emails_outreach_id_idx').on(table.outreachId),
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

export const agentServiceTokens = sqliteTable(
  'agent_service_tokens',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    tokenHash: text('token_hash').notNull(),
    scopesJson: text('scopes_json').notNull().default('["read"]'),
    allowedIpsJson: text('allowed_ips_json').notNull().default('[]'),
    revokedAt: text('revoked_at'),
    expiresAt: text('expires_at'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('agent_service_tokens_hash_idx').on(table.tokenHash)],
);

export const agentIdempotency = sqliteTable('agent_idempotency', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  actionName: text('action_name').notNull(),
  requestHash: text('request_hash').notNull(),
  status: text('status').notNull().default('pending'),
  responseJson: text('response_json'),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
});

export const agentTasks = sqliteTable(
  'agent_tasks',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('queued'),
    runId: text('run_id'),
    jobId: text('job_id'),
    idempotencyKey: text('idempotency_key'),
    progressJson: text('progress_json').notNull().default('{}'),
    resultSummaryJson: text('result_summary_json'),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('agent_tasks_status_idx').on(table.status),
    index('agent_tasks_run_id_idx').on(table.runId),
  ],
);

export const agentNotifications = sqliteTable(
  'agent_notifications',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    verbatimText: text('verbatim_text').notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at'),
    deliveredAt: text('delivered_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('agent_notifications_dedupe_unique_idx').on(table.dedupeKey),
    index('agent_notifications_status_idx').on(table.status, table.nextAttemptAt),
  ],
);

export const agentDigests = sqliteTable(
  'agent_digests',
  {
    id: text('id').primaryKey(),
    runId: text('run_id'),
    kind: text('kind').notNull().default('run'),
    summaryJson: text('summary_json').notNull(),
    messagesJson: text('messages_json').notNull(),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('agent_digests_created_at_idx').on(table.createdAt),
    index('agent_digests_run_id_idx').on(table.runId),
  ],
);

export const agentDigestItems = sqliteTable(
  'agent_digest_items',
  {
    id: text('id').primaryKey(),
    digestId: text('digest_id')
      .notNull()
      .references(() => agentDigests.id, { onDelete: 'cascade' }),
    itemNumber: integer('item_number').notNull(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    score: integer('score'),
    band: text('band').notNull().default('apply'),
    postedFriendly: text('posted_friendly').notNull(),
    snapshotJson: text('snapshot_json').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [
    uniqueIndex('agent_digest_items_num_unique_idx').on(table.digestId, table.itemNumber),
    index('agent_digest_items_job_id_idx').on(table.jobId),
  ],
);
