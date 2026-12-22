# Study Phase 1: Account Connection, Auth & Human Takeover

## 1. How Open Instinct Handles App Auth (Composio vs Direct OAuth)

### Verified Implementation in `open-instinct` (`IMPLEMENTED` & `EXTERNAL SERVICE CAPABILITY`)

| Aspect | Verified Behavior in Open Instinct | Evidence & Label |
|---|---|---|
| **Session creation & reuse** | `ComposioApps.openSession()` creates one Composio Tool Router session per owner (`userId` = Inkbox handle or Maritime `externalId`), stores `{ sessionId, userId, toolkits, mode, createdAt }` in `$INSTINCT_DATA_DIR/apps.json`, and reuses `composio.sessions.use(saved.sessionId, { mcp: true })` across turns unless `userId`, `toolkits`, or `mode` changed. | `IMPLEMENTED` — `packages/apps/src/composio.ts` L135–258 (`openSession`, `resolveSession`) |
| **OAuth link generation** | `apps_connect` calls `session.authorize(toolkit)` to obtain a hosted `redirectUrl`, returning it to the agent to send to the owner. Google sign-in is therefore **Composio-managed OAuth2** (`docs/COMPOSIO.md` L60–61 states tokens remain in Composio and are never written to agent disk), NOT browser credential typing or a Google prompt. | `IMPLEMENTED` — `packages/apps/src/tools.ts` L57–86; `EXTERNAL SERVICE CAPABILITY` — `@composio/core` |
| **Registered local tools vs hint names** | Local TypeScript registers **`apps_list`** (`session.toolkits`) and **`apps_connect`** (`session.authorize`), both restricted to `APPS_MANAGE` (`["apps.use", "trust.manage"]`) plus an explicit `ctx.principal.kind !== "owner"` check. Remote Composio MCP router exposes tools such as `COMPOSIO_MANAGE_CONNECTIONS`, `COMPOSIO_SEARCH_TOOLS`, and `COMPOSIO_MULTI_EXECUTE_TOOL`, which `wrapMcpTool()` mounts as `app_<TOOL_NAME>`. | `IMPLEMENTED` — `packages/apps/src/tools.ts` L28–87, `wrap.ts` L17–88; `EXTERNAL SERVICE CAPABILITY` — Composio MCP Router |
| **Status check (`COMPOSIO_WAIT_FOR_CONNECTIONS`)** | **`COMPOSIO_WAIT_FOR_CONNECTIONS` is `NOT FOUND`** anywhere in `packages/apps/src/*`. Instead, `appsGuidance()` instructs the model never to tell the user to say "done", and on the owner's subsequent message to call **`apps_list`** first (`connection?.isActive === true`) before calling `app_GMAIL_*` / `app_GOOGLECALENDAR_*`. | `NOT FOUND` (`COMPOSIO_WAIT_FOR_CONNECTIONS`); `IMPLEMENTED` — `packages/apps/src/guidance.ts` L41–44, `tools.ts` L28–55 |
| **Capability gating per toolkit** | `capabilitiesForSlug()` maps `GMAIL_*` to `email.send` / `email.read`, `GOOGLECALENDAR_*` to `calendar.freebusy` / `calendar.write` / `calendar.read`, `GOOGLECONTACTS_*` to `CONTACTS_WRITE` / `contacts.read`, and forces every unknown toolkit + Composio meta-tools (`COMPOSIO_MULTI_EXECUTE_TOOL`) into owner-only `APPS_MANAGE` (+ `purchase` for payment verbs). | `IMPLEMENTED` — `packages/apps/src/capabilities.ts` L12–84 |

---

## 2. How Open Instinct Handles Browser Sessions & Human Takeover (`IMPLEMENTED`)

Open Instinct does **not** run Playwright, Puppeteer, or CDP DOM automation anywhere in `packages/computer`. Instead (`skills/maritime-computer/SKILL.md` L21–55):

