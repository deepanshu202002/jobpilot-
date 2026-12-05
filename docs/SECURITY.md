# Security Architecture

## Local-First Trust Boundaries

- **Loopback binding**: The server binds to `127.0.0.1` by default.
- **Session auth**: A 12-character random passcode is generated once on `jobpilot init` and hashed with `scrypt` + 16-byte random salt. Sessions use `httpOnly`, `SameSite=Strict` cookies backed by SHA-256 token hashes in SQLite.
- **CSRF & Headers**: Origin/Host checks reject cross-origin state-changing requests (`403`). Helmet sets strict CSP (`default-src 'self'`) and CORS is disabled.

## Secrets Management

- All user secrets (provider API keys, Telegram bot token, Gmail App Password, Inkbox/Composio keys) are encrypted with **AES-256-GCM** before persistence.
- Master key is stored in the OS keychain (`keytar`) with fallback to `JOBPILOT_MASTER_KEY` or `~/.jobpilot/.master.key` (`0600`).
- `redactSecrets` scrubs sensitive keys and registered secret values from Pino logs and `audit_log` payloads. Secrets are never returned by API endpoints after saving.

## Prompt Injection & Tool Policy Enforcement

- External text (JDs, emails, scraped HTML) is stripped of `<script>`, `<style>`, `display:none`, and zero-width characters, then wrapped in `<<<UNTRUSTED_DATA_START>>>` / `<<<UNTRUSTED_DATA_END>>>`.
- `PolicyGuard` runs in code before outbound fetches, Pi tool calls (`beforeToolCall`), and ATS submissions:
  - Blocks loopback/private IP SSRF targets and enforces per-source hostname allowlists.
  - Enforces per-tool RPM limits, daily application/outreach caps, and dry-run default (`liveMode === false`).
  - Blocks live submission unless explicit approval (or qualifying auto-apply score) is present.
- Passwords and OTPs are never sent to LLMs, stored in the database, or written to logs.

## Upload & File Safety

- Resume uploads verify size (`<= 10 MB`), extension (`.pdf` / `.docx`), and file magic bytes (`file-type`).
- Filenames are sanitized and resolved paths are verified to remain strictly inside `~/.jobpilot/resumes/` or `~/.jobpilot/outputs/`.
