# Troubleshooting

## Ollama Not Reachable

- Start Ollama: `ollama serve`
- Pull required models:
  ```bash
  ollama pull llama3.1:8b
  ollama pull nomic-embed-text
  ```
- Verify with `node apps/cli/dist/index.js doctor`.

## Playwright Browser Not Installed

If PDF rendering or the applier reports missing Chromium:

```bash
pnpm --filter @jobpilot/apply exec playwright install chromium
```

## Forgot Dashboard Passcode

Rotate your local passcode and revoke existing sessions:

```bash
node apps/cli/dist/index.js reset-passcode
```

## Gmail IMAP Authentication Failed

- Enable IMAP in Gmail settings.
- Enable 2-Step Verification on your Google account and create an **App Password** (16 characters). Regular Google account passwords are rejected by Gmail IMAP.

## Scanned PDF Resume Rejected

`jobpilot` rejects image-only/scanned PDFs (`UNPARSEABLE_RESUME`). Export your resume as a text-selectable PDF or upload a `.docx` file.

## Google Gemini / Cloud LLM Connection Errors (`doctor --llm`)

If an LLM provider reports a network, TLS, timeout, auth, or base URL failure:

1. Run full network + API diagnostics:
   ```bash
   node apps/cli/dist/index.js doctor --llm
   ```
   Or click **Test** / **Test Connection** in Settings / Setup Wizard. Both run DNS resolution, TCP connect, TLS handshake, and a minimal authenticated `/models` + completion check.
2. **Intermittent `"Connection error."` / timeouts on dual-stack networks:**
   - Legacy `node-fetch` keep-alive sockets could drop (`ECONNRESET`) or stall on IPv6. `jobpilot` now routes LLM requests via `undici` with short keep-alive bounds and separate connect/total timeouts.
   - If `doctor --llm` shows IPv6 issues or high latency, enable **Prefer IPv4 DNS Ordering** in Settings -> LLM Network (`LLM_PREFER_IPV4=true`).
3. **Corporate Proxies & Custom CA Certificates:**
   - Set `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` (or `Explicit Proxy URL` in Settings). `jobpilot` routes via `undici.ProxyAgent` and honors `NO_PROXY`.
   - For enterprise TLS interception proxies, set `NODE_EXTRA_CA_CERTS=/path/to/corp-ca.pem` in your environment. Never set `NODE_TLS_REJECT_UNAUTHORIZED=0`.
4. **Gemini Configuration Checks:**
   - Base URL must be `https://generativelanguage.googleapis.com/v1beta/openai/` (with trailing slash).
   - Click **Fetch Models** in Settings to verify which model IDs (e.g., `gemini-2.5-flash` or `models/gemini-flash-lite-latest`) are enabled for your API key.
   - If you see `region_unsupported`, switch to Groq or local Ollama in Settings.
