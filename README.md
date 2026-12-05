# jobpilot

Open-source (MIT), local-first autonomous job-application agent.

> **Everything stays on your laptop.** No hosting, no multi-user accounts, no cloud database, and no telemetry. Resumes, verified facts, browser sessions, encrypted API keys, and SQLite data all live locally in `~/.jobpilot/`.

![Demo Placeholder](docs/demo-placeholder.png)

## 60-Second Quickstart

```bash
git clone https://github.com/your-org/jobpilot.git
cd jobpilot
cp .env.example .env
pnpm install
pnpm build
pnpm --filter @jobpilot/apply exec playwright install chromium

# Initialize ~/.jobpilot and print your one-time local dashboard passcode
node apps/cli/dist/index.js init

# Start the server & scheduler at http://127.0.0.1:4310
node apps/cli/dist/index.js start
```

Open `http://127.0.0.1:4310`, enter your one-time passcode, and walk through the **Setup Wizard**:

1. Test **Ollama** (`ollama serve` + `ollama pull llama3.1:8b` & `nomic-embed-text`) or paste a free-tier cloud API key.
2. Upload 1–4 role-specific resumes (PDF or DOCX).
3. Review extracted profile facts and set target roles, locations, deal-breakers, and daily caps.
4. Optionally connect **Telegram** (`grammy` long polling) and **Gmail** (IMAP App Password).

## Supported Job Sources

| Source             | Method                                        | Default                      |
| ------------------ | --------------------------------------------- | ---------------------------- |
| Remotive           | Public JSON API                               | Enabled                      |
| Greenhouse         | Public Board API (`boards-api.greenhouse.io`) | Enabled (add board slugs)    |
| Lever              | Public Postings API (`api.lever.co`)          | Enabled (add site slugs)     |
| Ashby              | Public Job Board API (`api.ashbyhq.com`)      | Enabled (add board slugs)    |
| Adzuna             | Developer REST API (`ADZUNA_APP_ID`/`KEY`)    | Optional                     |
| Gmail Job Alerts   | IMAP inbox alert link parser                  | Optional (when Gmail linked) |
| Naukri / Cutshort  | Persistent Playwright browser profile         | Optional                     |
| LinkedIn Jobs-Only | `/jobs/*` first page only, tight caps         | **OFF by default**           |

## Safety & Grounding Stance

- **Dry-run by default**: Approved applications fill forms, attach tailored PDFs, and capture full-page screenshots **without submitting**. Live submission requires explicitly enabling Live Mode in Settings.
- **Zero fabrication**: Every tailored resume bullet and cover-letter paragraph must cite verified `profile_facts` IDs and pass `validateTailoredContent` before PDF rendering.
- **Prompt-injection protection**: Job descriptions, emails, and scraped pages are wrapped in `UNTRUSTED_DATA` delimiters and never override tool permissions (`PolicyGuard`).
- **No CAPTCHA bypass**: CAPTCHAs and anti-bot checks pause the run and notify you immediately.
- **Terms of Service Disclaimer**: You are responsible for complying with every job board and employer site's Terms of Service. Optional browser-profile modules (LinkedIn, Naukri, Cutshort) are disabled or strictly rate-limited and used at your own risk.

## CLI Commands

```bash
node apps/cli/dist/index.js init            # Create ~/.jobpilot, run migrations, print passcode
node apps/cli/dist/index.js start           # Start dashboard, API server, Telegram & scheduler
node apps/cli/dist/index.js doctor          # Check Node, DB integrity, Ollama, Telegram & Gmail
node apps/cli/dist/index.js run-once        # Execute one discovery/score/tailor/track cycle
node apps/cli/dist/index.js backup          # Online SQLite backup to ~/.jobpilot/backups
node apps/cli/dist/index.js export-data     # Export non-secret JSON data
node apps/cli/dist/index.js reset-passcode  # Rotate passcode & invalidate active sessions
node apps/cli/dist/index.js eval            # Run matching & grounding evaluation suite
```

## Environment Variables

See [`.env.example`](.env.example) for all variables (`HOST`, `PORT`, `JOBPILOT_HOME`, `DATABASE_URL`, `JOBPILOT_MASTER_KEY`, `OLLAMA_*`, optional provider keys, `ADZUNA_*`, `TELEGRAM_*`, `GMAIL_*`, `INKBOX_API_KEY`, `COMPOSIO_API_KEY`, and safety caps).

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Decisions (ADRs)](docs/DECISIONS.md)
- [API Reference](docs/API.md)
- [Security](docs/SECURITY.md)
- [Providers Guide](docs/PROVIDERS.md)
- [Adding a Source](docs/ADDING-A-SOURCE.md)
- [Adding an Applier](docs/ADDING-AN-APPLIER.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)

## License

[MIT](LICENSE)
