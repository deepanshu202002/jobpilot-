# Assistant Mode, Relevance Fixes, Simple Vault & 2FA Relay Architecture Plan

> Status: **Phase 1 Plan Only** (inspect & design complete; awaits user review/feedback and additional bad job examples before runtime changes).

---

## Overview of Existing Building Blocks Reused

Inspection confirms JobPilot already contains the foundational infrastructure for all four requested upgrades — no duplicate subsystems should be created:

- **Trust Profiles & Policy Guard (`packages/core/src/policy-guard.ts`, `packages/shared/src/schemas.ts`):**
  - `TRUST_PROFILES` (`'guarded' | 'balanced' | 'full_auto_test'`), `TrustAction`, `evaluateTrustPolicy`, `PolicyGuard.assertDailyCap`, `PolicyGuard.assertCanSubmit`, `PolicyGuard.assertCanSendOutreach`, `wrapUntrustedData`.
- **Single-Use Human Confirmation & Gateway Deterministic Intercept (`packages/db/src/repositories/approvals.repo.ts`, `apps/server/src/routes/agent.ts`, `packages/mypi-gateway/src/gateway.ts`):**
  - `ApprovalRepository.issueSingleUseCode` (`short_numeric` 4-digit code, 15m TTL, `stableJsonHash` action binding) and `verifyAndConsumeCode`.
  - `POST /api/agent/human-confirm` gated by separate `human_decision` credential (`JOBPILOT_HUMAN_APPROVAL_TOKEN` — agent tokens rejected with `403`).
  - `HardenedGatewayRuntime.tryDeterministicHumanConfirm` intercepting `^yes\s+([a-z0-9-]{4,12})$`.
- **Feedback, Digests, Credentials Vault, Takeover & Composio (`packages/db`, `packages/apply`, `packages/plugins`, `apps/server`, `apps/web`):**
  - `job_scores.details_json` feedback storage (`POST /api/jobs/:id/feedback`, UI on `JobDetailPage.tsx`).
  - `CredentialsVaultRepository` (`site_credentials`, `encrypted_browser_sessions`), `WebsiteLoginBroker` (`packages/apply/src/credential-broker.ts`), `detectSecurityWall` (`packages/apply/src/captcha-detector.ts`).
  - `TakeoverManager` (`apps/server/src/takeover-manager.ts`), `AccountConnectionManager` (`apps/server/src/connections-manager.ts`), `ComposioGoogleBridge` (`packages/plugins/src/composio.ts`), `SettingsPage.tsx` (`L1718–1911`).

---

## Part 1: Assistant-Like Permissions Controlled by Chat

### 1.1 Runtime Permission Scopes & Persistence (`packages/shared`, `packages/db`, `packages/core`)

Extend `profile.preferences` (or an active `assistant_permission_grants` / `permission_mode` store synced cleanly with `profile.preferences.trustProfile` and audited in `audit_log`) with structured active mode state:

- `mode`: `'guarded' | 'balanced' | 'full_auto_test'` (default `'guarded'`).
- `allowedCapabilities`: subset of `['discovery', 'tailor', 'apply_verified_ats', 'send_application_inbox', 'answer_screening']`. (Security invariants remain immutable: `captcha_otp_login`, `apply_unknown_portal`, `profile_fact_change`, `settings_or_delete` ALWAYS require human takeover or explicit confirmation.)
- `allowedSites`: `string[]` (`[]` = all enabled/verified sites, or specific sites e.g. `['naukri', 'greenhouse']`).
- `dailyApplicationCap`: `number` (safe default when escalating: `20`, clamped to hard max; `<= preferences.dailyApplicationCap`).
- `expiresAt`: ISO timestamp or `null` (safe default when escalating: end of current local day unless the user explicitly said `"until I say stop"` / `"indefinite"`).
- `grantedByMessageId`: string | null (source iMessage/dashboard message ID recorded in `audit_log`).
- `paused`: boolean (set `true` immediately on `"stop everything"` / `"pause"`).

Add time-expiry + site/capability scope enforcement inside `PolicyGuard.evaluateTrustPolicy` (`packages/core/src/policy-guard.ts`) and `apps/server/src/routes/agent.ts`: if `expiresAt <= now` or `paused === true`, revert effectively to `'guarded'` and log the automatic expiration.

### 1.2 Escalating vs Downgrading Over Chat (Security Rules)

