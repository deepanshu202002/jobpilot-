# Mail Writing, Contact Discovery & Guarded Outreach Plan (`docs/MAIL-PLAN.md`)

> Status: Architecture & Implementation Plan (derived from inspecting `packages/*`, `apps/server/*`, and `apps/web/*`).
> Workspace packages (`pnpm-workspace.yaml`): `apps/*` and `packages/*` (`agents`, `apply`, `channels`, `core`, `db`, `llm`, `mail`, `matching`, `plugins`, `rag`, `shared`, `sources`, `tailor`). Neither `packages/company` nor `packages/jd` exists separately; structured JD extraction lives in `packages/matching/src/extract.ts` (`JobRequirements`), and lightweight company context/domain caching will live alongside contacts in `packages/contacts` + `packages/db`.

---

## 1. Existing Components to Reuse

### 1.1 Mail & Ingestion (`packages/mail`)

- **`GmailClient`** (`packages/mail/src/gmail-client.ts`):
  - Connects via **IMAP + App Password** (`imap.gmail.com:993`, TLS) using `imapflow` and `mailparser` (`createImapClient`, `testConnection`, `fetchRecentMessages`, `createDraft` appending to `[Gmail]/Drafts` with `['\\Draft']`).
  - Settings keys: `gmail_config` (`{ user?: string }`) and `gmail_app_password` (`{ ciphertext?: string }` encrypted via `SecretsVault`), with `process.env.GMAIL_USER` / `process.env.GMAIL_APP_PASSWORD` fallback.
  - `buildOAuthUrl(clientId, clientSecret, redirectUri)` already exists using `googleapis` (`access_type: 'offline'`, scopes `gmail.readonly`, `gmail.compose`). We will extend OAuth2 scopes with `gmail.send`, wire token exchange/refresh storage in `SecretsVault`, and support both Gmail API and SMTP-over-TLS (`smtp.gmail.com:465`) using the existing credentials.
- **`OutreachService`** (`packages/mail/src/outreach.ts`):
  - Already orchestrates `FactRetriever.retrieveRelevantFacts`, `wrapUntrustedData('job_description', ...)`, `LlmService.completeJson`, `GmailClient.createDraft`, `PolicyGuard.assertDailyCap('outreach', ...)`, and `AuditLogger.log`.
- **`parseJobAlertEmail` & `GmailAlertsSource`** (`packages/mail/src/alert-parser.ts`):
  - Registered as `'gmail-alerts'` in `apps/server/src/context.ts`; keep unchanged for inbound job alert parsing.
- **`ReplyTracker` & `classifyEmailHeuristic`** (`packages/mail/src/reply-classifier.ts`):
  - Classifies inbound messages (`interview | assessment | rejection | alert | other`) via heuristic + LLM fallback (`wrapUntrustedData('email_message', ...)`), upserts into `emails`, notifies via `ApprovalManager.notify`, and builds `buildDailySummary()`. We will extend this to detect bounces and opt-out/unsubscribe replies, link replies to `outreach` threads, and auto-suppress hard-bounced / opt-out addresses.

### 1.2 Tailoring, Grounding & PDFs (`packages/tailor`)

- **`TailorService` & `composeGroundedFallback`** (`packages/tailor/src/rewriter.ts`):
  - Canonical RAG + retry-with-feedback-on-validation-failure pattern (`maxAttempts = 3`), `document.updated` SSE emission, and `tailor.generate` audit logging.
- **`validateTailoredContent`** (`packages/tailor/src/validator.ts`):
  - Deterministic grounding validator checking `factIds` citations, numbers/metrics (`extractNumbersAndMetrics`), and entities/technologies (`extractTechAndProperTokens` with `STOP_CAPS` and `allowJobContextTokens`). Export and reuse these exact helpers for grounded email & cover letter validation.
- **`templates.ts` & `pdf.ts`** (`packages/tailor/src/templates.ts`, `packages/tailor/src/pdf.ts`):
  - `renderResumeHtml`, `renderCoverLetterHtml`, `renderTailoredDocumentHtml`, and `renderPdfFromHtmlWithMeta` (atomic `.tmp` write, `%PDF-` verification, `inspectPdfBuffer` page count check).
