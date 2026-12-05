# jobpilot Architecture

> Living document maintained alongside implementation. Every package and file's responsibility is documented here.

## High-Level Design

`jobpilot` is a local-first, single-user autonomous job-application system structured as a pnpm TypeScript monorepo. All user state lives outside the repository in `~/.jobpilot/` (`JOBPILOT_HOME`):

- `~/.jobpilot/jobpilot.db` — SQLite database (or optional PostgreSQL via `DATABASE_URL`)
- `~/.jobpilot/resumes/` — Uploaded original resumes (PDF/DOCX)
- `~/.jobpilot/outputs/` — Tailored PDFs, cover letters, and dry-run application screenshots
- `~/.jobpilot/browser-profile/` — Dedicated Playwright persistent Chromium profile (never the user's primary browser)
- `~/.jobpilot/logs/` — Structured Pino logs
- `~/.jobpilot/backups/` — Nightly SQLite backups

## Package Boundaries

- `packages/shared`: Single source of truth for Zod schemas, TypeScript types, constants, and `AppError` hierarchy. Browser-safe (zero Node builtins).
- `packages/core`: Environment/config loader, AES-256-GCM secrets vault (`keytar` OS keychain + env fallback), `PolicyGuard`, Pino audit logger, `EventBus`, `RunLock`, `croner` scheduler wrapper.
- `packages/db`: Drizzle ORM schema (SQLite & Postgres compatible), SQL migrations, repository layer, transaction helpers, nightly backup, dev fixtures seed.
- `packages/llm`: Provider registry (Ollama default, Groq, OpenRouter, NVIDIA NIM, Google Gemini, OpenAI, Anthropic), OpenAI-compatible client, ordered failover, token-bucket/RPM rate limiter, daily usage counters, structured-output JSON repair-retry helper.
- `packages/rag`: Embedding service, vector store (`sqlite-vec` with in-process cosine fallback; `pgvector` for Postgres), profile fact retrieval, citation checker.
- `packages/sources`: `JobSource` adapter interface, canonical job normalizer, `dedupe_hash`, SSRF/allowlist guard, and adapters (Greenhouse, Lever, Ashby, Adzuna, Remotive, Gmail alerts, Naukri, Cuttshort, optional LinkedIn).
- `packages/matching`: Cheap keyword + embedding prefilter, LLM scorer (0–100, reasons, hard mismatches), best-resume selector.
- `packages/tailor`: Fact-grounded resume rewriter, cover-letter writer, strict citation/entity grounding validator, HTML templates, Playwright `page.pdf()` renderer.
- `packages/apply`: Persistent browser manager, URL allowlist guard, ATS appliers (Greenhouse, Lever, Workday-assisted), form-field mapper, Answer Bank resolver, dry-run engine, screenshot capture.
- `packages/channels`: `Channel` interface, Telegram (`grammy` long polling), optional Inkbox SDK plugin, notification templates, approval flow, OTP/missing-data prompt manager.
- `packages/mail`: Gmail IMAP (`imapflow` + `mailparser`) & OAuth (`googleapis`) client, job-alert parser, reply classifier, Gmail draft creator.
- `packages/plugins`: Plugin registry & optional Composio (`@composio/core`) application logger.
- `packages/agents`: `AgentRuntime` abstraction, Pi (`@earendil-works/pi-agent-core`) adapter, pipeline orchestrator, and 5 narrow agents (Scout, Matcher, Tailor, Applier, Tracker) driven by `skills/*.md`.

## Apps

- `apps/server`: Express 5 server bound to `127.0.0.1`, session auth, Helmet/CSRF/rate-limiting, SSE event hub, thin REST routes under `/api`, static serving of `apps/web` build.
- `apps/web`: React 18 + Vite + Tailwind CSS + Radix UI dashboard with TanStack Query, Zustand UI store, react-hook-form + Zod.
- `apps/cli`: Commander CLI (`init`, `start`, `doctor`, `backup`, `reset-passcode`, `run-once`, `export-data`, `eval`).