- **New Read & Write Agent Tools (`packages/mypi-gateway/src/jobpilot-tools.ts`, `apps/server/src/routes/agent.ts`):**
  - `get_permission_status` (`read`): returns current effective mode, capabilities, allowed sites, remaining daily cap, expiry time, and human summary (`"Mode: asking before every application"`). Included automatically in digest header/footer (`renderDigestMessages`).
  - `downgrade_permission_mode` (`write`, allowed immediately unless `x-untrusted-trigger === 'true'`): handles `"ask me again"`, `"ask me before applying"`, `"pause"`, `"stop auto applying"`, `"stop everything"`. Immediately sets `mode: 'guarded'` (or pauses queued tasks / cancels pending auto approvals on `"stop everything"`), writes `audit_log` with message ID, and returns confirmation text immediately with **no** code required.
  - `stage_permission_change` (`write`, **blocked if `x-untrusted-trigger === 'true'`**): for ANY more automatic change (`"full permission for 3 hours"`, `"only auto-apply on Naukri"`, `"full permission, find and auto-apply"`). Parses requested `mode`, `allowedCapabilities`, `allowedSites`, duration/expiry, and `dailyApplicationCap`, creates an `approvals` record (`kind: 'settings_change'`, action subtype `'permission_escalation'`) with a backend-rendered summary read-back and a single-use 4-digit code (`codeFormat: 'short_numeric'`, 15m TTL) delivered verbatim to the user.
  - **`POST /api/agent/human-confirm` (`apps/server/src/routes/agent.ts`):** Executes `permission_escalation` ONLY when verified via `human_decision` credential (`JOBPILOT_HUMAN_APPROVAL_TOKEN`), unchanged `actionHash`, non-expired TTL, and allowlisted sender. Agent service token receives `403`.
- **Untrusted Content Defense:** Any call originating from a job/email/web context with `x-untrusted-trigger: true` or prompt-injected text is hard-blocked (`PolicyViolationError`) from staging OR downgrading permissions via untrusted content, and never touches `human-confirm`.

### 1.3 Permissions UI Page / Section & Learned Preference Rules (`apps/web`, `packages/db`, `apps/server`)

- **Permissions UI (`SettingsPage.tsx` or dedicated `/permissions` view):** Shows current mode (`Asking before every apply`, `Balanced auto-apply`, `Full Auto (within caps)`), active scopes (sites, capabilities, cap remaining, countdown/expiry), `"Pause Everything"` / `"Switch to Ask Before Applying"` quick button, audit history of mode changes, and **Learned Automation Rules** list (Accept / Reject / Snooze / Edit / Delete).
- **Decision Logging & Rule Learning (`permission_decisions` & `automation_rules` tables in `packages/db`):**
  - Record every approve / skip / edit / reject decision from Approvals, Digest replies, Outreach, and Job Feedback with normalized job features (`roleFamily`, `seniority`, `score`, `source`, `companyType`, `remote`, `reasonTag` such as `'too_senior' | 'wrong_field' | 'wrong_location' | 'low_salary' | 'good_fit'`).
  - Once unreviewed decisions reach threshold (default `25`, configurable), cluster consistent high-precision approval patterns (e.g. `>= 8` decisions matching `roleFamily='ai_ml'`, `score >= 80`, `0` skips in last cohort) into `proposed` rules and surface them in the Permissions UI & iMessage digest (`"You approved the last 12 AI Engineer roles scoring 80+. Auto-apply to those while asking for the rest?"`).
  - Accepted rules NEVER override hard caps, daily limits, or the currently active `mode`/site scopes — they only automate inside an already-granted permission scope.

---

## Part 2: Fix Job Relevance

See full root-cause audit in [`docs/RELEVANCE-DEBUG.md`](./RELEVANCE-DEBUG.md). Planned implementation fixes (Phase 4):

1. **Unify on Search Profile:** Propagate resolved `Search Profile` (and per-run overrides) into BOTH scrapers and `JobScorer.scoreJob` / `evaluateHardGates`. Keep default thresholds `75` / `55` clearly surfaced if user temporarily lowered them.
2. **Non-Short-Circuiting Hard Gates:** Refactor `evaluateHardGates` into `evaluateAllHardGates` collecting all failures across blocked companies, deal-breakers, excluded title keywords, work authorization, employment type, **`location_mismatch`**, `role_mismatch`, `seniority_mismatch`, `years_gap`. `highRecallMode` can NEVER override `location_mismatch`, `work_authorization`, `company_blocked`, or `deal_breaker`.
3. **Seniority + Years + Role-Family Accuracy:**
   - Reject non-engineering roles (`Marketing`, `PR`, `Recruiting`, `Sales`, `Customer Success`, `Design Advocates`, `Tax/Finance`, `Operations`) & narrow `extractRoleFamily` so JD company mission boilerplate (`slice(0, 600)`) no longer tags unrelated roles as `ai_ml`. Let LLM override inaccurate `roleFamily` on ambiguous titles.
   - Add level cues (`II`, `III`, `IV`, `L4`–`L7`, `SDE-2`/`II`, `IC4+`, `PhD`, `Founding`, standalone `Head`) to `extractSeniorityDeterministic`.
   - Fix `extractYearsDeterministic` (`extract.ts` L277) so required minimum years uses highest authoritative qualification range instead of lowest accidental number, and align `scorer.ts` L222 warning vs L267 numeric cap.
   - Hard-block `seniority_mismatch`, `years_gap`, and `role_mismatch` from **`decision = 'apply'` / `pending_approval`** (confined to `below_threshold` / discovery when `highRecallMode` is on, never approval/auto-apply).