- **4A Document Preview Foundation (`v4_tailored_document_meta`)**:
  - `packages/db/src/migrations.ts` and `packages/db/src/schema.ts` already store `status`, `error_message`, `violations_json`, `resume_pdf_bytes`, `resume_pdf_pages`, `cover_letter_pdf_bytes`, `cover_letter_pdf_pages`, `generation_ms`, and `updated_at` on `tailored_documents`. We will complete the `/documents/:id/preview` and `/documents/:id/download` server endpoints and `PdfPreview` HTML fallback so email attachments and cover letter previews work reliably.

### 1.3 Core Safety, Scheduling, Auditing & Events (`packages/core`)

- **`PolicyGuard`** (`packages/core/src/policy-guard.ts`):
  - Reuse `assertAllowedUrl` (SSRF protection blocking private IPs/localhost/non-HTTP schemes), `assertToolRateLimit`, `assertDailyCap`, and `sanitizeUntrustedText` / `wrapUntrustedData`. Add `assertCanSendOutreach` enforcing approval hash match, contact eligibility, suppression, per-domain cooldown interval, daily send cap, and active-hours window.
- **`Scheduler`** (`packages/core/src/scheduler.ts`):
  - Reuse `schedule(name, expression, handler)` for periodic reply/bounce syncing and single follow-up draft generation.
- **`AuditLogger` & `SecretsVault`** (`packages/core/src/audit.ts`, `packages/core/src/secrets.ts`):
  - Reuse AES-256-GCM encryption in `SecretsVault` and `auditLogger.log` with secret redaction across all discovery, composition, edit, approval, send, bounce, and suppression events.
- **`EventBus`** (`packages/core/src/event-bus.ts`):
  - Reuse `EventBus.emit` / `subscribe` for `outreach.updated` and `mail.synced` SSE events.

### 1.4 Channels & Agents (`packages/channels`, `packages/agents`)

- **`ApprovalManager`** (`packages/channels/src/approval-manager.ts`):
  - Reuse channel dispatch (`telegram` / `inkbox` / `dashboard`) and `notify()`.
- **`InkboxChannel`** (`packages/channels/src/inkbox.ts`) & **`TelegramChannel`** (`packages/channels/src/telegram.ts`):
  - Reuse two-way iMessage polling (`pollInboundIMessages`), short-code approval mapping, Telegram inline keyboards, and free-text routing into `ChatAssistant`.
- **`ChatAssistant` & `PiAgentRuntime`** (`packages/agents/src/chat-assistant.ts`, `packages/agents/src/runtime.ts`):
  - Reuse `ChatAssistant`'s Zod-validated `TOOLS` registry + `completeWithTools` + JSON fallback + persistent `chat_session:<id>` state, and `PiAgentRuntime` tool allowlist/rate-limit/audit hook.

### 1.5 Server & Web UI (`apps/server`, `apps/web`)

- **Server**: `apps/server/src/context.ts`, `apps/server/src/app.ts`, `apps/server/src/routes/mail.ts`, `apps/server/src/routes/approvals.ts`, `apps/server/src/routes/jobs.ts`.
- **Web**: `apps/web/src/api/client.ts`, `OutreachPage.tsx`, `JobDetailPage.tsx`, `ApprovalsPage.tsx`, `SettingsPage.tsx`, `AppShell.tsx`, `useSSE.ts`.

---

## 2. What Must Be Added

### 2.1 `packages/contacts` (`@jobpilot/contacts`)

- **Allowed Discovery Sources (in strict priority order)**:
  1. **Job Posting**: extract `mailto:` links, "send your CV to" / apply instructions, and literal emails from `jobs.description`, `jobs.url`, and `jobs.alternateLinks`.
  2. **Official Company Pages**: fetch official company domain `/careers`, `/jobs`, `/about`, `/contact`, `/team` pages (derived from ATS links, job URL, or company homepage when known).
  3. **Official ATS Posting Page**: fetch the canonical Greenhouse / Lever / Ashby posting URL for that job if present.
  4. **Manual Input**: contact email added manually by the user.
