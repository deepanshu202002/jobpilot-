# Architectural & Technology Decisions

This file records design decisions and any proven deviations from the initial technology specification.

## ADR-001: ESM-First Monorepo with TypeScript Project References

- **Decision**: All workspace packages use `"type": "module"` and TypeScript `"module": "NodeNext"` with `"composite": true`.
- **Reason**: `@composio/core` and modern `@earendil-works/pi-*` packages are ESM-only, and unified ESM avoids CJS/ESM interop bugs across Node 22+ and Vite.

## ADR-002: Keychain Storage (`keytar`) with Graceful Fallback

- **Decision**: Attempt to load `keytar` dynamically for OS keychain master-key storage; if native bindings cannot load on a given platform/Node ABI, fall back to `JOBPILOT_MASTER_KEY` or a locally generated keyfile in `~/.jobpilot/.master.key` with restrictive file permissions (`0600`).
- **Reason**: Native `keytar` prebuilds can be unavailable on newer Node majors (e.g. Node 24 on Windows without MSVC build tools).

## ADR-003: Vector Search (`sqlite-vec` with In-Process Cosine Fallback)

- **Decision**: Attempt to load `sqlite-vec` extension into `better-sqlite3`; if unavailable, execute normalized cosine similarity over stored float32 `BLOB` embeddings in-process.
- **Reason**: Zero-setup local reliability across all OSes while supporting native vector indexing when `sqlite-vec` loads.
