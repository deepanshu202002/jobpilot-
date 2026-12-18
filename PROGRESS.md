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