- **Hard Rules Enforced in Code**:
  - Record only literal email addresses found on those sources, with `source_url`, `source_snippet`, and `found_at` timestamp.
  - **Never** guess or permute addresses from name patterns, never perform SMTP `RCPT TO`/`VRFY` probing, never query scraped/purchased databases or personal profile pages, and never call third-party enrichment APIs.
  - **Guarded Fetcher**: every HTTP fetch validates URL via `PolicyGuard.assertAllowedUrl` and `PolicyGuard.assertToolRateLimit`, enforces timeouts, response size limits, and per-domain request cooldowns, wraps fetched text in `wrapUntrustedData('company_page', ...)`, and **stops immediately on CAPTCHA, login wall, HTTP 403 challenge, or HTTP 429** without bypassing.
  - **Classification**: `application_inbox` (`jobs@`, `careers@`, `hr@`, `recruitment@`, `talent@`, `apply@`), `named_recruiter` (listed on the posting/careers page with recruiting context), `generic_info` (`info@`, `contact@`, `hello@`), `personal` (named individual not tied to hiring or free webmail). Default eligible: `application_inbox` and `named_recruiter`. `generic_info` and `personal` require explicit per-send user confirmation (or Settings override).
  - **Validation**: RFC syntax check, normalized company domain plausibility check, DNS MX record lookup (`node:dns/promises` `resolveMx`, injectable for tests), `role_based` vs `person_based` flag, `confidence` (`high | medium | low` + numeric score) and `reason`. If no eligible contact is found, return explicit guidance offering **"Apply through the portal"** or **"Add a contact manually"** — never fabricate a fallback address (and remove the fabricated `careers@${fallbackDomain}.com` in `apps/server/src/context.ts:545`).
  - **Suppression List**: `isSuppressed(email)` checks exact email and domain matches in `suppression_list` plus `preferences.blockedCompanies`. Automatically honors hard bounces and `"unsubscribe"` / `"stop"` replies.
  - **TTL Caching**: cache discovered contacts and sourced `CompanyContext` per company in SQLite (`companies` + `contacts`), refreshing only after TTL (default 7 days).

### 2.2 `packages/tailor` (Cover Letter Generator & Attachment Verification)

- **Dedicated `generateCoverLetter` method**:
  - Generates a grounded one-page cover letter (plain text + `coverLetterParagraphs` + PDF via `renderCoverLetterHtml` / `renderPdfFromHtmlWithMeta`) using `StructuredJD` (`JobRequirements`), retrieved `ProfileFact`s, optional sourced `CompanyContext` facts, and user tone (`formal | friendly | concise`).
  - Reuses `validateTailoredContent` so every candidate claim cites `factIds` and company mentions use only sourced `CompanyContext` facts (or a neutral company-claim-free version when `CompanyContext` is missing).
- **Attachment Verification**:
  - Helper verifying that `resumePdfPath` / `coverLetterPdfPath` resolve safely under `config.paths.pdfsDir`, exist on disk, are non-empty valid `%PDF-` files, and produce clean ATS-friendly attachment filenames (e.g., `Ada_Lovelace_AI_Engineer_Resume.pdf`).

### 2.3 `packages/mail` (Grounded Composition, Guarded Sending, Tracking & Follow-Up)

- **Grounded Email Composition (`composeOutreachEmail`)**:
  - Inputs: `Job`, `StructuredJD`, optional `CompanyContext` (sourced facts only), `TailoredDocument`, retrieved `ProfileFact`s, role-tagged `EmailTemplate` (`{{name}}`, `{{role}}`, `{{company}}`, `{{project_highlight}}`, `{{title}}`, `{{facts}}`), contact classification, tone (`formal | friendly | concise`), `kind` (`application | follow_up | reply`), and optional `customInstructions`.
  - Produces: `subjectOptions` (array of honest, non-deceptive subjects), `subject`, `body`, `coverLetterText`, `coverLetterParagraphs`, `factIds`, `companyFactIds`, sentence/block grounding annotations (`groundingMap`), and sender signature (name + phone/LinkedIn only when enabled in mail settings).
  - Enforces grounding rules in code (`validateOutreachEmail` reusing `extractNumbersAndMetrics` and `extractTechAndProperTokens` from `@jobpilot/tailor`): rejects/retries ungrounded candidate claims, blocks wholesale JD copying, forbids claiming candidate used company products without a supporting fact, and requires `CompanyContext` citation for company claims.
  - **User Edit Re-Validation**: `updateOutreachDraft` re-runs `validateOutreachEmail` after every user edit, persists `validation_status` (`passed | warning`) and `violations_json` as non-blocking warnings (user edits remain allowed but clearly flagged), and recomputes `approval_hash`.