1. **Full OS Desktop Backend (`desktopd` or Maritime MCP):**
   - `detectComputer()` (`packages/computer/src/detect.ts` L1–136) connects either to an in-VM loopback daemon `desktopd` (`http://127.0.0.1:5911`) or remote `MaritimeMcpBackend` (`https://mcp.maritime.sh/mcp/u/{userId}`, `packages/computer/src/maritime.ts` L1–217).
   - Browser logins persist purely on the VM's Chromium disk profile under `/home/desk` (`docs/SECURITY.md` L210).
2. **6 Exposed Computer Tools (`packages/computer/src/desktopd.ts` L227–329):**
   - `computer` (`POST /action` — `screenshot`, `click`, `double_click`, `type`, `key`, `scroll`) and `computer_batch` (`POST /batch`), capturing `1200px`-wide screenshots.
   - `request_takeover` (`POST /takeover`): sets desktop mode to `"human"`, rejecting subsequent agent actions with `"human_in_control"`, optionally long-polling `GET /takeover/wait?timeout=<=600` (blocked waiting only within 10 minutes), while returning the owner's noVNC viewer URL (`/agents/{id}`).
   - `takeover_status` (`GET /mode`): polls whether the human clicked Done (`mode === "agent"`) or Failed.
   - `computer_read_file` / `computer_write_file` (`/fs/read`, `/fs/write`).
3. **Human Handoff & Resumption:**
   - The agent stops clicking immediately upon seeing login, 2FA/OTP, QR code, CAPTCHA, or payment checkout, invokes `request_takeover`, texts the viewer link, waits or responds when the owner confirms / `takeover_status` returns `"agent"`, and continues visually.

> See Mermaid diagrams: [auth-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/auth-flow.mmd) and [browser-takeover-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/browser-takeover-flow.mmd).

---

## 3. Existing JobPilot State vs Gaps

| Capability | Existing JobPilot Implementation | Gap vs Open Instinct Target |
|---|---|---|
| **Google OAuth & Gmail** | `GmailClient` (`packages/mail/src/gmail-client.ts` L69–73, L259–340+) supports both Direct Google OAuth2 (`googleapis`, `GMAIL_OAUTH_SCOPES` = `gmail.readonly`, `gmail.compose`, `gmail.send`) encrypted via `SecretsVault` (`gmail_oauth`) and SMTP App Password (`gmail_app_password`), plus `disconnectOAuth()`. | No Google Calendar scopes yet (`calendar.readonly`, `calendar.events`); no unified status state machine (`not_connected` / `pending` / `connected` / `expired` / `needs_attention`) returning agent-consumable task-resume hooks after OAuth finishes. |
| **Composio Integration** | `ComposioLoggingPlugin` (`packages/plugins/src/composio.ts` L17–80) is optional and OFF by default, executing a configured slug (default `GOOGLESHEETS_BATCH_UPDATE`) via `@composio/core` on `onApplicationRecorded`. | Keep optional behind a `Connector` interface; do **not** make JobPilot dependent on paid/hosted Composio for Gmail or Calendar. |
| **Browser Profile & Wall Detection** | `BrowserManager` (`packages/apply/src/browser-manager.ts` L43–170) serializes Chrome/Edge/Playwright launches with a single persistent `userDataDir` and provides `openInteractiveLogin(url, durationMs)` launching non-automated Chrome (`chrome.exe --user-data-dir=...`) for Google OAuth / portal login. `detectSecurityWall()` (`packages/apply/src/captcha-detector.ts` L10–55) detects `'captcha' | 'otp' | 'login' | 'none'`. | `openInteractiveLogin` blocks synchronously until closed and is not exposed as an asynchronous **Account Connection + Takeover Session** with DB status, expiry probe, agent notification/pause, and automatic continuation of an interrupted discovery/apply task. |

---

## 4. Architectural Decisions (Backed by Evidence)

### Decision A: Connector Strategy — **Hybrid Interface, Direct Google OAuth Primary (`composio` optional)**

