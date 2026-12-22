# Architectural & Technology Decisions

## ADR-001: ESM-First Monorepo with TypeScript Project References

- **Decision**: All workspace packages use `"type": "module"` and TypeScript `"module": "NodeNext"` with `"composite": true`.
- **Reason**: `@composio/core` and `@earendil-works/pi-*` packages are ESM-only; unified ESM prevents CJS/ESM interop failures across Node 24 and Vite.

## ADR-002: Keychain Storage (`keytar`) with Local Keyfile Fallback

- **Decision**: Dynamically load `keytar` for OS keychain storage of the AES-256-GCM master key; fall back to `JOBPILOT_MASTER_KEY` env var or `~/.jobpilot/.master.key` (`0600`).
- **Reason**: Native `keytar` bindings may be unavailable in headless Linux/Docker or newer Node ABIs without C++ build tools.

## ADR-003: `better-sqlite3` v12 Prebuilds & Rollup WASM Override

- **Decision**: Pin `better-sqlite3` `^12.11.1` (which includes `prebuild-install` Node 24 binaries) and override `rollup` to `@rollup/wasm-node`.
- **Reason**: Avoids requiring local MSVC C++ build tools on Windows and avoids Windows Smart App Control blocks on unsigned `.node` Rollup binaries.

## ADR-004: Vector Search (`sqlite-vec` with In-Process Cosine Fallback)

- **Decision**: Attempt to load `sqlite-vec` into SQLite; fall back transparently to normalized float32 `BLOB` cosine similarity in-process.
- **Reason**: Guarantees zero-setup local operation on every platform while supporting native vector extensions when available.

## ADR-005: Pi Agent Adapter (`PiAgentRuntime`) Bridged to `LlmService`

- **Decision**: Wrap `@earendil-works/pi-agent-core`'s `Agent` behind `AgentRuntime` in `packages/agents` using a custom `streamFn` backed by `LlmService`.
- **Reason**: Preserves Pi's stateful loop and `beforeToolCall` policy hooks while routing all model calls through `jobpilot`'s OpenAI-compatible multi-provider failover, RPM/daily rate limits, and `localOnlyMode` enforcement.

## ADR-006: Dedicated Automation Browser Profile Only (THE ONE BROWSER RULE) *(2026-12-21)*

- **Conflict**: Earlier `ApplicationRunner.applyToJob` (`packages/apply/src/dry-run-engine.ts`) split between ephemeral `withIsolatedSessionPage` (when site credentials were saved) and `withPersistentPage` without checking whether `browserProfileDir` pointed to an OS everyday Chrome/Edge/Chromium user data directory or held Chrome Sync state.
- **Resolution (Newer Decision Wins)**: JobPilot operates strictly inside its own dedicated non-default automation profile directory (`<JOBPILOT_HOME>/browser-profile`), enforced by a startup guard refusing default Chrome/Edge/Chromium user data dirs or Chrome Sync-signed profiles, launching headed real installed Chrome by default (`channel: 'chrome'`) with single-process queueing and lock detection, never copying cookies/sessions/passwords from any other profile, and validated via `jobpilot doctor --browser`.

## ADR-007: Global Encrypted Google Credential & Worker-Only Exact-Origin Sign-In *(2026-12-21)*

- **Conflict**: Earlier `docs/LOGIN-BROKER-PLAN.md` Decision #1 prohibited storing the user's Google account password or typing into `accounts.google.com`, and `SettingsPage.tsx` (Phase 14 Part 3) used a per-site preset/Login URL vault form.
- **Resolution (Newer Decision Wins)**: User explicitly authorized saving a global Google email + password inside JobPilot's encrypted vault (`Settings -> Google account`, without URL/site/domain inputs, plus collapsed `Other site logins (advanced)`), injected strictly by the backend `GoogleSignInWorker` inside headed dedicated Chrome only when exact origin is `https://accounts.google.com` during a backend-initiated flow. Generic browser reading/clicking tools remain blocked on `accounts.google.com` and Google Workspace domains, consent auto-continue is restricted to basic identity scopes (name, email, profile picture), and `"stop everything"` / `"forget my Google password"` are enforced.

## ADR-008: Default `google_session_policy` = `keep_session` *(2026-12-21)*

- **Conflict**: `docs/LOGIN-BROKER-PLAN.md` initially proposed `sign_out_after_login` as default.
- **Resolution (Newer Decision Wins)**: `keep_session` is the default policy so subsequent portal Google logins stay one-click and reduce password entry, while `sign_out_after_login` remains selectable as a gated setting clearing only Google auth cookies/storage after portal login completes.

## ADR-009: Single Hardened Autonomous Agent & Outbound-Only Channel Adapter *(2026-12-21)*

- **Conflict**: Older `docs/MAIL-PLAN.md` referenced `ChatAssistant`, `PiAgentRuntime`, and two-way `InkboxChannel.pollInboundIMessages`.
- **Resolution (`docs/AGENT-MIGRATION-PLAN.md` + F6 Win)**: `@jobpilot/mypi-gateway` (`MyPiAgent`) is the sole autonomous agent loop (`ChatAssistant` and `PiAgentRuntime` removed). `TelegramChannel` is non-agent, and `InkboxChannel` keeps inbound polling disabled so all iMessage turns enter solely through the hardened gateway webhook & deterministic allowlist/poller pipeline, sending compact plain-text digests (`<=700` chars) and `YES <code>` confirmations instead of per-job approval floods with raw UUIDs.
