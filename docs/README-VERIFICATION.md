# README Verification Report

This report records the clean-copy verification of the quick-start instructions in [README.md](../README.md) and [SETUP.md](./SETUP.md).

## Environment Tested

- **Operating System:** Windows 11
- **Node.js:** `v24.12.0`
- **pnpm:** `9.15.9`
- **macOS / Linux:** **Untested** (commands in `README.md` and `SETUP.md` are marked accordingly)

## Clean-Copy Walkthrough Results

Verified in an isolated clean directory (`%TEMP%\jobpilot-clean-verify` with `JOBPILOT_HOME=%TEMP%\jobpilot-clean-home`, then removed after verification):

| Step                       | Command                                         | Result | Notes                                                                                                           |
| -------------------------- | ----------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------- |
| 1. Copy env template       | `Copy-Item .env.example .env`                   | PASS   | Default placeholders only                                                                                       |
| 2. Install dependencies    | `pnpm install --frozen-lockfile`                | PASS   | `816` packages installed (`32.9s`); optional `canvas` prebuilt skipped cleanly                                  |
| 3. Build workspace         | `pnpm build`                                    | PASS   | `tsc -b` + Vite web build (`118.06 kB` gzipped entry chunk)                                                     |
| 4. Initialize home & DB    | `node apps/cli/dist/index.js init`              | PASS   | Created SQLite DB and generated one-time dashboard passcode                                                     |
| 5. Run diagnostics         | `node apps/cli/dist/index.js doctor`            | PASS   | Node `v24.12.0`, SQLite OK, Ollama reachable; Telegram/Gmail reported `WARN` when unconfigured                  |
| 6. Browser isolation check | `node apps/cli/dist/index.js doctor --browser`  | PASS   | Isolated `browser-profile`, Chrome `v159.0.8154.112`, unlocked                                                  |
| 7. Live server startup     | `node apps/cli/dist/index.js start --port 4319` | PASS   | `GET /api/health` returned `{"status":"ok","dbOk":true,"uptimeSeconds":0,"runActive":false,"activeRunId":null}` |

## Workspace Validation (Post-Redaction)

After sanitizing personal identifiers from tracked test fixtures and files:

- `pnpm build`: PASS
- `pnpm lint`: PASS (`eslint .`)
- `pnpm vitest run packages/shared/src/voice.test.ts packages/shared/src/shared.test.ts apps/server/src/phase3-evidence-verification.test.ts apps/server/src/phase4-apply-hold.test.ts apps/web/src/lib/design-system.test.ts`: **5/5 files, 16/16 tests passed**
- `pnpm vitest run apps/server/src/credential-vault.test.ts`: verified separately after email placeholder redaction
- Documentation link check on `README.md`: **10/10 local links resolved**