- **Guarded Sending (`sendOutreach`)**:
  - **Default mode**: `'draft'` (creates Gmail draft in `[Gmail]/Drafts` via Gmail API or IMAP; never sends).
  - **Opt-in send mode**: `'send'` (via Gmail API OAuth2 `users.messages.send` or SMTP-over-TLS `smtp.gmail.com:465` using existing encrypted App Password credentials).
  - **Canonical `approval_hash`**: SHA-256 over `{ toEmail, subject, body, attachmentsJson, kind }`. Any edit after approval invalidates approval (`status -> 'drafted'`, `approval_hash` recomputed).
  - **Hard Pre-Send Checks (`PolicyGuard.assertCanSendOutreach`)**:
    1. Explicit human approval (`status === 'approved'`) with matching `approval_hash` and `mailSendMode === 'send'`.
    2. Contact eligible (`application_inbox` / `named_recruiter`, or `confirmedSensitiveContact === true` for `generic_info` / `personal`) and not on `suppression_list` or `blockedCompanies`.
    3. Attachments exist and pass `%PDF-` openability verification.
    4. Deduplication & pacing: no duplicate outreach for `(jobId, toEmail)`; per-domain interval check (default 7 days since last send to same domain); daily send cap (default 10, hard max 25); active-hours window check; randomized inter-send delay.
    5. No bulk/mass send, no tracking pixels, no link shorteners, no hidden text.
  - **Gmail Failure Handling**: classify 401/403 auth errors and 429/rate-limit responses clearly, mark `outreach.status = 'failed'`, record `error` + `outreach_events`, and halt further sends.
- **Reply / Bounce Tracking & Single Follow-Up**:
  - `ReplyTracker.classifyAndStoreMessages` matches inbound messages by `gmail_thread_id` / `inReplyTo` / `references` first, then sender/company; detects `bounce` (DSN / `mailer-daemon` / 550) and `unsubscribe` ("unsubscribe", "stop", "remove me", "do not contact"), auto-adds to `suppression_list`, updates `outreach.status` (`bounced` / `replied` / `suppressed`), records `outreach_events`, and notifies Dashboard + Inkbox iMessage.
  - Single follow-up scheduler job: after `followUpWaitDays` (default 7) with no reply/bounce and not suppressed, drafts **at most 1** polite `follow_up` email per job thread and queues it for user approval (never auto-sends).

### 2.4 `packages/agents` & `packages/channels`

- **Typed Agent Tools (`ChatAssistant`)**:
  - `find_company_contact(jobRef)`
  - `write_application_email(jobRef, contactId/toEmail, tone?, templateId?, customInstructions?)`
  - `write_cover_letter(jobRef, tone?)`
  - `request_email_approval(outreachId)`
  - **No `send_email` tool**: planner cannot send mail; sending only happens via human approval action.
- **Approval Cards & Free-Text Read-Back (`InkboxChannel`, `TelegramChannel`, Dashboard)**:
  - Outreach approval cards show recipient (`toEmail` + classification/MX), subject, body excerpt, attachment list, and Approve / Edit / Skip actions.
  - Free-text replies are parsed by `ChatAssistant` and **always read back** for explicit confirmation (e.g., `"Send this email to jobs@company.com with your ML resume?"`) before any state-changing action.

---

## 3. Database Migration `v5_mail_outreach` (`packages/db`)

Add migration `v5_mail_outreach` in `packages/db/src/migrations.ts`, mirrored in `packages/db/src/schema.ts`, `packages/shared/src/constants.ts`, `packages/shared/src/schemas.ts`, and `packages/db/src/repositories/data-lifecycle.ts`:

