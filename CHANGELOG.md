# Changelog

All notable changes to `jobpilot` are documented in this file.

## [0.1.0] - 2026-12-05

### Added

- Complete pnpm TypeScript monorepo (`shared`, `core`, `db`, `llm`, `rag`, `sources`, `matching`, `tailor`, `apply`, `channels`, `mail`, `plugins`, `agents`, `server`, `web`, `cli`).
- Local-first authentication, AES-256-GCM secrets vault (`keytar` + fallback), Helmet/CSRF/rate-limiting, and SSE live logs.
- Multi-provider OpenAI-compatible LLM client with failover, rate limiting, usage counters, and JSON repair-retry.
- PDF/DOCX resume parsing, RAG embeddings (`sqlite-vec` + cosine fallback), and Setup Wizard.
- Job sources (Remotive, Greenhouse, Lever, Ashby, Adzuna, Gmail alerts, Naukri, Cutshort, optional LinkedIn jobs-only), prefilter, and LLM scorer.
- Fact-grounded resume & cover letter tailoring with strict citation/entity validator, Playwright PDF renderer, DiffViewer, and eval runner.
- Telegram long-polling approval bot (`grammy`), Dashboard Approvals queue, Answer Bank, and Playwright dry-run ATS appliers with mock ATS fixtures.
- Gmail IMAP/OAuth reply tracking, daily summary, recruiter outreach drafts, optional Inkbox & Composio plugins, Docker, and GitHub Actions CI/Release workflows.
