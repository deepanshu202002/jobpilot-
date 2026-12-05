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
