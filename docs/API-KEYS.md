# API Keys & Integrations Guide

> **Security rules:** Put keys **only** in `.env` or **Settings** in the local dashboard (which encrypts them in `~/.jobpilot/`). **Never** commit `.env`, share keys, or paste keys into chat. Rotate any key from its provider dashboard if exposed.

## Supported Services

| Service                       | Purpose                                   | Cost                  | Official Key Page                            | `.env` Variable                                                            | Example Line                                |
| ----------------------------- | ----------------------------------------- | --------------------- | -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------- |
| **Google Gemini (AI Studio)** | Primary free-tier cloud LLM               | Free tier / Paid      | https://aistudio.google.com/                 | `GEMINI_API_KEY`                                                           | `GEMINI_API_KEY=AIza_your_key_here`         |
| **Groq**                      | Very fast free-tier inference             | Free tier / Paid      | https://console.groq.com                     | `GROQ_API_KEY`                                                             | `GROQ_API_KEY=gsk_your_key_here`            |
| **OpenRouter**                | Access `:free` & multi-vendor models      | Free `:free` / Paid   | https://openrouter.ai/keys                   | `OPENROUTER_API_KEY`                                                       | `OPENROUTER_API_KEY=sk-or-your_key_here`    |
| **NVIDIA NIM**                | Free developer trial credits              | Free trial / Paid     | https://build.nvidia.com/                    | `NVIDIA_NIM_API_KEY`                                                       | `NVIDIA_NIM_API_KEY=nvapi_your_key_here`    |
| **OpenAI** _(optional)_       | GPT models                                | Paid                  | https://platform.openai.com/api-keys         | `OPENAI_API_KEY`                                                           | `OPENAI_API_KEY=sk-your_key_here`           |
| **Anthropic** _(optional)_    | Claude models                             | Paid                  | https://console.anthropic.com/               | `ANTHROPIC_API_KEY`                                                        | `ANTHROPIC_API_KEY=sk-ant-your_key_here`    |
| **Ollama**                    | 100% local private LLM                    | Free (no key)         | https://ollama.com/                          | `OLLAMA_BASE_URL`                                                          | `OLLAMA_BASE_URL=http://127.0.0.1:11434/v1` |
| **Unsloth Studio (local)**    | Local OpenAI-compatible GGUF server       | Free (optional token) | https://docs.unsloth.ai                      | `UNSLOTH_STUDIO_AUTH_TOKEN` _(or Settings UI)_                             | Base URL `http://127.0.0.1:8888/v1`         |
| **Web Search (DuckDuckGo)**   | Default hybrid company search             | Free (no key)         | Built-in                                     | _(none)_                                                                   | Enabled automatically                       |
| **Tavily** _(optional)_       | Higher-precision web search               | Free tier / Paid      | https://app.tavily.com                       | `TAVILY_API_KEY`                                                           | `TAVILY_API_KEY=tvly-your_key_here`         |
| **Brave Search** _(optional)_ | Alternative web search                    | Free tier / Paid      | https://brave.com/search/api                 | `BRAVE_SEARCH_API_KEY`                                                     | `BRAVE_SEARCH_API_KEY=BSA_your_key_here`    |
| **Adzuna** _(optional)_       | Extra job board search API                | Free developer tier   | https://developer.adzuna.com/                | `ADZUNA_APP_ID` / `ADZUNA_APP_KEY`                                         | `ADZUNA_APP_ID=your_id`                     |
| **Telegram Bot** _(optional)_ | Approvals & notifications via Telegram    | Free                  | `@BotFather` in Telegram                     | `TELEGRAM_BOT_TOKEN`                                                       | `TELEGRAM_BOT_TOKEN=123456:ABC...`          |
| **Inkbox** _(optional)_       | iMessage bridge for MyPiAgent             | Free tier / Paid      | https://inkbox.ai/console                    | `INKBOX_API_KEY`                                                           | `INKBOX_API_KEY=ink_your_key_here`          |
| **Composio** _(optional)_     | 1-tap Gmail & Calendar OAuth              | Free tier / Paid      | https://composio.dev                         | `COMPOSIO_API_KEY`                                                         | `COMPOSIO_API_KEY=ak_your_key_here`         |
| **Gmail** _(optional)_        | Job alerts, verification codes & outreach | Free                  | Google Account App Passwords / Cloud Console | `GMAIL_USER` + `GMAIL_APP_PASSWORD` (or `GOOGLE_OAUTH_CLIENT_ID`/`SECRET`) | `GMAIL_USER=you@gmail.com`                  |

## Which Should I Choose?

Start with **one free AI key**: **Google Gemini (`GEMINI_API_KEY`)** from Google AI Studio or **Groq (`GROQ_API_KEY`)** — or run **Ollama** locally if you want zero cloud calls. Everything else (Telegram, Gmail, Inkbox, Tavily, Adzuna) is completely optional.

## Connecting Gmail (Easiest Working Methods)

1. **App Password (easiest):** Turn on 2-Step Verification on your Google Account → create a 16-character **App Password** → enter your Gmail + App Password in **Settings -> Gmail** (or `.env`).
2. **Google OAuth2:** Create OAuth Desktop/Web credentials in Google Cloud Console with redirect URI `http://127.0.0.1:4310/api/connections/gmail/oauth/callback`, set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, and click Connect in Settings.
3. **Composio (1-tap in iMessage):** Add `COMPOSIO_API_KEY` (`ak_...` from Project Settings -> API Keys) in Settings -> Plugins.
