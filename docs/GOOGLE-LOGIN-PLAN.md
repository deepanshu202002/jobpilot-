# Universal Google Sign-In & Global Vault Architecture Plan

> **Phase 1 deliverable.** Every file path, symbol, and current behavior below was verified directly against the repository on **2026-12-21**.
> Note: Storing the user's Google account email & password in the encrypted local vault supersedes Decision #1 in [LOGIN-BROKER-PLAN.md](file:///e:/jobpilot/docs/LOGIN-BROKER-PLAN.md) and is strictly governed by the origin, process, consent-scope, and secret-redaction safeguards documented below.

---

## 1. Current State Inspection & Gap Analysis

### A. Encrypted Vault & Repository
- **Verified Implemented**:
  - [secrets.ts](file:///e:/jobpilot/packages/core/src/secrets.ts#L54-L188): `SecretsVault` (`AES-256-GCM`) backed by OS keychain (`keytar`), `JOBPILOT_MASTER_KEY`, or `0o600` `.master.key`; `redactSecrets()` scrubs values from payloads.
  - [credentials.repo.ts](file:///e:/jobpilot/packages/db/src/repositories/credentials.repo.ts#L71-L471): `CredentialsVaultRepository` (`site_credentials`, `encrypted_browser_sessions` tables) encrypts username & password, masks emails (`a***b@domain`), and restricts raw secret access to `withDecryptedCredential()`.
  - [mail.ts](file:///e:/jobpilot/apps/server/src/routes/mail.ts#L136-L240): `/api/credentials*` routes support save/update/delete/session-clear, passcode-gated + audited `POST /api/credentials/:siteKey/reveal`, and `POST /api/credentials/:siteKey/test`.
- **Gaps Identified**:
  1. [SettingsPage.tsx](file:///e:/jobpilot/apps/web/src/pages/SettingsPage.tsx#L1774-L2160) & [schemas.ts](file:///e:/jobpilot/packages/shared/src/schemas.ts#L1353-L1368) (`siteCredentialInputSchema`): every save currently requires a `loginUrl` (`z.string().url()`), `siteKey`, `label`, and `domain`. There is no dedicated **"Google account (used for Sign in with Google)"** global credential section without URL/site/domain inputs.
  2. Advanced site logins (`Other site logins (advanced)`) cannot omit `loginUrl` today, because `siteCredentialInputSchema` and `CredentialsVaultRepository.saveCredential()` reject missing/blank `loginUrl`.
  3. Agent chat has no dedicated `"forget my Google password"` deletion handler (plus confirmation/audit) and Settings lacks the exact Google account security notice and separate Google account status (`saved` / `not saved`, `lastUsedAt`, `lastLoginStatus`).

### B. Strategy Ladder & Unknown Career Portal Handling
- **Verified Implemented**:
  - [credential-broker.ts](file:///e:/jobpilot/packages/apply/src/credential-broker.ts#L75-L530): `WebsiteLoginBroker` handles saved password logins (`login`, `loginOnPage`, `submitVerificationCode`) and aborts non-matching `3xx` redirects.
  - [common.ts](file:///e:/jobpilot/packages/apply/src/appliers/common.ts#L28-L65): `resolveLoginWallIfPossible` gives up immediately whenever `checkCredentials(userId, job.url)` returns `null`.
  - [dry-run-engine.ts](file:///e:/jobpilot/packages/apply/src/dry-run-engine.ts#L96-L140): `ApplicationRunner.applyToJob` runs isolated `withIsolatedSessionPage` only when a `site_credentials` row matches `job.url`, otherwise falling back to `withPersistentPage` (`~/.jobpilot/browser-profile`).
- **Gaps Identified**:
  1. Unknown company career portals (domains not saved in `site_credentials`) never attempt `S1` (cookie/DOM account check), `S2` (generic `"Sign in with Google"` button / GIS iframe click + Google worker), or `S4` (portal account creation + Gmail verification).
  2. Missing heuristic Google button/GIS-iframe detector and optional A11y-tree-only login control classifier (where the LLM inspects only sanitized A11y structure to identify clickable login triggers without seeing any secrets, cookies, or page credentials).
  3. Missing dynamic portal host allowlist during login + apply (`job.url` origin + canonical ATS domains while blocking unrelated hosts and Google workspace apps), single-flight per-site lock, exponential backoff, lockout stops, and daily login/account-creation caps.
  4. `chrome`/persistent profile vs isolated session split prevents seamless cookie reuse across `S1` -> `S2` -> `S5` human takeover -> resume.

### C. Google Sign-In Worker, Consent Protection & Session Policy
- **Verified Implemented**:
  - [browser-manager.ts](file:///e:/jobpilot/packages/apply/src/browser-manager.ts#L43-L238): `BrowserManager` launches real installed Chrome/Edge via `chromium.launchPersistentContext` and plain non-automated Chrome via `openInteractiveLogin` on `this.userDataDir`.
  - [captcha-detector.ts](file:///e:/jobpilot/packages/apply/src/captcha-detector.ts#L1-L130): `detectSecurityWall` detects CAPTCHA, passkeys, OTP, MFA, `google_approval`, and extracts `promptNumber` via `extractGooglePromptNumber`.
- **Gaps Identified**:
  1. No `GoogleSignInWorker` exists yet to handle chooser account-tile click vs `accounts.google.com` email + encrypted password entry (strictly on exact `https://accounts.google.com` origin and strictly when started by backend apply/task/test flow), or popup / same-tab redirect / Google Identity Services (`gsi`) iframe flows.
  2. `"This browser or app may not be secure"`, account recovery screens, lockouts, and unrecognized challenges do not yet explicitly stop typing, record outcome on the Google vault entry (`lastLoginStatus`), inform the user in plain text, and switch cleanly to `S5` plain-Chrome takeover.
  3. No Google OAuth consent screen inspector yet to allow only basic identity scopes (name, email, profile picture / `openid`, `email`, `profile`) and block/escalate sensitive scopes (Gmail, Drive, Calendar, Contacts, etc.).
  4. `google_session_policy` setting does not yet exist in schema/preferences with `keep_session` default and gated switching to `sign_out_after_login` (clearing only Google cookies/storage after portal login succeeds).

### D. Safeguards, Allowlists, Trust Profile & Kill Switch
- **Verified Implemented**:
  - [policy-guard.ts](file:///e:/jobpilot/packages/core/src/policy-guard.ts#L86-L188): SSRF/private-IP blocking, LinkedIn `/jobs/*` restriction, and `evaluateTrustPolicy` (`guarded`, `balanced`, `full_auto_test`, paused kill-switch).
  - [guarded-browser-tools.ts](file:///e:/jobpilot/packages/apply/src/guarded-browser-tools.ts#L90-L263): skips `input[type="password"]` values and blocks `typeIntoElement` on password/OTP selectors.
  - [agent.ts](file:///e:/jobpilot/apps/server/src/routes/agent.ts#L636-L810): `POST /api/agent/otp-submit` (`human_decision` auth), `GET /api/agent/otp-pending`, `TakeoverManager` max-2 verification reminder pauses, and `readVerificationCodeFromGmail` in [verification-reader.ts](file:///e:/jobpilot/packages/mail/src/verification-reader.ts).
- **Gaps Identified**:
  1. `GuardedBrowserToolbox.collectSnapshotFromPage`, `clickElement`, and `typeIntoElement` are **not** yet hard-blocked on `accounts.google.com` or `mail.google.com` / `drive.google.com` / `calendar.google.com`. Generic agent page-reading tools must be completely blocked on `accounts.google.com` and Google Workspace hosts; only the trusted backend worker's narrow number extraction and chooser/consent actions operate there.
  2. Trust profile checks are not yet wired into first-time portal login approval (`guarded` asks before first login to a new portal and before S4 account creation) or login-flow abortion on kill switch (`"stop everything"`).
  3. Screenshot capture ([common.ts](file:///e:/jobpilot/packages/apply/src/appliers/common.ts#L164)) must explicitly skip or redact whenever password or OTP inputs are present (`skipScreenshotOnSensitiveInputs`).

---

## 2. Target Architecture & Safeguard Rules

### Strategy Ladder (`UniversalLoginBroker`, Stages `S1` -> `S5`)
| Stage | Name | Behavior |
|---|---|---|
| **S1** | **Existing Session** | Navigate to target portal/job URL in the persistent profile. Check logged-in DOM markers (`[data-testid*="user"]`, Sign Out/Logout button, user avatar/menu) and session auth cookies (never URL-only!). If logged in, proceed immediately. |
| **S2** | **Sign in with Google** | Locate Google SSO trigger deterministically (button/link text `"Sign in with Google"`, `"Continue with Google"`, `a[href*="google"]`, `[data-provider="google"]`, or `iframe[src^="https://accounts.google.com/gsi/"]`; optional sanitized A11y-only layout classifier fallback if ambiguous). Handle popup, same-tab redirect, and GIS iframe; hand off to **GoogleSignInWorker**. |
| **S3** | **Saved Site Login** | Look up per-portal credential in `site_credentials` ("Other site logins (advanced)"). Verify exact host match against saved domain/`allowedDomains`, fill username & password directly in backend worker, check outcome/challenges. |
| **S4** | **Create Portal Account** | When portal has no Google option and no saved credential: under `guarded`, request confirmation; under automatic profiles (within daily cap), generate unique crypto password, register with the user's Google email, read email code/link ONLY via narrow Gmail helper (`readVerificationCodeFromGmail` / `get_verification_link` filtered to expected domain & active flow), complete verification, and save new site credential to vault. |
| **S5** | **Human Takeover** | Launch real non-automated Chrome (`openInteractiveLogin`) on the dedicated persistent profile (coordinating Chrome lock cleanly), send plain-text iMessage instructions, wait via background task / logged-in polling or `"DONE"`, resume interrupted task **once**. |

### Origin & Isolation Guarantees (Non-Negotiable)
1. **Google Password Injection Lock**: Decrypt & fill the global Google password **only** when:
   - `page.url()` / target frame URL parses with exact `protocol === 'https:'` and exact `hostname === 'accounts.google.com'` (plus test-only flag for localhost mock `accounts.google.com` tests),
   - The popup or navigation was opened directly from a portal's Google SSO trigger or `Test sign-in` backend flow, and
   - Neither untrusted page content, emails, nor agent LLM calls triggered the login without backend task/apply/user authority.
2. **Portal Allowlist During Login/Apply**: Allow target job URL host + known ATS domains (`greenhouse.io`, `lever.co`, `ashbyhq.com`, `myworkdayjobs.com`, `workday.com`, `smartrecruiters.com`, `workable.com`, `icims.com`, `jobvite.com`, `bamboohr.com`, `recruitee.com`, `breezy.hr`, `wellfound.com`, `naukri.com`, `linkedin.com`, `instahyre.com`, `cutshort.io`), plus `accounts.google.com` strictly inside S2. Block `mail.google.com`, `drive.google.com`, `calendar.google.com`, `contacts.google.com`, private/loopback IPs (unless `allowLocalhostForTests`), and unexpected off-domain redirects.
3. **Consent Scope Protection**: Parse permission scopes shown on Google's consent step (`allow` / `continue` screen):
   - Auto-continue **only** if scopes are limited to basic sign-in identity (name, email address, language preference, profile picture).
   - If any sensitive scope appears (Gmail, Calendar, Drive, Contacts, Photos, etc.), stop immediately, send the user the exact list of requested permissions, and hand over to `S5` / gated approval.
4. **Zero Leakage & Secret Hygiene**:
   - Never capture screenshots while `input[type="password"]` or OTP inputs are visible/focused on `accounts.google.com` or portal forms.
   - Register all stored passwords & transient verification codes in `AuditLogger` / `redactSecrets`; never store TOTP seeds, backup codes, recovery questions, or SMS/auth OTPs.
   - Agent tools cannot read, export, list plaintext, or set passwords; password entry happens exclusively in local authenticated Dashboard UI, and removal supports both Dashboard button and gated/immediate chat `"forget my Google password"` with audit logging.

---

## 3. Phased Delivery Plan

1. **Phase 1 (Current)**: Codebase audit + update [LOGIN-BROKER-PLAN.md](file:///e:/jobpilot/docs/LOGIN-BROKER-PLAN.md) + write `docs/GOOGLE-LOGIN-PLAN.md` + update [PROGRESS.md](file:///e:/jobpilot/PROGRESS.md).
2. **Phase 2 — Vault Redesign (Global Google Login + Advanced Site Logins)**:
   - Schema/API/UI updates: reserved global `google_account` credential entry (Email, Password show/hide, `Save Encrypted Login`, `Test sign-in`, `Replace password`, `Remove password`, status line, and exact security notice; no URL/site/domain inputs), collapsed `"Other site logins (advanced)"` with optional `loginUrl` (lazy-derived on demand), UI tests & API tests.
3. **Phase 3 — Generic Login Detection & Strategy Ladder for Unknown Portals**:
   - Dynamic portal host + ATS allowlists, `S1`–`S5` orchestrator in `UniversalLoginBroker`, deterministic Google SSO detector + optional A11y-only classifier, single-flight site lock, daily attempt caps, backoff, lockout stops, and trust-profile gating (`guarded` vs automatic).
4. **Phase 4 — Google Sign-In Worker, Safeguards & Consent Scope Check**:
   - Headed real Chrome persistent profile flow (`GoogleSignInWorker`) without stealth/evasion, strict exact `https://accounts.google.com` origin + opener/frame validation, chooser vs email+password entry, `"browser may not be secure"` / CAPTCHA / passkey / `"verify it's you"` immediate stop + takeover fallback, consent scope filter, and agent tool blocking on `accounts.google.com` & Gmail web hosts.
5. **Phase 5 — 2FA Relay Extensions**:
   - Narrow prompt number-match relay, Gmail code reader (`accounts.google.com` / `google.com` sender check during active flow), SMS/authenticator deterministic chat routing via `human_decision` credential (single-use, never logged/stored), passkey/recovery takeover.
6. **Phase 6 — `S4` Account Creation, `google_session_policy`, Kill Switch & Password Removal**:
   - ATS account signup with strong crypto password + narrow Gmail verification code/link, `google_session_policy` (`keep_session` default, gated switch to `sign_out_after_login`), `"stop everything"` kill switch halting active/queued logins immediately, `"forget my Google password"` chat command + audit trail.
7. **Phase 7 — Comprehensive Test Suite, Real Portal Verification & Docs**:
   - Full mock Google/portal matrix (`S1`–`S5`, popup/redirect/GIS iframe, multi-account chooser, prompt number, email code, SMS code, passkey/"not secure"/CAPTCHA, consent basic vs extra scopes, mid-task expiry + single resume), security tests (origin mismatch, phishing mimic, zero leakage across logs/LLM/responses/screenshots), UI tests, real PC manual verification script & run report (marking anything not executed as untested).
