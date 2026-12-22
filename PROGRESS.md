# jobpilot Progress Checklist

Status legend: `[x]` done | `[~]` in progress | `[ ]` pending | `[!]` blocked

## Phase 1: Foundation

- [x] Monorepo setup, tooling (TypeScript project references, ESLint, Prettier, Vitest, Husky, lint-staged, gitleaks)
- [x] `packages/shared`: Zod schemas, TypeScript types, constants, AppError classes
- [x] `packages/core`: config loader, secrets vault (AES-256-GCM + keytar + env fallback), policy guard, audit logger, event bus, run lock, scheduler
- [x] `packages/db`: Drizzle schema (SQLite + Postgres adapter), migrations, repositories, nightly backup, dev seed
- [x] `packages/llm`: provider registry (Ollama, Groq, OpenRouter, NVIDIA NIM, Gemini, OpenAI, Anthropic), OpenAI-compatible client, failover, rate limiter, usage tracking, structured output with repair-retry
- [x] `apps/server`: Express 5 app, auth/session middleware, CSRF/Helmet/rate-limit, SSE hub, health/metrics, core routes
- [x] `apps/cli`: Commander CLI (`init`, `start`, `doctor`, `backup`, `reset-passcode`, `run-once`, `export-data`, `eval`)
- [x] `apps/web`: React 18 + Vite + Tailwind + Radix design system shell, Login page, Overview skeleton
- [x] Phase 1 tests, lint, typecheck, build verification

## Phase 2: Profile and RAG

- [x] Resume upload (PDF via `unpdf`/`pdf-parse`, DOCX via `mammoth`), validation (size, magic bytes, filename sanitization)
- [x] LLM structured resume extraction & profile facts extraction
- [x] `packages/rag`: embedding service (Ollama / cloud), vector store (`sqlite-vec` with cosine fallback + pgvector), fact retrieval, citation checker
- [x] Profile & Facts editor API + UI, Resume Vault UI
- [x] Setup Wizard UI (7-step guided onboarding)
- [x] Phase 2 tests, lint, typecheck

## Phase 3: Discovery and Scoring

- [x] `packages/sources`: `JobSource` interface, normalizer, `dedupe_hash`, SSRF/allowlist guard
- [x] Source adapters: Greenhouse, Lever, Ashby, Adzuna, Remotive
- [x] `packages/matching`: keyword + embedding prefilter, LLM scorer (0-100, reasons, hard mismatches), resume selector
- [x] `packages/agents`: `AgentRuntime` interface, Pi (`@earendil-works/pi-agent-core`) adapter, orchestrator, Scout/Matcher/Tailor/Applier/Tracker agents, `skills/*.md` playbooks
- [x] Scheduler (`croner`) + `runs` tracking + SSE live log stream
- [x] Jobs & Job Detail pages
- [x] Phase 3 tests, lint, typecheck

## Phase 4: Tailoring

- [x] `packages/tailor`: RAG-grounded resume rewriter & cover-letter writer
- [x] Strict fact-grounding validator (citation check + entity/employer/title/date/number/skill/credential verification) + retry loop
- [x] HTML templates + Playwright `page.pdf()` renderer + stale document marking on fact edits
- [x] DiffViewer & PdfPreview components integrated into Job Detail
- [x] Eval suite (`fixtures/` + CLI/CI eval runner)
- [x] Phase 4 tests, lint, typecheck

## Phase 12: Single MyPiAgent Architecture Consolidation

- [x] `packages/mypi-gateway`: Hardened standalone MyPiAgent gateway (`--no-tools` / `--no-builtin-tools --tools <allowlist>`, startup self-check refusing `bash`/`fs`/`inkbox_*`, dedicated empty workspace, fail-closed sender allowlist)
- [x] `apps/server/src/routes/agent.ts`: Scoped Bearer service API (`/api/agent/*`), idempotency table, async `agent_tasks`, durable `agent_notifications` outbox, single unified `approvals` queue with `actionHash`-bound single-use `JP-...` codes, fact provenance/versioning
- [x] `packages/mypi-gateway/src/jobpilot-tools.ts`: 30 typed JobPilot backend API tools, turn budgets (`maxToolCalls`, `maxTokensPerTurn`, `maxTurnDurationMs`), `skills/jobpilot/SKILL.md`, `jobpilot doctor --agent` check
- [x] Proactive notification outbox poller with batching, rate limits, offline persistence & reconnect drain, plus loopback-only `/api/chat` bridge and outbound-only Inkbox / non-agent Telegram channels
- [x] Removed obsolete `ChatAssistant`, `PiAgentRuntime`, and unused `skills/{scout,tailor,applier,outreach,tracker}.md`; verified 20-prompt NL parity suite and full workspace test suite

## Phase 5: Channels and Approvals

- [x] `packages/channels`: `Channel` interface, notification templates, approval flow with expiry
- [x] Telegram bot (`grammy` long polling, inline Apply/Skip buttons, OTP & missing-data replies)
- [x] Approvals queue page & SSE real-time updates
- [x] Phase 5 tests, lint, typecheck

## Phase 6: Applying

- [x] `packages/apply`: Playwright persistent browser profile manager, URL allowlist guard, dry-run engine, screenshot capture
- [x] Form-field mapper, Answer Bank resolver (facts -> answer bank -> Telegram prompt -> save)
- [x] ATS appliers: Greenhouse, Lever, Workday-assisted
- [x] Applications page (timeline, screenshots), Answer Bank page, Live-mode confirmation & caps in Settings
- [x] Local mock ATS HTML fixtures + e2e dry-run tests + UI e2e tests
- [x] Phase 6 tests, lint, typecheck

## Phase 7: Gmail and Tracking

- [x] `packages/mail`: Gmail IMAP (`imapflow` + `mailparser`) & OAuth (`googleapis`) client
- [x] Gmail job-alert parser source (`gmail-alerts`)
- [x] Reply classifier (`interview`, `assessment`, `rejection`, `other`) & application linking
- [x] Daily summary notifications
- [x] Recruiter outreach templates, JD-adapted drafting (fact-grounded), Gmail draft creation, daily cap
- [x] Email Templates & Outreach UI
- [x] Phase 7 tests, lint, typecheck

## Phase 8: Optional Plugins

