# jobpilot Architecture

Every package and file in the monorepo has a single clear responsibility:

## User Data Directory (`~/.jobpilot/` or `JOBPILOT_HOME`)

- `jobpilot.db` — SQLite database (WAL mode, foreign keys enabled).
- `resumes/` — Uploaded original PDF/DOCX resumes.
- `outputs/pdfs/` — Tailored resumes and cover letters rendered by Playwright.
- `outputs/screenshots/` — Full-page dry-run and submitted ATS screenshots.
- `browser-profile/` — Dedicated Playwright persistent Chromium profile.
- `logs/` — Structured Pino JSON logs (`jobpilot.log`).
- `backups/` — Pre-migration and nightly/manual SQLite backups.

## Packages

### `packages/shared`

Browser-safe single source of truth for Zod schemas, TypeScript types, constants, and `AppError` classes (`constants.ts`, `errors.ts`, `schemas.ts`).

### `packages/core`

Runtime infrastructure:

- `config.ts`: Loads `.env` and resolves `JOBPILOT_HOME` paths.
- `secrets.ts`: AES-256-GCM encryption/decryption (`SecretsVault`), master key via `keytar` OS keychain with `JOBPILOT_MASTER_KEY` / `.master.key` fallback, and recursive `redactSecrets`.
- `policy-guard.ts`: `PolicyGuard` enforcing SSRF/URL allowlists, per-tool rate limits, daily application/outreach caps, dry-run default, approval checks, and `UNTRUSTED_DATA` wrapping.
- `audit.ts`, `logger.ts`, `event-bus.ts`, `run-lock.ts`, `scheduler.ts`: Audit persistence, Pino logging, SSE `EventBus`, single-run lock, and `croner` scheduler.

### `packages/db`

Persistence layer (`schema.ts`, `migrations.ts`, `client.ts`, `repositories/*`):

- All 18 SQLite/Drizzle tables, automatic pre-migration backup, online `.backup()`, and typed repositories (`settings`, `providers`, `profile`, `jobs`, `approvals`, `applications`, `answers`, `mail`, `runs`, `sessions`, `data-lifecycle`).

### `packages/llm`

- `registry.ts`: Provider presets, default Ollama seeding, encrypted API key storage/resolution.
- `rate-limiter.ts`: Sliding-window per-minute rate limiter.
- `client.ts`: `LlmService` using OpenAI SDK (`baseURL`, `apiKey`, `model`), priority failover on 429/5xx/timeouts, `localOnlyMode` filter, daily usage tracking, and `completeJson` repair-retry.

### `packages/rag`

- `embedding.ts`: Embedding generation via Ollama (`nomic-embed-text`) or cloud providers, with deterministic trigram hash fallback.
- `vector-store.ts`: Dynamic `sqlite-vec` extension loader + in-process normalized cosine similarity.
- `retrieval.ts`: `FactRetriever` and `checkCitations`.
- `resume-parser.ts`: PDF (`unpdf`) and DOCX (`mammoth`) extraction, scanned-PDF rejection, chunking, LLM structured parsing + heuristic fallback, and fact conversion.

### `packages/sources`

- `normalize.ts`, `types.ts`, `registry.ts`: `JobSource` interface, URL canonicalization, `dedupe_hash`, retry fetcher.
- `adapters/*`: Greenhouse, Lever, Ashby, Adzuna, Remotive, plus browser-profile adapters (`naukri.ts`, `cuttshort.ts`, optional off-by-default `linkedin.ts`).

### `packages/matching`

- `prefilter.ts`: Deterministic deal-breaker, remote-only, salary-floor, keyword & embedding prefilter.
- `resume-selector.ts`: Role-tag + semantic similarity base resume picker.
- `scorer.ts`: `JobScorer` producing 0–100 score, reasons, and hard mismatches.

### `packages/tailor`

- `rewriter.ts`: `TailorService` retrieving RAG facts, generating cited resume & cover letter JSON, and retrying on grounding violations.
- `validator.ts`: `validateTailoredContent` checking citations, employers, titles, metrics, and entity grounding.
- `templates.ts`, `pdf.ts`: Escaped HTML templates and Playwright `page.pdf()` renderer.
- `eval.ts`: Fixture evaluation suite runner (`fixtures/eval/eval-cases.json`).

### `packages/channels`

- `approval-manager.ts`, `templates.ts`, `types.ts`: Channel abstraction, approval creation/decision/expiry, missing-data & OTP interactive prompts.
- `telegram.ts`: Webhook-free `grammy` long-polling bot with inline Apply/Skip buttons.
- `inkbox.ts`: Optional `@inkbox/sdk` channel plugin (off by default).

### `packages/apply`

- `browser-manager.ts`: Dedicated Playwright persistent Chromium context manager.
- `captcha-detector.ts`: Detects CAPTCHAs, OTP inputs, and login walls without bypassing.
- `answer-resolver.ts`: Profile -> exact Answer Bank -> semantic Answer Bank -> interactive channel prompt + save.
- `appliers/*`, `dry-run-engine.ts`, `scraper.ts`: Greenhouse, Lever, Workday-assisted, generic appliers, dry-run screenshot engine, and polite browser-profile scraper.

### `packages/mail`

- `gmail-client.ts`: IMAP (`imapflow` + `mailparser`) and OAuth (`googleapis`) client.
- `alert-parser.ts`: `GmailAlertsSource` extracting postings from alert emails.
- `reply-classifier.ts`: `ReplyTracker` classifying replies and building daily summaries.
- `outreach.ts`: `OutreachService` adapting templates from verified facts and creating Gmail drafts.