4. **Separate `'unverified'` Bucket:** When both `seniority === 'unknown'` AND `minYears === null` (including card-only stubs), assign status `unverified` (displayed in dedicated UI tab/filter and separate digest note, excluded from `pending_approval` and auto-apply).
5. **Digest & Detail Evidence + Skip Reasons & CI Evals:**
   - Add role, seniority/years evidence, and matched skills lines to digest items and detail cards.
   - Expose `"Too Senior"` and `"Wrong Field"` quick skip/feedback actions on Approvals, Jobs, and Job Detail (`skip_reason`), feeding analytics and `fixtures/relevance/` regression cases checked in CI.

---

## Part 3: Simple Website Login Vault Redesign

Inspected `apps/web/src/pages/SettingsPage.tsx` (`L1718–1911`) & `packages/db/src/repositories/credentials.repo.ts`:

### 3.1 Simplified 2-Step Vault Form (`SettingsPage.tsx`)
- **Step 1 — Choose Portal:**
  - Single Preset dropdown: `Naukri`, `LinkedIn`, `Instahyre`, `Cutshort`, `Wellfound`, `Other`.
  - Selecting a built-in preset auto-fills `siteKey`, `label`, `domain`, `allowedDomains`, `loginUrl` and **hides** them inside a collapsed `"Advanced details"` toggle (showing only a crisp summary line like `naukri.com`).
  - Selecting `Other` opens a clean `Login URL` input (`required`) + optional friendly label; `allowedDomain` and `siteKey` are automatically derived from `new URL(loginUrl).hostname` (still editable under `"Advanced details"`).
- **Step 2 — Choose How to Log In:**
  - Two clear radio/segmented options:
    1. **`Sign in with Google`**: asks ONLY for **Google email address** (with explicit helper note: *"Used only to select the right account on Google's chooser. Your Google password is never asked for or stored."*). Submits `authType: 'google_oauth'`.
    2. **`Email & password`**: asks for portal **Email / Username** and **Password** (with Show/Hide eye toggle, AES-256-GCM note). Submits `authType: 'password'`.
- **Inline Validation (Never Silently Disabled):**
  - Keep submit button actionable or clearly annotated with explicit inline helper errors (e.g. `"Enter your portal Login URL"`, `"Enter a valid email address"`, `"Enter your password"` on password mode when creating). Focus & highlight missing fields on submit attempt.

### 3.2 Saved Logins Management & Security (`SettingsPage.tsx`, `apps/server/src/routes/mail.ts`, `packages/db`)
- Saved list shows per site: **Portal name**, **Auth mode** (`Sign in with Google` / `Email & password`), **Masked email**, **Last check / session badge** (`Connected`, `Verified`, `Needs login`), and action buttons:
  - **`Test Login`**: triggers `WebsiteLoginBroker.login` / session health check, reports clean sanitized status (`login_successful`, `additional_verification_required`, `invalid_credentials`, `domain_rejected`).
  - **`Reveal / Copy`** (password entries): gated behind **local dashboard passcode verification** (`POST /api/mail/credentials/:siteKey/reveal` requiring passcode re-check header/body -> returns plaintext once for UI copy with clipboard auto-clear hint, writes mandatory `audit_log` entry `credential_vault.password_revealed`).
  - **`Replace` / `Edit`**: pre-fills the simplified 2-step form for updating password or switching auth method.
  - **`Clear Cookies`** / **`Delete`**: removes encrypted browser session or credential entry with confirmation.

---

## Part 4: 2FA & Verification Relay Over iMessage

Inspected `packages/apply/src/captcha-detector.ts`, `packages/apply/src/credential-broker.ts`, `packages/plugins/src/composio.ts`, `apps/server/src/takeover-manager.ts`, `packages/mypi-gateway/src/gateway.ts`:

