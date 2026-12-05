# CLAUDE.md — Engineering Guide for jobpilot

## Overview

**jobpilot** is an open-source (MIT), local-first autonomous job-application agent. All data, resumes, browser profiles, secrets, and SQLite/Postgres databases stay on the user's machine (`~/.jobpilot/` by default).

## Monorepo Layout

- `apps/server`: Express 5 HTTP API, auth/session middleware, SSE hub, static web UI serving, scheduler bootstrap.
- `apps/web`: React 18 + Vite + Tailwind + Radix UI dashboard.
- `apps/cli`: Commander CLI (`jobpilot init|start|doctor|backup|reset-passcode|run-once|export-data|eval`).
- `packages/shared`: Single source of truth for Zod schemas, TypeScript types, constants, and `AppError` classes.
- `packages/db`: Drizzle ORM schema (SQLite default via `better-sqlite3`, optional Postgres via `DATABASE_URL`), migrations, and repositories. **Never put raw SQL in routes.**
- `packages/core`: Config loader, AES-256-GCM secrets vault (OS keychain via `keytar` + env fallback), policy guard, audit logger, event bus, run lock, croner scheduler.
- `packages/llm`: Provider registry, OpenAI-compatible client, ordered failover, per-provider rate limiting, daily usage tracking, JSON repair-retry helper.
- `packages/rag`: Embedding service, vector store (`sqlite-vec` if loadable, in-process cosine fallback, optional `pgvector`), fact retrieval, citation checker.
- `packages/agents`: `AgentRuntime` interface, Pi (`@earendil-works/pi-agent-core`) adapter, orchestrator, and 5 narrow agents (Scout, Matcher, Tailor, Applier, Tracker) reading `skills/*.md`.
- `packages/sources`: `JobSource` interface, normalizer, `dedupe_hash`, adapters (Greenhouse, Lever, Ashby, Adzuna, Remotive, Gmail alerts, Naukri, Cuttshort, optional LinkedIn).
- `packages/matching`: Cheap keyword + embedding prefilter, LLM scorer (0-100 + hard mismatches), best-resume selector.
- `packages/tailor`: Fact-grounded resume rewriter & cover-letter writer, strict citation/entity validator, HTML templates, Playwright PDF renderer.
- `packages/apply`: Dedicated Playwright persistent profile browser manager, URL allowlist guard, ATS appliers (Greenhouse, Lever, Workday-assisted), form mapper, Answer Bank resolver, dry-run engine, screenshots.
- `packages/channels`: `Channel` interface, Telegram (`grammy` long polling), optional Inkbox SDK plugin, approval & OTP/missing-data flows.
- `packages/mail`: Gmail IMAP (`imapflow` + `mailparser`) / OAuth (`googleapis`) client, alert parser, reply classifier, draft creator.
- `packages/plugins`: Plugin registry & optional Composio (`@composio/core`) logger.

## Non-Negotiable Conventions

1. **Strict TypeScript + ESM**: All packages use `"type": "module"`, TypeScript strict mode, and project references.
2. **Separation of Concerns**: Express routes stay thin (parse with Zod -> call service/repository -> return JSON). Business logic lives in `packages/*`; persistence lives in `packages/db/src/repositories/*`.
3. **Consistent API Envelope**: Errors return `{ error: { code, message, details? } }`.
4. **Safety & Untrusted Data**:
   - JDs, emails, and scraped pages are wrapped in delimited untrusted blocks (`<<<UNTRUSTED_DATA>>>...<<<END_UNTRUSTED_DATA>>>`) with hidden/script text stripped.
   - `PolicyGuard` enforces URL allowlists, per-tool rate limits, daily caps, dry-run default, and approval checks before every tool call.
   - Passwords and OTPs are NEVER passed to LLMs or stored in DB/logs.
   - Secrets are encrypted at rest, redacted from logs/audit payloads, and never returned by API routes after saving.
5. **Testing & Quality**: Every module has unit/integration tests in Vitest. Run `pnpm lint`, `pnpm typecheck`, and `pnpm test` before moving between modules.
