# Configuration & Local Data Storage Reference

## User Data Directory (`~/.jobpilot/` or `JOBPILOT_HOME`)

Every piece of personal data stays outside the repository on your own machine:

- `jobpilot.db` — SQLite database (jobs, scores, tailored documents, approvals, applications, audit log, permission grants, standing instructions)
- `resumes/` — uploaded PDF/DOCX resumes
- `outputs/pdfs/` & `outputs/screenshots/` — generated tailored PDFs and dry-run/submit screenshots
- `browser-profile/` — dedicated, unsynced Chrome automation profile (never touches your everyday Chrome)
- `logs/` & `backups/` — rotating logs and online SQLite backups

## Environment Variables Summary

All variables live in `.env` (copied from `.env.example`, gitignored). See [`.env.example`](../.env.example) for comments and safe defaults:

- **Server:** `HOST` (`127.0.0.1`), `PORT` (`4310`), `NODE_ENV`, `LOG_LEVEL`, `JOBPILOT_HOME`, `DATABASE_URL`, `JOBPILOT_MASTER_KEY`, `SESSION_TTL_HOURS`
- **LLM & Network:** `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_EMBEDDING_MODEL`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `NVIDIA_NIM_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `LLM_PROXY_URL`, `LLM_PREFER_IPV4`, `LLM_CONNECT_TIMEOUT_MS`, `LLM_TIMEOUT_MS`, `NODE_EXTRA_CA_CERTS`
- **Safety & Pacing:** `DRY_RUN_DEFAULT` (`true`), `DAILY_APPLICATION_CAP` (`10`), `DAILY_OUTREACH_CAP` (`5`), `SCORE_APPLY_THRESHOLD` (`75`), `SCORE_REVIEW_THRESHOLD` (`55`), `SCRAPER_SLOW_MODE` (`1x`), `SCRAPER_ACTIVE_HOURS_START`, `SCRAPER_ACTIVE_HOURS_END`, `JOBPILOT_VISIBLE_BROWSER` (`0` = headless background)
- **MyPiAgent & Channels:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `INKBOX_API_KEY`, `COMPOSIO_API_KEY`, `INKBOX_PI_PROJECT_DIR`, `INKBOX_PI_ALLOWED_SENDERS`, `JOBPILOT_API_URL`, `JOBPILOT_AGENT_TOKEN`, `JOBPILOT_HUMAN_APPROVAL_TOKEN`, `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`