1. **`companies`**: `id`, `name`, `norm_name` (unique index), `domain`, `careers_url`, `context_json` (sourced snippets with `sourceUrl`, `fetchedAt`), `fetched_at`, `expires_at`.
2. **`contacts`**: `id`, `company_id` (FK `companies.id` set null), `company_name`, `job_id` (FK `jobs.id` set null), `email`, `name`, `role_title`, `type` (`application_inbox | named_recruiter | generic_info | personal`), `source_url`, `source_snippet`, `verified_mx` (`unverified | syntax_ok | mx_valid | invalid`), `role_based` (INTEGER boolean), `domain_match` (INTEGER boolean), `confidence` (`high | medium | low`), `confidence_score` (REAL), `reason`, `status` (`active | unconfirmed | suppressed | invalid`), `found_at`, `last_checked`, `expires_at`. Indexes on `(company_id, company_name)`, `(email)`, `(status)`, `(job_id)`.
3. **`outreach` extensions**: keep `id`, `job_id`, `to_email`, `template_id`, `gmail_draft_id`, `status`, `created_at`; add `company_id`, `contact_id`, `kind` (`application | follow_up | reply`), `subject`, `subject_options_json`, `body`, `tone` (`formal | friendly | concise`), `cover_letter_text`, `cover_letter_path`, `attachments_json`, `fact_ids_json`, `company_fact_ids_json`, `grounding_json`, `validation_status`, `violations_json`, `approval_hash`, `approval_id`, `confirmed_sensitive_contact`, `gmail_message_id`, `gmail_thread_id`, `sent_at`, `updated_at`, `error`. Indexes on `(company_id)`, `(to_email)`, `(status)`, `(job_id)`, `(gmail_thread_id)`.
4. **`outreach_events`**: `id`, `outreach_id` (FK `outreach.id` cascade), `type` (`drafted | approved | sent | bounced | replied | suppressed | failed | discarded`), `payload_json`, `ts`. Index on `(outreach_id, ts)`.
5. **`suppression_list`**: `id`, `email_or_domain`, `kind` (`email | domain`), `reason`, `source_message_id`, `created_at`. Unique index on `(email_or_domain)`.
6. **`email_templates` extensions**: add `tone` (`formal | friendly | concise`), `kind` (`application | follow_up | reply`), `variables_json`.
7. **`emails` extensions**: add `body_text`, `outreach_id` (FK `outreach.id` set null), `direction` (`inbound | outbound`). Indexes on `(thread_id)`, `(outreach_id)`.

---

## 4. Phased Delivery Plan

1. **Phase 1 — Shared Contracts, DB Migration `v5_mail_outreach` & `packages/contacts`**:
   - Shared schemas & constants (`packages/shared`), migration + Drizzle schema + repositories (`ContactsRepository`, `MailRepository`, `data-lifecycle.ts`), and `packages/contacts` (prioritized literal contact discovery, guarded fetcher with CAPTCHA/429 stop, classifier, DNS MX check, TTL caching, suppression service).
2. **Phase 2 — Grounded Cover Letter, 4A Preview & Email Composer (`packages/tailor`, `packages/mail`)**:
   - `generateCoverLetter` + attachment verification (`packages/tailor`), `GET /documents/:id/preview` & `/download` + `PdfPreview` HTML fallback, and `OutreachService` grounded composition, citation validation, user-edit warning re-validation, and `approval_hash`.
3. **Phase 3 — Guarded Sending, Reply/Bounce Tracking & Single Follow-Up (`packages/core`, `packages/mail`)**:
   - `PolicyGuard.assertCanSendOutreach`, `GmailClient` OAuth2 + SMTP-over-TLS + raw MIME attachments, `ReplyTracker` bounce/unsubscribe auto-suppression & thread linking, and `Scheduler` single follow-up draft task.
4. **Phase 4 — Agent Tools, Channel Cards, Server Routes & Web UI (`packages/agents`, `packages/channels`, `apps/server`, `apps/web`)**:
   - Typed `ChatAssistant` tools (without `send_email`), Inkbox/Telegram/Dashboard outreach approval cards with read-back confirmation, Job Detail "Write Email" composer with grounding panel, Outreach & Mail dashboard, Settings mail controls, and full build/typecheck/test verification.