- [x] Browser-profile sources: Naukri, Cuttshort (with caps & human delays)
- [x] LinkedIn jobs-only optional module (OFF by default, `/jobs/*` only, strict limits, UI disclaimer)
- [x] `packages/channels`: Inkbox SDK plugin (`@inkbox/sdk`, off by default)
- [x] `packages/plugins`: Composio plugin (`@composio/core`, off by default, registry)
- [x] Phase 8 tests, lint, typecheck

## Phase 9: Hardening & Documentation

- [x] `Dockerfile`, `docker-compose.yml`, `.dockerignore`
- [x] `.github/workflows/ci.yml`, `release.yml`, issue/PR templates, Dependabot, `CHANGELOG.md`
- [x] Full docs (`ARCHITECTURE.md`, `DECISIONS.md`, `API.md`, `SECURITY.md`, `ADDING-A-SOURCE.md`, `ADDING-AN-APPLIER.md`, `PROVIDERS.md`, `TROUBLESHOOTING.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `README.md`)
- [x] Security audit, gitleaks check, `pnpm audit`, full end-to-end verification

## Phase 10: Browser Source Hardening & Polite Pacing

- [x] Live headed browser diagnosis for LinkedIn, Naukri, Cutshort, and generic boards (`docs/SOURCES-DEBUG.md` + `fixtures/debug/`)
- [x] Reusable `ListCollector` (`packages/sources/src/browser/list-collector.ts`) supporting URL pagination, inner-container scroll auto-detection, window scroll, Load-more clicking, wheel gestures, IntersectionObserver nudging, hydration checks, and `SelectorDriftError`
- [x] Deterministic seeded `Pacer` (`packages/sources/src/browser/pacing.ts`) with log-normal delays, eased wheel ticks, reverse scrolls, read pauses, read-time scaling, session cooldowns, daily caps, active hours, 1x/2x slow mode, and backoff
- [x] Per-site `config.ts` and `selectors.ts` (`linkedin`, `naukri`, `cuttshort`, `generic`), refactored adapters, and opt-in Naukri & LinkedIn modules with disclaimers
- [x] PolicyGuard safeguards (`assertAllowedJobUrl`, pacing floors, daily hard caps), visible-only CAPTCHA detection, `jobpilot doctor --sources`, SSE telemetry logs, and UI controls
- [x] Playwright mock job-site E2E suite (all 9 variants), recorded fixture parser tests, seeded Pacer & PolicyGuard unit tests, and Step 1 regressions

## Phase 11: Discovery Precision, Hard Gates & Calibrated Scoring

- [x] Exported and audited last 100 scored jobs in `~/.jobpilot/jobpilot.db` (`docs/MATCHING-DEBUG.md`)
- [x] Structured JD extraction (`packages/matching/src/extract.ts`) cached by `dedupe_hash` with evidence snippets
- [x] Candidate experience breakdown (`candidate.ts`) & hard gates before LLM (`gates.ts` -> `rejected_gate` status)
- [x] Discovery role-synonym queries, negative terms, live LinkedIn/Naukri experience params, and query precision stats (`query-planner.ts`)
- [x] Code-computed rubric scorer (`scorer.ts`: 30/30/25/15, caps, chunked JDs, retrieved facts, `temperature: 0`, borderline 2-pass average) & `skills/matcher.md` anchored examples
- [x] 44-case scoring eval dataset (`fixtures/eval/scoring-cases.json`), `jobpilot eval scoring`, UI feedback labels, JobDetail/Jobs/Overview dashboards, `docs/MATCHING.md`

## Phase 12: Structured iMessage Digest, Clean Job Data & Hybrid Web Search

- [x] **Phase 1 — Clean Job Data, Normalizer, Date Validation & Migration (`v7_clean_job_fields`)**:
  - Fixed LinkedIn/browser extraction paired accessibility span duplication (`"Applied Scientist IIApplied Scientist II"`) and badge text pollution (`"(Verified job)AWS Cloud Engineer"`, `"Easy Apply"`, `"Promoted"`, `"Actively recruiting"`, `"Be an early applicant"`) in `ListCollector`, `SourceRegistry`, adapters, and `packages/apply/src/scraper.ts`.
  - Added browser-safe `@jobpilot/shared` normalizer (`cleanJobFieldText`, `collapseDuplicatedHalf`, `stripBadgePhrases`, `canonicalizeJobUrl`, `computeCleanDedupeHash`), strict `parsePostedDateWithText`, friendly timezone formatter `formatFriendlyPostedDate`, and `validateJobForMessage` (`incomplete` status for missing/implausible fields).
  - Added `jobs.source_posted_text` column and SQLite migration `v7_clean_job_fields` reconciling existing rows, demoting invalid rows to `incomplete`, and merging polluted duplicate hashes without unique-index failures.
  - Verified with `pnpm -r build`, `pnpm run lint`, `packages/sources/src/phase1-normalization.test.ts`, `packages/db/src/db.test.ts`, and Playwright DOM fixture tests in `apps/server/src/collector.e2e.test.ts`.
- [x] **Phase 2 — Outbound Policy, Thresholds & Proactive Caps**:
  - Removed per-job `approval_needed` push notifications to iMessage (`apps/server/src/context.ts`, `InkboxChannel.sendApprovalRequest` suppressed on `recipientPhone`, `notifyChannel: false` in `onJobScored`).
  - Guarded `onJobScored` strictly via `resolveMatchingThresholds` (`scoreThreshold=75` apply bar, `reviewThreshold=55`, `borderlineBand=8`) so review-band jobs (e.g. score `68`) stay out of approvals and in digests/review counts.
  - Enforced per-run outbound cap (`<= 1` optional 90s progress note + `<= 1` completion/session summary without raw UUIDs) and configurable `dailyProactiveCap` (default `6`, clamped `1..24`) in `AgentRepository`, `GET /api/agent/notifications`, and `NotificationPoller` (`maxPerDay` + `MYPI_DAILY_PROACTIVE_CAP`).
  - Exposed Apply Threshold, Review Threshold, Borderline Band, and Daily Proactive Cap in both `ProfilePage` (Search Profile) and `SettingsPage` ("Matching Thresholds & Outbound Policy").
  - Verified with `pnpm -r build`, `pnpm run lint`, `apps/server/src/phase2-outbound-policy.test.ts`, and `packages/mypi-gateway/src/stage4-notifications.test.ts`.
- [x] **Phase 3 — Backend Digest Builder & Expiring Per-Digest Reference Map**:
  - Added SQLite tables `agent_digests` and `agent_digest_items` (`v8_agent_digests` migration) and `DigestRepository` (`saveDigest`, `getByRunId`, `getLatest`, `resolveItemNumber`) mapping per-digest item numbers `1..N` cleanly with 48h expiry.
  - Built `@jobpilot/shared/digest` (`renderDigestMessages`, `sanitizePlainPhoneText`, `containsRawUuid`) and `buildAndPersistRunDigest` (`apps/server/src/digest-service.ts`) generating <=2 plain-text messages (<=700 chars each, zero raw UUIDs) from real DB counts, local-timezone today vs earlier freshness, fit/review breakdown, top 2 rejection reasons, source warnings, normalized top 5 picks, and excluding `incomplete` rows.
  - Updated `NotificationPoller` to send ordered `metadata.digestParts` sequentially as distinct <=700-char messages while still counting as 1 digest against daily caps, and wired `run.finished` / `/reports/daily`.
  - Verified with `pnpm -r build`, `pnpm run lint`, `apps/server/src/phase3-digest.test.ts` (including 1,020-job run & expiry checks), and `packages/mypi-gateway/src/stage4-notifications.test.ts`.
- [x] **Phase 4 — Natural-Language Replies, Detail Cards, `YES <code>` Confirmation & Verifier**:
  - Added `/api/agent/digest/items` (`get_digest_items`) serving plain-text Details cards (capped at 3 per reply unless `allowMore=true`, friendly date, work type, score, reasons, 1-line match/missing, resume name, link, next-step hints), `"show more"` offset pagination, `"only remote"` / role filters, `"why"` explanations, and short clarifying prompts on expired/missing items.
  - Added low-risk undoable writes (`POST /api/agent/jobs/:ref/skip` / `skip_job`, `POST /api/agent/preferences/filter` / `update_search_filter`) with read-back and `undo` snapshots, plus `POST /api/agent/tailor/prepare` (`tailor_documents`).
  - Replaced long UUID approvals with short 4-digit single-use codes (`codeFormat: 'short_numeric'`, 15m TTL) on `"apply to 1"`, `"tailor 1 and 2"`, and `"send email"`, confirmed via `/api/agent/human-confirm` gated by separate `human_decision` credential (`JOBPILOT_HUMAN_APPROVAL_TOKEN` — agent tokens rejected 403!) and deterministic `YES <code>` interception in `HardenedGatewayRuntime`.
  - Added post-generation `verifyOutgoingReply` + `collectGroundingFromBackendPayloads` rejecting raw UUIDs, hallucinated URLs, and unverified numbers/titles in outgoing messages; updated `jobpilot link-agent` and `skills/jobpilot-agent.md`.
  - Verified with `pnpm -r build`, `pnpm run lint`, `apps/server/src/phase4-replies-and-confirm.test.ts`, and `packages/mypi-gateway/src/stage5-phase4-replies.test.ts`.
- [x] **Phase 5 — Hybrid Web Search Tool (`hybrid_search`)**:
  - Built `HybridSearchService` (`apps/server/src/hybrid-search.ts`) querying stored jobs, saved company profiles, and Search Profile first, then querying pluggable web providers (free DuckDuckGo default first; user-supplied Tavily or Brave Search API key) with `sanitizeWebSearchQuery` PII/CV scrubbing, PolicyGuard SSRF check, 5-min TTL cache, 60s rate limit, 8s timeout, prompt-injection stripping, and `"I couldn't check the web right now"` fallback.
  - Persists retrieved web company facts with `sourceUrl` + `fetchedAt` in `ContactsRepository` (`companies`) for tailoring reuse, and separates `"From your jobs data:"` vs `"From the web:"` with source URLs & grounded citations.
  - Exposed `GET /api/agent/hybrid-search` + `hybrid_search` gateway tool and verified with `apps/server/src/phase5-hybrid-search.test.ts`.
- [x] **Phase 6 — Full E2E Suite, Documentation & Verification**:
  - Updated `.env.example`, `docs/ARCHITECTURE.md`, and `PROGRESS.md` with structured digest/outbound cap settings, `JOBPILOT_HUMAN_APPROVAL_TOKEN`, and pluggable Hybrid Web Search env vars.
  - Verified full workspace build (`pnpm -r build` across all 18 packages), ESLint (`pnpm run lint`), and complete workspace test suite cleanly.

## Phase 13: Universal Login Broker

- [x] **Phase 1 — Inspection & Architecture Plan (`docs/LOGIN-BROKER-PLAN.md`)**:
  - Inspected `BrowserManager`, `AccountConnectionManager`, `TakeoverManager`, `WebsiteLoginBroker`, `SecretsVault`, `PolicyGuard`, `GuardedBrowserToolbox`, `GmailClient`, `jobpilot-tools.ts`, and Web UI navigation.
  - Studied real live login pages for Naukri, LinkedIn, Instahyre, Cutshort (discovered `/login` is 404; candidate login modal lives on `https://cutshort.io/`), Wellfound, MyGreenhouse, and Workday (`nvidia.wd5.myworkdayjobs.com`); documented real selectors, SSO variants, and anti-bot behavior in `docs/LOGIN-BROKER-PLAN.md`.
- [ ] **Phase 2 — Site Profiles (`naukri`, `linkedin`, `instahyre`, `cuttshort`, `wellfound`, `generic-ats`), `S1` Session Reuse & Health Checks**
- [ ] **Phase 3 — `S4` Human Takeover, Profile Lock Lifecycle & Auto Success Detection**
- [ ] **Phase 4 — `S2` Google SSO (Popup/Redirect/GIS), `accounts.google.com` Isolation & `google_session_policy`**
- [ ] **Phase 5 — Vault Entry Types/Rotation, Strict Anti-Phishing Origin Checks (`S3`) & Deterministic OTP Chat Flow**
- [ ] **Phase 6 — ATS Account Creation & Narrow Gmail Verification Tools (`get_verification_code`, `get_verification_link`)**
- [ ] **Phase 7 — Task Resumption, Dedicated Connections Dashboard UI, iMessage Tools & E2E / PC Verification**

## Phase 14: Assistant Mode Permissions, Relevance Fixes, Simple Vault & 2FA Relay

- [x] **Phase 1 — Investigation, DB Reproduction & Planning (`docs/RELEVANCE-DEBUG.md`, `docs/ASSISTANT-MODE-PLAN.md`)**:
  - Inspected `~/.jobpilot/jobpilot.db` (3,024 jobs; audited latest 50 approval/scored rows and 25 rejected/skipped samples) alongside `gates.ts`, `scorer.ts`, `extract.ts`, `retrieval.ts`, `orchestrator.ts`, `policy-guard.ts`, `approvals.repo.ts`, `gateway.ts`, `SettingsPage.tsx`, `credential-broker.ts`, `captcha-detector.ts`, `takeover-manager.ts`, and `composio.ts`.
  - Documented root causes `(a)`–`(g)` in `docs/RELEVANCE-DEBUG.md` (notably `canHighRecallAdmit` bypassing hard gates & short-circuiting `location_mismatch`, `scoreThreshold=50` admitting capped `50–58` jobs, unknown/card-stub LinkedIn JDs passing silently, ascending `minYears` extraction, and `roleFamily` intro boilerplate false positives).
  - Documented phased implementation blueprint in `docs/ASSISTANT-MODE-PLAN.md`.
- [x] **Phase 2 — Conversational Permission Scopes, UI & Rule Learning**:
  - Added scoped permission grants (`guarded`, `balanced`, `full_auto_test`, `allowedCapabilities`, `allowedSites`, `dailyApplicationCap`, `expiresAt`, `paused`) enforced in `PolicyGuard` (`resolveEffectivePermissionMode`), `PermissionLearningRepository` (`v15_assistant_permissions_and_learning`), single-use 4-digit confirmation for escalations, immediate downgrade/pause, `/permissions` UI page, automation rule proposals after >=25 recorded decisions, and gateway tools (`get_permission_status`, `downgrade_permission_mode`, `stage_permission_change`, `decide_automation_rule`).
- [x] **Phase 3 — Simple Website Login Vault Redesign**:
  - Simplified `SettingsPage.tsx` Website Login Vault into a 2-step form (preset dropdown hiding Advanced fields + `Other` auto-deriving `domain`/`siteKey` from Login URL; `Sign in with Google` email-only vs `Email & password` with visibility toggle and inline validation reasons), added `POST /api/credentials/:siteKey/reveal` (passcode-verified + audited) and `POST /api/credentials/:siteKey/test` (`credential-vault.test.ts`).
- [x] **Phase 4 — Job Relevance Root Fixes & CI Eval Suite**:
  - Enforced single Search Profile source of truth in `PipelineOrchestrator`, non-short-circuiting `evaluateHardGates` (`failedGates` + `nonBypassableFailed`), zero high-recall bypass for senior/manager/non-tech/wrong-location jobs, `unverified` job status for missing seniority/years excluded from approvals & top picks, fixed `extractYearsDeterministic` / `extractSeniorityDeterministic` / `extractRoleFamily`, added digest `unverifiedCount` + skill/seniority lines, `"Too Senior"` / `"Wrong Field"` feedback buttons (`JobDetailPage.tsx`), and `fixtures/relevance/bad-jobs.json` CI regression test.
- [x] **Phase 5 — 2FA / OTP Verification Relay Over iMessage**:
  - Added Google prompt digit extraction (`extractGooglePromptNumber`), narrow active-takeover-only Gmail verification code reader (`readVerificationCodeFromGmail` in `@jobpilot/mail`), Playwright one-time code injection (`WebsiteLoginBroker.submitVerificationCode`), max-2 verification reminder pause in `TakeoverManager`, `/api/agent/otp-pending` + human-decision-only `/api/agent/otp-submit`, and deterministic `CODE`/`RETRY LOGIN` routing in `HardenedGatewayRuntime` (`otp-relay.test.ts`, `stage5-otp-relay.test.ts`).
- [x] **Phase 6 — Full End-to-End Verification & Documentation**:
  - Updated `PROGRESS.md` and `docs/ARCHITECTURE.md` and verified workspace ESLint, TypeScript, Vite/TSC build, and full Vitest suite.

## Phase 15: Global Google Login Vault & Universal Portal Sign-In

- [x] **Phase 1 — Inspection & Planning (`docs/GOOGLE-LOGIN-PLAN.md`, updated `docs/LOGIN-BROKER-PLAN.md`)**:
  - Inspected `CredentialsVaultRepository`, `site_credentials` / `encrypted_browser_sessions`, `/api/credentials*`, `SettingsPage.tsx`, `WebsiteLoginBroker`, `BrowserManager`, `captcha-detector.ts`, `GuardedBrowserToolbox`, `PolicyGuard`, `ApplicationRunner`, `appliers/*`, `TakeoverManager`, `AccountConnectionManager`, and `gateway.ts`.
  - Updated `docs/LOGIN-BROKER-PLAN.md` to record the user-approved change storing the global Google email/password in the AES-256-GCM vault (superseding Decision #1) with strict origin/worker/consent/redaction safeguards.
  - Wrote `docs/GOOGLE-LOGIN-PLAN.md` documenting existing reuse, gap analysis, target `S1`–`S5` architecture, safeguards, and Phase 2–7 delivery plan.
- [x] **Phase 2 — Vault Redesign (Global Google Login, Advanced Site Logins, API & UI)**: Added global `google_account` encrypted storage (`GET/PUT/DELETE/POST /test /api/credentials/google`), Settings UI without URL field + collapsed `"Other site logins (advanced)"`, and `"forget Google password"` (`forget_google_password` tool).
- [x] **Phase 3 — Generic Login Detection & Strategy Ladder (`S1`–`S5`) for Unknown Portals**: Built `UniversalLoginBroker` (`S1` session reuse -> `S2` Google SSO redirect/popup/GIS iframe -> `S3` site vault -> `S4` capped account creation + Gmail verification -> `S5` human takeover) + `LinkedInApplier` login resolution.
- [x] **Phase 4 — Google Sign-In Worker (Origin Checks, Takeover Fallback & Consent Scope Guard)**: Built `GoogleSignInWorker` enforcing strict `https://accounts.google.com` origin check, chooser/email/password fill with zero screenshots/logs, `browser_blocked`/CAPTCHA/passkey immediate stop, risky OAuth consent scope block, and `google_session_policy` (`keep_session` vs Google-cookie-only removal).
- [x] **Phase 5 — Browser Isolation & `doctor --browser` (THE ONE BROWSER RULE)**: Added OS default profile & Chrome Sync guards, headed real Chrome default, and `jobpilot doctor --browser`.
- [x] **Phase 6 — iMessage UX, Search Profile Learning (`F9`), Inbound Resume Media (`F10`), Apply Mode Matrix (`F11`), Screening Classifier (`F12`) & Tailored Edit/Accept (`F13`)**:
  - Added read receipts, typing indicators, slow-turn humble ack, calm active-run status, internal error scrubbing, and instant zero-LLM `"stop everything"` / `"ask me before applying"` downgrade in `HardenedGatewayRuntime`.
  - Built Search Profile learning proposal queue (`search-profile-learning.ts`), risk-classed chat setters with 10-step undo, `"What I've Learned & Pending Suggestions"` UI card (`ProfilePage.tsx`), onboarding readiness endpoint, and Inkbox iMessage `media` PDF/DOCX ingestion with staged `YES <code>` confirmation.
  - Added screening question classifier (`factual`, `user_only`, `sensitive_legal`, `free_text_motivation`) enforcing ask-once and shared `@jobpilot/shared/grounding.ts` validation on free-text answers, unified persistent profile `ApplicationRunner` with mode matrix (`prepare`/`assisted`/`approved_submit`/`auto_submit`), sequential lock, duplicate `(company, title)` guard, tailored doc live edit/accept/reject routes (`PATCH /api/documents/:id`, `POST /api/documents/:id/decide`), expanded Playwright UI E2E (`ui.e2e.test.ts`), and [IPHONE-MANUAL-TEST-SCRIPT.md](file:///e:/jobpilot/docs/IPHONE-MANUAL-TEST-SCRIPT.md).

## Phase 16: Natural Conversational Apply & Approval Flow (No Confirmation Codes)

- [x] **Phase 1 — Inspection, `docs/CONVERSATION-FLOW-PLAN.md` & Safe Removal of Confirmation-Code Flow**:
  - Inspected `approvals.repo.ts`, `agent.ts`, `gateway.ts`, `jobpilot-tools.ts`, `channels/templates.ts`, `channels/inkbox.ts`, `channels/telegram.ts`, and `skills/*`; documented reused modules, removed paths, and Phases 2–8 target architecture in `docs/CONVERSATION-FLOW-PLAN.md`.
  - Removed `issueSingleUseCode`, `hasPendingConfirmationCode`, `confirmLatestPendingWithHumanAuth`, `verifyAndConsumeCode`, `VerifyApprovalCodeResult`, `GET/POST /api/agent/human-confirm*`, `tryDeterministicHumanConfirm`, `formatApprovalText`, `recordShortCode`, `[Approval Needed: ...]` templates, `Reply YES <code>` prompts, and `confirmationCode` tool parameters.
  - Replaced single canned `scheduleAck(...)` strings with varied phrasings in `gateway.ts`, preserved the backend `approvals` queue and Dashboard Approvals page, and failed closed (`403`) on `/api/agent/gated/*` until Phase 3 wires verified inbound message evidence.
- [x] **Phase 2 — Proposal Objects, Conversation State, Intent Classification & Reference Resolution**:
  - Added shared Zod schemas & types (`proposalSchema`, `conversationMessageSchema`, `conversationStateSchema`, `classifiedIntentItemSchema`, `intentClassificationSchema`, `referenceResolutionSchema`) in `packages/shared/src/schemas.ts`.
  - Added SQLite migration `v16_conversation_proposals_and_state` (`agent_proposals`, `conversation_messages`, `conversation_state`) and `ConversationRepository` (`packages/db/src/repositories/conversation.repo.ts`) with 24h default proposal expiry, open proposal tracking, last-10 conversation history, and last-30 assistant message history.
  - Built `apps/server/src/conversation-flow.ts` (`classifyUserMessageIntents` multi-intent LLM classifier with deterministic fallback + hard praise/small-talk safety guard, and `resolveProposalReferences` handling ordinals/company/pronouns + strict bare `"yes"` ambiguity checks).
  - Exposed `/api/agent/conversation/{state,proposals,messages,classify}`, wired `repos.conversation` in `context.ts`, removed the last legacy `/human-confirm` call in `apps/server/src/autonomy-eval.ts`, and verified with `apps/server/src/phase2-conversation-flow.test.ts`, `packages/db/src/db.test.ts`, and `apps/server/src/agent-api.test.ts`.
- [x] **Phase 3 — Backend Evidence-Message Verification & Gated-Action Tools**:
  - Added `inboundEvidenceMessageSchema` (`packages/shared/src/schemas.ts`), SQLite migration `v17_inbound_evidence_messages` (`inbound_evidence_messages`), and `ConversationRepository.{recordInboundEvidence,getInboundEvidence,verifyAndConsumeEvidence}` with atomic single-use transaction checks (webhook signature verified, allow-listed sender, `sourceKind === 'webhook'`, arrived after proposal creation, before expiry, unconsumed, matching action kind).
  - Mounted `POST /api/agent/evidence/record` behind `createRequireHumanDecisionAuth` (rejects agent tokens `403`, enforces `webhookVerified && allowlistedSender`).
  - Wired `verifyGatedProposalEvidence` on all 5 `/api/agent/gated/*` routes (`submit-application`, `send-email`, `confirm-fact`, `apply-settings`, `delete`), verifying `!untrustedTrigger`, intent coverage via `classifyUserMessageIntents` + `resolveProposalReferences`, atomic consumption, proposal `executed` status, and audit logging with `evidenceMessageId`.
  - Wired gateway webhook evidence recording in `packages/mypi-gateway/src/gateway.ts` (`handleVerifiedEvent`), and verified with `apps/server/src/phase3-evidence-verification.test.ts`, `phase2-conversation-flow.test.ts`, `agent-api.test.ts`, `stage5-phase4-replies.test.ts`, and `db.test.ts`.
- [x] **Phase 4 — Apply Flow With Hold Window, Narration & Result Messages**:
  - Added `applyHoldSeconds` preference (`0..60`, default `15`) in `packages/shared/src/schemas.ts`.
  - Added `listEvidenceSince` and atomic `consumeCancelEvidence` in `ConversationRepository` (`packages/db/src/repositories/conversation.repo.ts`).
  - Built `apps/server/src/apply-hold.ts` (`clampHoldSeconds`, `isCancelHoldText`, `buildReadBackLine`, `buildScreenshotUrl`, `buildApplicationResultMessage`, `executeApplyWithHoldWindow`, `getActiveHolds`) emitting varied read-back narration, polling only signature-verified allow-listed webhook cancel messages (`wait`/`stop`/`hold on`/`cancel`), cancelling atomically with audit trail, and returning specific outcome messages (job, company, resume label, confirmation/screenshot URL).
  - Wired `executeApplyWithHoldWindow` into `POST /api/agent/gated/submit-application`, exposed `GET /api/agent/holds`, and verified with `apps/server/src/phase4-apply-hold.test.ts`, `phase3-evidence-verification.test.ts`, and `phase2-conversation-flow.test.ts`.
- [x] **Phase 5 — Edit Loop & Question Answering**:
  - Built `apps/server/src/edit-and-qa.ts` (`parseModifyDirectives`, `findResumeByHint`, `trimSummaryLines`, `promoteBulletsBySkills`, `applyProposalEdit`, `answerJobOrCompanyQuestion`).
  - Edit loop switches resumes, regenerates via `TailorService.tailorForJob` using confirmed facts only, trims summaries to <=2 lines, promotes skill-matching bullets while preserving `factIds`, drafts grounded cover letters via `TailorService.generateCoverLetter` with cached company context, merges screening answer overrides (optionally persisting to `answer_bank`), keeps proposals `open`, returns dashboard preview URL (`#tailored-preview`), and sets `topic: 'modify_confirm'` (unless `alreadyAuthorized: true`) so a follow-up bare `"yes"` resolves cleanly.
  - Question answering reuses `HybridSearchService.search` and cached company notes, separates internal data from web facts with source URLs, and records `topic: 'question'` with empty `proposalIds` so a bare `"yes"` afterward asks for clarification instead of auto-approving.
  - Mounted `POST /api/agent/conversation/proposals/:id/edit` (`write` scope) and `POST /api/agent/conversation/ask` (`read` scope) in `apps/server/src/routes/agent.ts`; added `modify_proposal` and `ask_job_question` to `JOBPILOT_TOOL_SPECS` (`packages/mypi-gateway/src/jobpilot-tools.ts`) and updated tool counts in `stage3-tools.test.ts`.
  - Fixed UUID redaction stripping the job UUID inside the clickable dashboard preview URL in `edit-and-qa.ts` (prose stays sanitized via `sanitizePlainPhoneText`).
  - Verified: `pnpm build`, `pnpm run lint`, `pnpm -r typecheck` (18/18), `stage3-tools.test.ts` (6/6), `phase2-conversation-flow.test.ts` (3/3), `phase3-evidence-verification.test.ts` (2/2), `phase4-apply-hold.test.ts` (3/3), and after the URL fix `pnpm exec tsc -b`, `pnpm run lint`, and `apps/server/src/phase5-edit-and-qa.test.ts` (5/5).
- [x] **Phase 6 — Assistant Voice (`skills/assistant-voice.md`), Anti-Repetition, Fallback Pool & Post-Checks**:
  - Added `skills/assistant-voice.md` defining natural, warm, concise, plain-text tone rules and hard output constraints.
  - Built `packages/shared/src/voice.ts` (exported from `@jobpilot/shared`): `VOICE_FALLBACK_POOL` (84 slotted phrasings across 14 slots), `VoiceFallbackPool` (no repeat across last 20 uses), `checkRepetition` (repeated 4-word opener + 3-gram overlap ≥ 0.45 across last 30 assistant messages), `checkVoiceBlocklist`, `scrubAndCheckPlainText` (strips markdown, raw UUIDs, stack traces, local paths, and secret tokens while preserving valid clickable URLs), `splitPlainTextMessages` (≤700 chars, ≤2 msgs/turn), and `composeAssistantMessage` (~2s timeout, up to 2 regenerations, post-generation fact verifier via `verifyOutgoingReply`).
  - Wired `loadAssistantVoiceSkillText()`, `VoiceFallbackPool` quick acks, per-thread last-30 assistant tracking, and `scrubAndCheckPlainText` + `splitPlainTextMessages` into `packages/mypi-gateway/src/gateway.ts`.
  - Exposed `POST /api/agent/conversation/voice-compose` (`write` scope) in `apps/server/src/routes/agent.ts`.
  - Fixed URL sentinel collision in `scrubAndCheckPlainText` (`__JPURL__` → `\u0000JPURL\u0000`) so `sanitizePlainPhoneText` never strips the URL placeholder.
  - Verified: `pnpm build`, `pnpm run lint`, `pnpm -r typecheck` (18/18), `phase6-voice-gateway.test.ts` (1/1), `stage3-tools.test.ts` (6/6), and after the sentinel fix `pnpm exec tsc -b`, `pnpm run lint`, `packages/shared/src/voice.test.ts` (4/4), `packages/mypi-gateway/src/stage5-imessage-ux.test.ts` (5/5), and `apps/server/src/phase6-voice.test.ts` (1/1).
- [x] **Phase 7 — Standing Instructions (Two-Message Rule) & Permissions Page**:
  - Added `STANDING_ACTION_SCOPES`, `STANDING_STATUSES`, `STANDING_HARD_CAPS` (`maxDailyCap: 20`, `minAutoApplyScore: 70`, `maxDurationDays: 30`), and `standingInstructionSchema` in `packages/shared/src/schemas.ts`.
  - Added SQLite migration `v18_standing_instructions` (`standing_instructions`) in `packages/db/src/migrations.ts` and `packages/db/src/schema.ts`, plus `ConversationRepository.consumeEvidenceForAction(...)` for atomic single-use evidence consumption.
  - Extended `PermissionLearningRepository` (`packages/db/src/repositories/permissions.repo.ts`) with hard-cap clamping, read-back text rendering, two-message proposal/confirm lifecycle (storing both evidence message IDs), edit, expiry, and revocation.
  - Added agent routes (`GET /standing-instructions`, `POST /standing-instructions/{propose,confirm,revoke}`) in `apps/server/src/routes/agent.ts` enforcing `!untrustedTrigger`, verified webhook origin, mandatory two-message rule, atomic consumption, praise/question rejection, and hard caps; added natural clear confirmation phrasing (`"yes go ahead"`, `"yes, turn it on"`, `"looks good"`).
  - Added Dashboard endpoints (`GET /api/permissions` returning `standingInstructions` + `hardCaps`, `PATCH/DELETE /api/permissions/standing-instructions/:id`) in `apps/server/src/routes/approvals.ts`, updated `apps/web/src/api/client.ts` and `apps/web/src/pages/PermissionsPage.tsx` (also removed stale `"4-digit YES confirmation code"` copy).
  - Added `propose_standing_instruction`, `confirm_standing_instruction` (`gated`), and `revoke_standing_instruction` to `JOBPILOT_TOOL_SPECS` (`packages/mypi-gateway/src/jobpilot-tools.ts`) and updated counts in `stage3-tools.test.ts` (`25` read, `37` write, `7` gated).
  - Verified: `pnpm build`, `pnpm run lint`, `pnpm -r typecheck` (18/18), `db.test.ts` (4/4), `stage3-tools.test.ts` (6/6), `assistant-permissions.test.ts` (3/3), and after the confirmation-phrase fix `pnpm exec tsc -b`, `pnpm run lint`, and `apps/server/src/phase7-standing-instructions.test.ts` (1/1).
- [x] **Phase 8 — Security/Voice/Flow Tests, iPhone Script & Documentation**:
  - Cleaned remaining stale `YES <code>` / `4-digit` / `human-confirm` wording from `apps/server/src/search-profile-learning.ts`, `apps/server/src/agent-auth.ts`, `packages/mypi-gateway/src/jobpilot-tools.ts`, and `packages/mypi-gateway/src/notification-poller.ts`.
  - Updated `docs/IPHONE-MANUAL-TEST-SCRIPT.md` to cover natural discovery, Q&A, edit loop, 15s hold-window cancellation, two-message standing instructions, and `"stop doing that"` / `"stop everything"`.
  - Added `fixtures/voice/rubric.md` and `apps/server/src/phase8-conversation-e2e-and-security.test.ts` (production removal sweep, full approval security matrix, 100-message voice simulation across all 14 slots, and propose → edit → Q&A → hold-window apply E2E).
  - Real security bug caught by Phase 8 E2E and fixed: after a Q&A turn, stale `activeProposalIds` bypassed the topic guard and let a bare `"yes"` resolve to an open proposal. Fixed both `apps/server/src/conversation-flow.ts` (explicitly blocking non-proposal topics) and `packages/db/src/repositories/conversation.repo.ts` (clearing `activeProposalIds` when `topic === 'question'`).
  - Verified: full run before the Q&A bare-yes guard fix passed `pnpm build` (`tsc -b` + Vite web build), `pnpm run lint`, `pnpm -r typecheck` (18/18), and 12/13 test suites (41/42 tests); after fixing both files, `pnpm exec tsc -b`, `pnpm run lint`, `phase2-conversation-flow.test.ts` (3/3), `phase3-evidence-verification.test.ts` (2/2), `phase5-edit-and-qa.test.ts` (5/5), and `phase8-conversation-e2e-and-security.test.ts` (4/4) all passed (**14/14**).

## Phase 17 — Dashboard Redesign (`apps/web`)
- [x] **Phase 1 — Audit, Design Tokens, Design System & Component Library, License Notices**:
  - Audited `apps/web` (`15` pages, `16` existing UI components, workspace import guardrail confirmed `@jobpilot/shared` only) and wrote `docs/design/{UI-AUDIT,DESIGN-SYSTEM,COMPONENTS,LICENSES,QUALITY}.md` plus `THIRD_PARTY_NOTICES.md` flagging React Bits **MIT + Commons Clause**.
  - Verified real React Bits catalog (`CountUp`, `SpotlightCard`, `AnimatedList`, `BlurText`, `SplitText`, `Aurora`, `DarkVeil`) and CLI commands; no `docs/design/motionsites/*.md` prompts exist yet.
  - Upgraded `apps/web/src/index.css` and `apps/web/tailwind.config.js` with full light/dark RGB tokens (`surface-elevated`, `border-strong`, `neutral`, `score-high/good/mid/low`), radii, shadows, motion durations/easings, and `data-reduce-motion` CSS rules.
  - Upgraded `apps/web/src/store/ui.ts` and `apps/web/src/App.tsx` with `theme: 'system' | 'light' | 'dark'` (system default + live `prefers-color-scheme` listener + persisted) and persisted global `reduceAnimations`.
  - Added 15 accessible primitives/components in `apps/web/src/components/ui/` (`IconButton`, `Checkbox`, `Select`, `Tabs`, `Dialog`, `Drawer`, `Popover`, `Tooltip`, `StatusChip`, `StatCard` with reduced-motion/hidden-tab-safe count-up, `Banner`, `Timeline`, `FunnelChart` with `sr-only` table fallback, `CommandPalette`, `DataTable`) + barrel `index.ts`; updated `Badge` (`accent` variant) and `ScoreRing` (score tokens).
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
  - Deferred (needs networked/live environment outside offline sandbox): live before-screenshots in `docs/design/screenshots/`, `npx shadcn@latest add @react-bits/*` registry pulls, and git commit.
- [x] **Phase 2 — App Shell, Navigation, Mode Indicator, Command Palette & Theme**:
  - Built `apps/web/src/components/ModeControl.tsx` replacing the old red `"LIVE SUBMIT MODE"` badge with a trust-profile control (`Asking first`, `Balanced`, `Full auto`, or `Paused`), live usage vs daily cap, dry-run badge, prominent `Pause everything` kill switch, and a Radix confirmation `Dialog` when escalating autonomy (aligned with backend-enforced two-message rules; no legacy confirmation codes).
  - Upgraded `apps/web/src/components/AppShell.tsx` with a grouped collapsible sidebar (`Workspace`, `Candidate`, `Channels & Trust`), live `Approvals` pending badge, tablet icon-collapse, responsive mobile bottom nav, global `Ctrl/Cmd+K` `CommandPalette` (navigation, run/stop pipeline, pause everything, switch mode, AI Assistant, theme switching), `System`/`Light`/`Dark` theme popover, and `TooltipProvider`.
  - Preserved all existing API contracts, SSE updates, setup badge, Stop Pipeline button, logout, and AI Assistant drawer.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 3 — Overview & Live Run Log**:
  - Upgraded `apps/web/src/components/ui/LogStream.tsx` with level (`all`/`info`/`warn`/`error`), stage/source, and text filters, Pause/Resume buffering, Copy, Clear, readable local timestamps, and plain-English error/warning remediation hints (rate limits, 503 busy, CAPTCHA, expired login, timeout).
  - Redesigned `apps/web/src/pages/OverviewPage.tsx` with reduced-motion-safe count-up `StatCard`s (Discovered, Relevant, Pending approvals, Applied, LLM requests & tokens today), provider health `StatusChip` strip, accessible `FunnelChart` (with `sr-only` table fallback), `"Today's Top Picks"` cards with `ScoreRing`, grouped compact Sources panel (API boards, logged-in portals with connection status dots, careers/Gmail alerts, freshness, experience/seniority chips, Save as default, Show Chrome window toggle), split Run Pipeline button (selected / logged-in only / all sources + Stop button), and preserved Per-Query Discovery Precision table.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 4 — Jobs & Job Detail With Resume Preview & Diff**:
  - Upgraded `apps/web/src/components/ui/DiffViewer.tsx` with per-change inline Accept/Flag toggles and live review counters while keeping fact citations clear.
  - Upgraded `apps/web/src/pages/JobsPage.tsx` with Cards/Table view toggle, row selection checkboxes + bulk action bar (`Queue Approvals` / `Skip Selected` / `Clear`), inline `"why this job"` matched (`+skill`) and missing skill chips, `Unverified seniority` `StatusChip`, quick `Tailor`/`Approve`/`Skip` actions, and token-based card hover elevation — preserving all existing filters & source board settings.
  - Upgraded `apps/web/src/pages/JobDetailPage.tsx` with `#tailored-preview` anchor (matching Phase 5 edit-loop links), highlighted must-have skill chips above the JD (matched vs missing), and a sticky bottom quick-action bar (`Tailor Resume`, `Request Approval`, `Skip`).
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 5 — Approvals & Applications**:
  - Upgraded `apps/web/src/pages/ApprovalsPage.tsx` with active mode/cap `Banner`, numbered inbox-style queue items mirroring the iMessage digest, checkboxes + bulk `Approve all selected` / `Skip selected`, `Edit` link to `#tailored-preview`, and a slide-over `Drawer` showing score, reasons, and missing requirements.
  - Upgraded `apps/web/src/pages/ApplicationsPage.tsx` with **Kanban / Table** view toggle (`Prepared`, `Awaiting approval`, `Applied`, `Replied`, `Interview`, `Rejected / Blocked`), slide-over Details `Drawer` with `Timeline`, screenshot preview, and Answer Bank/Profile provenance note (using exact `Application` schema fields), plus preserved `Retry` action and Dry-Run banner.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 6 — Connections & Vault, Permissions & What I've Learned**:
  - Added 3 **Capability Cards** (`Job Applications`, `Recruiter & Follow-up Email`, `Screening Answers`) showing autonomy `StatusChip`, daily cap, and decision track-record progress bars plus a **Permission & Standing Rule Audit History** `Timeline` on `apps/web/src/pages/PermissionsPage.tsx`.
  - Added a `#connections` anchor and live 6-tile **Connections Status Strip** (`Gmail`, `LinkedIn`, `Naukri`, `Composio`, `Telegram`, `iMessage`) above the Google account Vault & collapsed Other site logins card in `apps/web/src/pages/SettingsPage.tsx`.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 7 — AI Assistant Chat**:
  - Built reusable iMessage-style `apps/web/src/components/AssistantChatPanel.tsx` (rounded user/assistant bubbles, timestamps, `Sent`/`Delivered`/`Read` indicators, animated 3-dot typing indicator obeying reduced motion, quick-reply chips, structured card formatting for numbered digest replies, auto-scroll, and clear history).
  - Added full-page `apps/web/src/pages/AssistantPage.tsx` at `/assistant` and wired the drawer maximize button in `AppShell.tsx`.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 8 — Login, Onboarding & Landing Page**:
  - Built `apps/web/src/components/AmbientBackdrop.tsx` (lightweight Aurora-inspired CSS backdrop used strictly on Login, Onboarding, and Landing; pauses automatically when `document.hidden` is true or `reduceAnimations` is on; documents drop-in slots for React Bits `Aurora`/`DarkVeil` and `docs/design/motionsites/*.md`).
  - Redesigned `apps/web/src/pages/LoginPage.tsx` with animated hero split, value highlights, and unlock card preserving `authLoginInputSchema` passcode login.
  - Added `apps/web/src/pages/LandingPage.tsx` at `/welcome` with hero CTAs and feature cards.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
- [x] **Phase 9 — Settings, Answer Bank, Audit Log, Polish, Performance & Accessibility Pass**:
  - Converted all 16 route pages in `apps/web/src/App.tsx` to `React.lazy` + `Suspense` route-level code splitting, dropping the entry JS chunk from `786.23 kB` (`222.29 kB` gzipped) to `368.78 kB` (`117.73 kB` gzipped) — under the `120 kB` budget in `docs/design/QUALITY.md` with zero Vite chunk warnings.
  - Added the **Appearance & Motion** card (`System`/`Light`/`Dark` theme selector + persisted `Reduce animations` `Switch`) to `apps/web/src/pages/SettingsPage.tsx`.
  - Upgraded `apps/web/src/pages/AnswersPage.tsx` and `apps/web/src/pages/AuditPage.tsx` with `DataTable` (search, sort, paginate, column toggle), actor filter chips on Audit Log, and JSON/CSV export.
  - Verified: `pnpm --filter @jobpilot/web build` (`tsc --noEmit && vite build`), `pnpm run lint`, and `pnpm --filter @jobpilot/web test` (**3/3 files, 6/6 tests passed**).
  - Note: live Playwright E2E, visual screenshots (`docs/design/screenshots/`), and `@axe-core/playwright` require running against a live server outside the offline sandbox.
- [x] **Phase 10 — Optional Unsloth Local Provider Entry & Documentation (+ Overview Top Picks Filters)**:
  - Verified from official Unsloth docs (`docs.unsloth.ai`) that Unsloth Studio exposes a local OpenAI-compatible inference API (`/v1/chat/completions`, `/v1/models`, default `http://127.0.0.1:8888/v1`, optional `sk-unsloth-...` key); added `unsloth` (`Unsloth Studio (local)`) to `PROVIDER_PRESETS` (`packages/shared/src/constants.ts`), added `ECONNREFUSED` setup hint in `packages/llm/src/errors.ts`, tested preset metadata in `packages/shared/src/shared.test.ts`, and documented inference-only setup in `docs/design/UNSLOTH-STUDIO.md` (zero training/fine-tuning features added).
  - Added **Country / Remote**, **Experience**, **Listed Date**, and **Came on JobPilot** filters (with `Clear` reset) directly inside the **Today's Top Picks** card on `apps/web/src/pages/OverviewPage.tsx`, wired to `apiClient.getJobs(...)`.
  - Verified: `pnpm build` (`tsc -b` + Vite web build, entry chunk `117.76 kB` gzipped), `pnpm run lint`, `pnpm -r typecheck` (18/18 workspace projects), and `vitest` (`shared.test.ts`, `llm.test.ts`, `design-system.test.ts`, `vault-form.test.ts`, `approval-filters.test.ts` — **5/5 files, 17/17 tests passed**).
