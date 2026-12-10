# LLM Providers Guide

`jobpilot` uses a single OpenAI-compatible client (`packages/llm`) with ordered priority failover and editable rate/daily limit hints.

| Provider               | Default Base URL                                           | Default Model                            | Privacy Note                                    |
| ---------------------- | ---------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------- |
| **Ollama (Default)**   | `http://127.0.0.1:11434/v1`                                | `llama3.1:8b` / `nomic-embed-text`       | 100% local & private                            |
| **Groq**               | `https://api.groq.com/openai/v1`                           | `llama-3.3-70b-versatile`                | Cloud free tier; check retention policy         |
| **OpenRouter (:free)** | `https://openrouter.ai/api/v1`                             | `meta-llama/llama-3.3-70b-instruct:free` | Some `:free` models log prompts for improvement |
| **NVIDIA NIM**         | `https://integrate.api.nvidia.com/v1`                      | `meta/llama-3.1-70b-instruct`            | Trial developer credits                         |
| **Google Gemini**      | `https://generativelanguage.googleapis.com/v1beta/openai/` | `gemini-2.5-flash`                       | AI Studio free tier may log prompts             |
| **OpenAI**             | `https://api.openai.com/v1`                                | `gpt-4o-mini`                            | Paid API key                                    |
| **Anthropic Claude**   | `https://api.anthropic.com/v1`                             | `claude-3-5-sonnet-latest`               | Paid API key                                    |

## Local-Only Mode

Enable **Local-Only Mode** in Settings (or Setup Wizard) to block all cloud providers and guarantee resumes and JDs never leave your machine.

## Gemini OpenAI-Compatible Endpoint & Network Options

- **Exact Base URL:** `https://generativelanguage.googleapis.com/v1beta/openai/` (trailing slash required and enforced on save).
- **Authentication:** Sent as `Authorization: Bearer <GEMINI_API_KEY>`.
- **Network & Proxy:** All LLM calls route through `undici` (`Agent` or `ProxyAgent`), honoring `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, explicit UI/env `LLM_PROXY_URL`, `preferIpv4` (`LLM_PREFER_IPV4=true`), `connectTimeoutMs` (`10000` default), and `totalTimeoutMs` (`60000` default). Custom CA bundles work via `NODE_EXTRA_CA_CERTS` (certificate checks are never disabled).
- **Failover & Cooldown:**
  - `network`, `timeout`, `dns`, `proxy`, `quota` (`429`), and `server` (`5xx`) trigger transient retries (with exponential backoff + jitter on network/timeout/DNS), place the failing provider in exponential cooldown (`30s`–`15m`), emit SSE `provider.alert`, and fail over to the next healthy provider.
  - `auth` (`401`/`403`), `bad_request` (`400`), `bad_base_url` (`404`), `region_unsupported`, and `tls` errors halt loudly with the exact category and fix hint instead of silently masking misconfiguration.
- **Diagnostics:** Run `pnpm jobpilot doctor --llm` or click **Test Connection** in Setup Wizard / Settings to inspect DNS, TCP, TLS, and authenticated `/models` + mini completion checks.