### 4.1 Google "Verify it's you" Prompt Number Relay
- Extend `detectSecurityWall` (`packages/apply/src/captcha-detector.ts` L52–63) to extract any prominent 1–3 digit device verification number displayed on Google Account prompt pages (e.g. regex matching Google prompt markup/text `"Tap [number] on your phone"` / `data-number` / standalone large prompt digit element on `accounts.google.com`).
- `TakeoverManager.requestTakeover` (`apps/server/src/takeover-manager.ts`) enqueues a concise high-priority iMessage notification (`dedupeKey` per challenge): e.g., `"Google asked to verify sign-in for Naukri: tap 47 on your phone now."` If it expires/fails, notify cleanly (`"That Google prompt expired — reply RETRY LOGIN to send a new one."`).

### 4.2 Narrow Gmail Verification-Code Reader (During Active Flows Only)
- Add `readVerificationCodeFromGmail` helper (`packages/mail` + `ComposioGoogleBridge` / `GmailClient`):
  - **Strict guard:** Runnable **only** while an active `takeover_sessions` / `login` flow expecting an email OTP for `provider`/`domain` exists (`status IN ('waiting_for_human', 'human_in_control')`). Returns `null`/denied otherwise.
  - Searches **only** recent inbox messages (last 10 minutes) from the expected portal sender domain (`from:*@<domain>` or known portal auth sender), extracts **only** the 4–8 digit verification code or verification link, and **never returns raw email body/subject/threads to any LLM**.
  - Logs metadata (`provider`, `domain`, `matched: true/false`) to `audit_log`; never logs the code itself.

### 4.3 Deterministic SMS / Authenticator One-Time Code Relay in Gateway
- **DB & Server State:** Track awaiting OTP challenge (`takeover_sessions` with `reason = 'otp' | 'mfa' | 'google_approval'`, `status = 'waiting_for_human'`, `expiresAt`, `reminderCount` max `2`). Expose internal human-decision endpoint `POST /api/agent/otp-submit` (authenticated via `JOBPILOT_HUMAN_APPROVAL_TOKEN` or allowlisted local bridge, rejecting LLM agent tokens with `403`).
- **Gateway Deterministic Intercept (`packages/mypi-gateway/src/gateway.ts`):**
  - Before invoking `executeThreadTurn` (no LLM!), check if an active OTP challenge exists when the allowlisted user replies with a short verification code (e.g. `4–8` digits matching `/^(?:code\s+|otp\s+)?(\d{4,8})$/i` or `"retry"` / `"cancel"`).
  - Forward the one-time code directly to `/api/agent/otp-submit` (never stored in chat history, session JSONL, DB plaintext, or logs), inject directly into the waiting Playwright OTP locator in `WebsiteLoginBroker` / active login worker, confirm login outcome, clear code from memory, and reply with login status (`"Code worked — Naukri is signed in, continuing now."` or `"Code didn't match, please check and send the latest code."`).
- **Timeout & Max-2 Reminders (`NotificationPoller` / backend scheduler):**
  - If the user does not reply within reminder interval (e.g. 2 min), send at most **2** reminders (`reminderCount < 2`), then transition takeover/task to `paused` and send `"Paused login for <site> after waiting for your verification code. Message 'resume' when ready."`

---

## Phased Rollout Plan

- **Phase 1 (Current — Complete):** Code + DB reproduction audit -> `docs/RELEVANCE-DEBUG.md` and `docs/ASSISTANT-MODE-PLAN.md`. **Stop here for user review & extra bad job examples.**
- **Phase 2 — Conversational Permission Scopes, UI & Rule Learning:** Schema migration + `PolicyGuard` timed/site/capability scopes + chat `stage_permission_change` (`YES <code>`) / immediate `downgrade_permission_mode` + Permissions UI & decision-pattern rule proposals + tests.
- **Phase 3 — Simple Website Login Vault Redesign:** 2-step `SettingsPage` vault UI (`Preset` + `Other` auto-domain + Google email-only vs Email+Password + inline errors) + passcode-gated Reveal/Copy with audit + `Test Login` endpoint + tests.
- **Phase 4 — Job Relevance Root Fixes & CI Eval Suite:** Unified Search Profile, non-short-circuiting `evaluateAllHardGates`, role/seniority/years extraction fixes, strict apply vs `unverified` vs discovery separation, `"Too Senior"`/`"Wrong Field"` skip labels, digest evidence lines, and `fixtures/relevance/` CI regression gate.
- **Phase 5 — 2FA / OTP Verification Relay Over iMessage:** Google prompt digit extraction, active-flow narrow Gmail code helper, deterministic OTP chat interception in gateway, max-2 reminder scheduler & pause recovery + E2E mocked Playwright/iMessage tests.
- **Phase 6 — End-to-End Verification, Documentation & `PROGRESS.md` Update:** Full lint, typecheck, build, Vitest + Playwright suite, and updated architecture/README docs.