### `packages/plugins`

- `registry.ts`, `composio.ts`: `PluginRegistry` and optional `@composio/core` application logger (off by default).

### `packages/agents`

- `orchestrator.ts`: Deterministic `PipelineOrchestrator` coordinating Scout -> Matcher -> Tailor -> Approval -> Tracker (fixed-step LLM calls in `matching`, `tailor`, and `mail`, with zero competing autonomous planner loops).

### `packages/mypi-gateway`

- Hardened single autonomous AI agent (`MyPiAgent` running Pi RPC in an isolated empty workspace with built-in shell/fs tools and `inkbox_*` outbound tools disabled at startup and verified by `runHardenedStartupSelfCheck`).
- `allowlist.ts`, `tool-policy.ts`, `hardened-extension.ts`: Fail-closed sender allowlist (`INKBOX_PI_ALLOWED_SENDERS`), allowlisted JobPilot API tools only (`jobpilot-tools.ts`), per-turn call/token/duration budgets.
- `notification-poller.ts`: Polls `/api/agent/notifications` with backoff, rate-limiting, batching, and offline queue drain, forwarding verbatim backend notifications and single-use `JP-...` confirmation codes.
- Optional loopback-only HTTP bridge (`createHardenedBridgeHandler` on `127.0.0.1`) so Dashboard `/api/chat` routes to the exact same hardened `MyPiAgent` session runtime.

## Apps

- `apps/server`: Express 5 REST + SSE API + `/api/agent/*` scoped Bearer service endpoints + unified `approvals` queue with `actionHash`-bound single-use codes, Helmet/CSP/CSRF/rate-limit, session auth, static UI serving.
- `apps/web`: React 18 + Vite + Tailwind + Radix UI dashboard.
- `apps/cli`: Commander CLI (`init`, `start`, `doctor [--sources|--llm|--agent]`, `link-agent`, `backup`, `reset-passcode`, `run-once`, `export-data`, `eval`).

## Structured Digest, Clean Normalization & Hybrid Web Search

- **Shared Field Normalizer (`@jobpilot/shared/job-normalization`)**: Strips paired accessibility text spans and job-board badges (`Verified job`, `Promoted`, `Easy Apply`, `Actively recruiting`, `Be an early applicant`), canonicalizes URLs, parses dates strictly without fabricating today's date (`incomplete` status when missing/invalid), and formats friendly dates in the user's timezone. Migration `v7_clean_job_fields` reconciles existing rows and deduplicates colliding hashes cleanly.
- **Outbound Digest & Daily Proactive Policy**: Per-job `approval_needed` iMessage floods are removed. Pipeline completion deterministically builds 1–2 plain-text messages (`<= 700` chars each, zero raw UUIDs) from real DB counts via `buildAndPersistRunDigest` (`v8_agent_digests` + `DigestRepository`), mapping expiring short item numbers (`1..N`) to jobs and gating approvals behind strict `applyThreshold` (`75` default) vs review band (`55–74`) and `dailyProactiveCap`.
- **Natural-Language Replies, Deterministic `YES <code>`, and Grounding Verifier**: `get_digest_items`, `skip_job`, `update_search_filter`, and `tailor_documents` resolve numbered digest references with 3-card caps, undoable low-risk writes, short 4-digit single-use codes (`15m` TTL) bound to action hashes, deterministic `YES <code>` gateway handling using a separate `JOBPILOT_HUMAN_APPROVAL_TOKEN` (agent tokens rejected `403`), and post-generation verification (`verifyOutgoingReply`) against backend tool payloads.
- **Hybrid Search (`hybrid_search`)**: `HybridSearchService` combines internal JobPilot retrieval (jobs, company notes, profile) with pluggable live web search (free DuckDuckGo default first; optional user-supplied Tavily or Brave keys), PII/CV query scrubbing, PolicyGuard SSRF validation, 5-min caching, rate limits, clean offline fallback, and `ContactsRepository` company fact persistence.
- **Assistant Mode Permissions & Rule Learning**: `PolicyGuard` and `PermissionLearningRepository` (`v15_assistant_permissions_and_learning`) enforce scoped autonomy (`mode`, `allowedCapabilities`, `allowedSites`, `dailyApplicationCap`, `expiresAt`, `paused`). Moving to more automatic permissions requires backend-rendered read-back and single-use human confirmation (`human_decision` credential), downgrades/pauses take effect immediately, and user decisions accumulate explicit rule proposals (`>= 25` decisions) surfaced in the `/permissions` UI.
- **Strict Relevance Gates & `unverified` Triage**: `evaluateHardGates` evaluates all seniority, years, role-family, deal-breaker, and location gates without short-circuiting so non-bypassable failures never enter auto-apply/approvals, while unknown seniority/years are routed to `unverified` separately from matched/review picks and regression-tested against real bad examples (`fixtures/relevance/bad-jobs.json`).
- **2FA / Verification Relay (`@jobpilot/apply`, `@jobpilot/mail`, `@jobpilot/mypi-gateway`)**: `detectSecurityWall` extracts Google prompt tap digits (`promptNumber`), `readVerificationCodeFromGmail` reads codes strictly within open takeover flows from the expected domain without exposing email bodies, `TakeoverManager` enforces max-2 reminders before pausing linked tasks, and `HardenedGatewayRuntime` deterministically forwards `CODE <otp>` / `RETRY LOGIN` replies to `POST /api/agent/otp-submit` (`human_decision` auth) without sending codes to the LLM or logs.
