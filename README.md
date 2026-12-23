# jobpilot

**Your local-first autonomous job-search assistant — runs entirely on your own PC.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-brightgreen.svg)](package.json)
[![Status](https://img.shields.io/badge/Status-Active%20Alpha-orange.svg)](#feature-status)

---

## 1. What is JobPilot?

JobPilot finds matching jobs across public API boards and optional job portals, scores them strictly against your resume and experience gates, tailors fact-grounded resumes and cover letters, and sends concise updates to your Dashboard or iMessage.

Everything — your SQLite database, uploaded resumes, encrypted login vault, and dedicated Chrome automation profile — stays on **your own PC** (`~/.jobpilot/`). Instead of paying for a separate cloud VM or Meantime server, both **JobPilot** (`127.0.0.1:4310`) and **MyPiAgent** (hardened **Pi** + **Inkbox** iMessage relay) run locally on this PC.

> _[Screenshot / GIF placeholder: see `docs/images/` for sanitized Dashboard & iMessage preview captures]_

---

## 2. Feature Status

| Feature                                                                 | Status         | Notes                                                            |
| ----------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------- |
| Job fetching (Remotive, Greenhouse, Lever, Ashby, Adzuna, Career Pages) | **Working**    | Public APIs + Playwright career crawler                          |
| Two-stage scoring, hard gates & title normalization                     | **Working**    | Enforces seniority, years, city, and role-family gates           |
| RAG resume & cover-letter tailoring + PDF preview                       | **Working**    | Grounded strictly in confirmed facts (`validateTailoredContent`) |
| Redesigned Dashboard (`apps/web` light/dark, Approvals, Kanban, Vault)  | **Working**    | Works standalone without iMessage/Inkbox                         |
| Hybrid web & company search                                             | **Working**    | Free DuckDuckGo default; optional Tavily / Brave                 |
| MyPiAgent natural iMessage flow + 15s hold window + standing rules      | **In testing** | Runs locally on this PC via Pi + Inkbox; live E2E in testing     |
| Browser auto-apply (`ApplicationRunner` for LinkedIn, Naukri, ATS)      | **In testing** | **Dry-run by default** (captures screenshots without submitting) |
| Google Sign-In Worker & 2FA relay                                       | **In testing** | Dedicated Chrome profile only; stops on CAPTCHA/blocks           |
| Email outreach & Gmail inbox triage                                     | **In testing** | Drafts & tracks replies via App Password, OAuth2, or Composio    |
| Split-VM / Linux Docker production hosting                              | **Planned**    | Documented only; untested on Linux                               |

---

## 3. How It Works

```mermaid
flowchart LR
    A[Find Jobs] --> B[Score & Hard Gates]
    B --> C[Tailor Grounded CV]
    C --> D[Digest in Dashboard / iMessage]
    D --> E[You Reply Naturally]
    E --> F[Assistant Acts with Caps & Hold]
```

1. **Discover:** Fetches fresh jobs from selected API boards, company career pages, and optional portals.
2. **Score with RAG:** Filters out wrong seniority, years, or locations, then ranks matches using confirmed profile facts.
3. **Tailor:** Generates a fact-cited resume and cover letter PDF without inventing skills or metrics.
4. **Notify:** Shows top picks in the Dashboard (with Country, Platform, Experience, and Date filters) or sends one short digest via iMessage/Telegram.
5. **Act safely:** Applies in background headless Chrome only after your approval (with a 15-second `"stop"` hold window) or an explicit two-message standing rule.

---

## 4. What You Need

- **Required:** [Node.js `>= 22.0.0`](https://nodejs.org/), [pnpm `>= 9.0.0`](https://pnpm.io/), **Git**, **Google Chrome**, and **one AI option** (free Gemini, Groq, OpenRouter `:free`, or local **Ollama**).
- **Optional (Dashboard works fine without these):**
  - **Ollama** or **Unsloth Studio** (100% local private models)
  - **Gmail** (App Password or OAuth2 for job alerts, verification codes, and outreach)
  - **Telegram** (`@BotFather` token)
  - **Inkbox + Pi** (to talk to MyPiAgent from iMessage, hosted right on your PC instead of a separate Meantime server)

---

## 5. Quick Start (5 Minutes)

### Windows (PowerShell) — Tested

```powershell
git clone https://github.com/deepanshu202002/jobpilot-.git
cd jobpilot-
Copy-Item .env.example .env
# Edit .env and add at least one AI key (e.g. GEMINI_API_KEY=...) or use local Ollama
pnpm install
pnpm build
pnpm --filter @jobpilot/apply exec playwright install chromium

# Initialize ~/.jobpilot and print your one-time passcode
node apps/cli/dist/index.js init

# Start JobPilot at http://127.0.0.1:4310
node apps/cli/dist/index.js start
```

### macOS / Linux _(not tested on macOS/Linux yet)_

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

Open **`http://127.0.0.1:4310`**, enter the one-time passcode printed in your terminal, and finish the Setup Wizard. Full details: [docs/SETUP.md](docs/SETUP.md).

---

## 6. API Keys (Summary)

| Service                                   | What It Is For                          | Cost          | Official Page                                                         | `.env` Variable                                              |
| ----------------------------------------- | --------------------------------------- | ------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ |
| **Google AI Studio (Gemini)**             | Cloud LLM _(recommended free start)_    | Free tier     | https://aistudio.google.com/                                          | `GEMINI_API_KEY`                                             |
| **Groq**                                  | Fast free-tier LLM                      | Free tier     | https://console.groq.com                                              | `GROQ_API_KEY`                                               |
| **OpenRouter**                            | `:free` & multi-model routing           | Free `:free`  | https://openrouter.ai/keys                                            | `OPENROUTER_API_KEY`                                         |
| **NVIDIA NIM**                            | Free trial credits                      | Free trial    | https://build.nvidia.com/                                             | `NVIDIA_NIM_API_KEY`                                         |
| **Ollama**                                | 100% local private LLM                  | Free (no key) | https://ollama.com/                                                   | `OLLAMA_BASE_URL`                                            |
| **Unsloth Studio (local)**                | Local OpenAI-compatible GGUF API        | Free          | https://docs.unsloth.ai                                               | Base URL `http://127.0.0.1:8888/v1`                          |
| **OpenAI / Anthropic** _(opt.)_           | GPT / Claude models                     | Paid          | https://platform.openai.com/api-keys · https://console.anthropic.com/ | `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`                       |
| **Tavily / Brave** _(opt.)_               | Web search (DuckDuckGo is free default) | Free tier     | https://app.tavily.com · https://brave.com/search/api                 | `TAVILY_API_KEY` / `BRAVE_SEARCH_API_KEY`                    |
| **Telegram / Inkbox / Composio** _(opt.)_ | Chat & 1-tap OAuth                      | Free / Paid   | `@BotFather` · https://inkbox.ai/console · https://composio.dev       | `TELEGRAM_BOT_TOKEN` · `INKBOX_API_KEY` · `COMPOSIO_API_KEY` |

**Which should I choose?** Start with **Google Gemini (`GEMINI_API_KEY`)** or **Groq (`GROQ_API_KEY`)**, or **Ollama** for 100% offline privacy. Store keys only in `.env` or **Settings** in the app—never commit or share them. Full key & Gmail guide: [docs/API-KEYS.md](docs/API-KEYS.md).

---

## 7. First-Run Walkthrough

1. Complete the **Setup Wizard**: test your AI provider, upload 1–4 PDF/DOCX resumes, confirm extracted facts, and set your target roles/locations/experience.
2. **Sign in to job sites once (dedicated Chrome profile):** JobPilot uses `<JOBPILOT_HOME>/browser-profile` (never your everyday Chrome). Save optional portal/Google logins in **Settings -> Connections**.
3. **Test one run:** On **Overview**, pick `Remotive` + `Greenhouse`, click **Run Pipeline**, and inspect **Jobs** and **Approvals**.

---

## 8. Using JobPilot

- **Natural chat / iMessage examples:** `"Find new AI Engineer jobs posted today"`, `"details 1 and 2"`, `"use the ML resume and make it shorter"`, `"what does Swiggy do?"`, `"yes go for it"`, `"stop"`, `"stop everything"`.
- **Dashboard pages:** **Overview** (KPIs, Funnel, Top Picks with Country/Platform/Experience/Date filters, Live Run Log), **Jobs**, **Job Detail** (`#tailored-preview` DiffViewer), **Approvals** (numbered inbox + bulk approve), **Applications** (Kanban + Table + screenshots), **Permissions** (modes, daily caps, Standing Instructions), **Settings** (Vault, Appearance, Unsloth/Ollama/Cloud providers).

---

## 9. Safety & Responsible Use

- Runs locally (`127.0.0.1:4310`); only resume/job snippets needed for inference go to your chosen AI provider (or stay 100% offline with Ollama / Unsloth Studio).
- **Dry-run by default:** Form filling captures screenshots without submitting until you enable Live Mode.
- **Hard caps, kill switch & ToS:** Daily application/outreach caps are backend-enforced, `"stop everything"` halts immediately, and emails only target published addresses. **Job sites may restrict automation — use optional browser automation at your own risk and follow each site's Terms of Service.**
- Never commit `.env`, `~/.jobpilot/`, or `browser-profile/`.

---

## 10. Troubleshooting

Run the built-in diagnostics first:

```powershell
node apps/cli/dist/index.js doctor
node apps/cli/dist/index.js doctor --llm
node apps/cli/dist/index.js doctor --browser
node apps/cli/dist/index.js doctor --agent
```

Common fixes (full list in [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)):

- **LLM Connection error:** Verify base URL, API key, VPN/proxy (`LLM_PROXY_URL`), or set `LLM_PREFER_IPV4=true`.
- **Browser profile in use / opens & closes:** Close any open window using `<JOBPILOT_HOME>/browser-profile`, or run `pnpm --filter @jobpilot/apply exec playwright install chromium`.
- **Google sign-in blocked / CAPTCHA:** Automation stops safely; sign in manually via the Dashboard browser opener.
- **Port `4310` already in use / Node too old:** Use Node `>= 22.0.0` or set `PORT=4311` in `.env`.

---

## 11. FAQ

- **Is it free?** Yes, MIT-licensed and works 100% free with Ollama, Gemini free tier, or Groq free tier.
- **Does it work without iMessage / Inkbox?** Yes — the web dashboard (plus optional Telegram) runs everything standalone.
- **Can it apply automatically?** Yes in Balanced / Full Auto modes within hard daily caps, or after explicit approval + hold window (dry-run by default).

---

## 12. Project Structure, Tests & Credits

```text
apps/
  cli/       # jobpilot CLI (init, start, doctor, run-once, backup, eval)
  server/    # Express API, SSE stream, scheduler, agent routes (port 4310)
  web/       # React + Tailwind + Radix dashboard
packages/
  shared, core, db, llm, rag, sources, matching, tailor, apply,
  mail, contacts, channels, plugins, agents, mypi-gateway
skills/      # Modular assistant & task skills (assistant-voice.md, SKILL.md)
docs/        # SETUP, API-KEYS, CONFIGURATION, ARCHITECTURE, design/
```

- **Run tests:** `pnpm test` · **Lint:** `pnpm lint` · **Typecheck:** `pnpm typecheck`
- **Guides:** [Configuration](docs/CONFIGURATION.md) · [Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)
- **License & Credits:** [MIT License](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md) (Open Instinct architecture inspiration, Pi, Inkbox, React Bits under MIT + Commons Clause).
