# Setup & First-Run Guide

## Why JobPilot + MyPiAgent Run on Your Own PC

Instead of paying for or hosting a separate cloud VM / Meantime server, **JobPilot runs everything directly on your own PC**:

- **JobPilot Backend & Dashboard (`http://127.0.0.1:4310`):** Express API, SQLite database (`~/.jobpilot/jobpilot.db`), Playwright browser automation, and React dashboard.
- **MyPiAgent (`@jobpilot/mypi-gateway`, optional for iMessage):** Runs locally on the same PC using hardened **Pi** + **Inkbox** tunnel, talking only to your local JobPilot backend over `127.0.0.1:4310`.
- You do **not** need Inkbox or iMessage to use JobPilot — the web dashboard works standalone.

## Prerequisites

- **Node.js `>= 22.0.0`** (tested on Windows 11 with Node `24.12.0`)
- **pnpm `>= 9.0.0`** (`corepack enable` or `npm install -g pnpm@9.15.9`)
- **Git** and **Google Chrome** (for Playwright persistent browser profile)

## Install & Start

### Windows (PowerShell) — Tested

```powershell
git clone https://github.com/deepanshu202002/jobpilot-.git
cd jobpilot-
Copy-Item .env.example .env
pnpm install
pnpm build
pnpm --filter @jobpilot/apply exec playwright install chromium

# First-time setup: creates ~/.jobpilot and prints your one-time passcode
node apps/cli/dist/index.js init

# Start dashboard, API, and scheduler at http://127.0.0.1:4310
node apps/cli/dist/index.js start
```

### macOS & Linux — _Not tested on macOS/Linux in this repo yet_

```bash
git clone https://github.com/deepanshu202002/jobpilot-.git
cd jobpilot-
cp .env.example .env
pnpm install
pnpm build
pnpm --filter @jobpilot/apply exec playwright install chromium

node apps/cli/dist/index.js init
node apps/cli/dist/index.js start
```

## First-Run Walkthrough

1. Open `http://127.0.0.1:4310` and enter the one-time passcode printed by `init` (or `start`).
2. Complete the **Setup Wizard**:
   - **AI Provider:** Pick a free provider (e.g., **Google Gemini** or local **Ollama**), paste your key if needed, and click **Test Connection**.
   - **Resumes:** Upload 1–4 PDF or DOCX resumes. Review extracted facts and confirm them.
   - **Profile & Preferences:** Set target roles, preferred locations/remote mode, years of experience, score thresholds (default apply `75`, review `55`), and daily caps.
   - **Connections (optional):** Link Telegram, Gmail, or Inkbox iMessage.
3. **Log in to job sites once (dedicated Chrome profile):**
   - JobPilot uses `<JOBPILOT_HOME>/browser-profile` — **never** your everyday Chrome profile.
   - In **Settings -> Connections & Google account**, save your optional Sign-in-with-Google or portal login, or open the interactive browser window to sign in once.
4. **Run one test pipeline:**
   - Go to **Overview**, select 1–2 API boards (e.g., `Remotive`, `Greenhouse`), and click **Run Pipeline**.
   - Watch **Live Run Log** stream results via SSE, then inspect **Jobs** and **Approvals**.