| Option | Local-First & Zero Cost | Secret Custody | Latency & Rate Limits | Verdict |
|---|---|---|---|---|
| **Direct Google OAuth (`googleapis` + `SecretsVault`)** | **Yes — 100% free & local** (`gmail-client.ts` already implements encrypted `gmail_oauth`) | Encrypted at rest locally in SQLite via `SecretsVault`; full user revoke (`disconnectOAuth()`) | Direct to Google API; no third-party hop | **PRIMARY DEFAULT** for Gmail + Google Calendar |
| **Composio (`@composio/core` + MCP Router)** | No (requires Composio API key & cloud account, limits on free tier) | Tokens stored in Composio Cloud | Extra HTTP/MCP hop + Composio tool schema overhead (`direct` vs `router` mode needed on 128-tool cap models) | **OPTIONAL PLUGIN** behind `Connector` interface for 3rd-party SaaS (Notion, Sheets, Slack) |

### Decision B: Browser Runtime — **Local Playwright Persistent Profile vs Maritime Hosted Computer**

| Criterion | Local Playwright Persistent `userDataDir` (JobPilot `BrowserManager`) | Maritime Hosted Computer (`desktopd` / Xvnc MCP) |
|---|---|---|
| **Data Extraction Fidelity & Speed** | **High & fast:** reads DOM / accessibility tree + `ListCollector` structured selectors in <200ms per page; 0 vision-token cost on normal pages. | Slow & expensive: `1200px` full-screen PNGs + coordinate clicks per scroll/click (`skills/maritime-computer`). |
| **Site-Policy & Anti-Abuse Compliance** | Uses genuine local Chrome/Edge (`findInstalledBrowser()`), respects `PolicyGuard` pacing floors & strict URL allowlist (`/jobs/*`). | Requires remote micro-VM + VNC infrastructure (`mcp.maritime.sh`) tailored to cloud Linux hosting. |
| **Takeover Ergonomics on Windows PC** | Seamless: pops or focuses a visible Chrome window on the user's actual desktop (plus Dashboard screenshot/status card & iMessage alert) sharing `userDataDir`. | Great for headless cloud VMs (`noVNC` link on phone), unnecessary infrastructure tax when running locally on user's Windows PC. |

**Recommendation:** Keep **Local Chrome/Playwright Persistent Profile** for local Windows/Mac PC execution, augmented by a **Dashboard/iMessage Takeover Flow** (`takeover_sessions` table + `request_takeover` -> pause interrupted `agent_task` -> resume on session verification). Reserve pixel screenshot + coordinate click ONLY as an additive fallback inside `BrowserManager` for stubborn canvas/non-DOM UI widgets or future remote Linux VM mode.

---

## 5. Target Design: Account Connection Manager

Build `packages/core` / `apps/server` **Account Connection Manager** unifying both auth families under one state machine:

```
not_connected ──▶ pending ──▶ connected
                     │            │
                     ▼            ▼ (401 / refresh fail / detectSecurityWall === 'login'|'otp'|'captcha')
              needs_attention ◀── expired
```

1. **OAuth Connectors (`google_gmail`, `google_calendar`, optional `composio`):**
   - Stores encrypted tokens via `SecretsVault`, tracks scopes + `expires_at`, handles automatic token refresh, supports `connect`, `checkStatus`, `revoke/disconnect`.
2. **Browser Session Connectors (`linkedin`, `naukri`, `instahyre`, `cuttshort`, `wellfound`):**
   - Tracks lightweight authenticated-session probe (e.g. checking logged-in DOM indicator on portal `/jobs` / nav chrome without scraping/credentials).
   - Never stores or types user passwords; hands off exclusively to human via interactive Chrome window + Takeover Manager.
3. **Resumable Continuation Workflow:**
   - When the user says *"Connect my Gmail and Naukri and apply to today's top AI roles"*:
     - Agent checks Account Connection Manager for `google_gmail` and `naukri`.
     - Starts Gmail OAuth (emits consent link) + Naukri interactive takeover (records `pending` takeover linked to parent `agent_task`), returns non-blocking status to user, sets a background connection-check watcher, and **automatically resumes the interrupted `agent_task`** once both connections transition to `connected`.
