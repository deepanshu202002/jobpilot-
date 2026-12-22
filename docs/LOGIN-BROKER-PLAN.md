# Universal Login Broker Architecture & Phase Plan

> **Phase 1 deliverable.** All findings below are verified against the existing JobPilot codebase and live Playwright inspection of the target login pages on **2026-12-21**.

---

## 1. Existing Codebase Inventory & Integration Points

| Subsystem | Existing File & Symbols | Current Behavior | Changes Planned (Phases 2–7) |
|---|---|---|---|
| **Browser Profile & Lock** | [browser-manager.ts](file:///e:/jobpilot/packages/apply/src/browser-manager.ts#L43-L238) (`BrowserManager`) | Serializes `launchPersistentContext(userDataDir)` via `lockQueue`; `openInteractiveLogin(url)` spawns non-automated Chrome on the same `userDataDir` (throws lock error if Chrome stays open while Playwright launches); `withIsolatedSessionPage` handles encrypted `storageState`. | Expose explicit profile-lock state detection, clean shutdown/handback of plain Chrome handle in Phase 3, and encrypted backup/cleanup of session artifacts. |
| **Security & Challenge Detection** | [captcha-detector.ts](file:///e:/jobpilot/packages/apply/src/captcha-detector.ts#L1-L108) (`detectSecurityWall`) | Detects `'captcha' \| 'otp' \| 'mfa' \| 'passkey' \| 'google_approval' \| 'login' \| 'none'`; checks reCAPTCHA/hCaptcha/Turnstile iframes, OTP inputs, password inputs, and Google Sign-In options. | Extend with Cloudflare Turnstile / Akamai Access Denied / account-restriction / SMS vs Email verification classification and logged-in vs guest marker probes. |
| **Vault & Secret Redaction** | [secrets.ts](file:///e:/jobpilot/packages/core/src/secrets.ts#L54-L188) (`SecretsVault`, `redactSecrets`), [audit.ts](file:///e:/jobpilot/packages/core/src/audit.ts#L21-L46) (`AuditLogger`) | `SecretsVault` provides AES-256-GCM via OS keychain (`keytar`), `JOBPILOT_MASTER_KEY`, or `0o600` `.master.key`. `AuditLogger` redacts registered secrets and sensitive keys (`password`, `otp`, `cookie`, `credential`, etc.). | Reuse `SecretsVault` + `AuditLogger`; add typed entries (`site_credential`, `session_ref`), `rotationDate`, passcode-gated reveal/copy in local dashboard only, and OTP code redaction. |
| **Credentials DB & Repo** | [schema.ts](file:///e:/jobpilot/packages/db/src/schema.ts#L632-L674), [credentials.repo.ts](file:///e:/jobpilot/packages/db/src/repositories/credentials.repo.ts) | `site_credentials` + `encrypted_browser_sessions` tables (`v14`), `CredentialsVaultRepository` (`saveCredential`, `withDecryptedCredential`, `saveSessionState`, `loadValidSessionState`, `clearSessionState`). | Add `entryType`, `rotatedAt`, strict exact-origin/frame policy fields, test-login verification timestamps, and encrypted vault backup support in Phase 5. |
| **Existing Login Broker** | [credential-broker.ts](file:///e:/jobpilot/packages/apply/src/credential-broker.ts) (`WebsiteLoginBroker`) | Implements single-shot `login()` / `loginOnPage()` with domain allowlist + 3xx redirect abort, invalid-cred detection, Google-only distinction, and OTP/CAPTCHA pause. | Generalize into **Universal Strategy Ladder** (`S1` Reuse Session -> `S2` Google SSO -> `S3` Site Credential / Account Creation -> `S4` Human Takeover), single active login lock per site, health checks, and `google_session_policy`. |
| **Connections & Takeover** | [connections-manager.ts](file:///e:/jobpilot/apps/server/src/connections-manager.ts), [takeover-manager.ts](file:///e:/jobpilot/apps/server/src/takeover-manager.ts) | Tracks `account_connections` statuses (`not_connected`, `pending`, `connected`, `expired`, `needs_attention`), `takeover_sessions`, `launchHumanBrowser()`, and task resume (`resumeWaitingTasks`). | Wire `S4` auto-polling of logged-in markers, profile-lock handling before Playwright resumes, deterministic OTP routing in chat, and mid-task auto-resume exactly once. |
| **Policy Guard & Pacing** | [policy-guard.ts](file:///e:/jobpilot/packages/core/src/policy-guard.ts#L76-L200), [pacing.ts](file:///e:/jobpilot/packages/sources/src/browser/pacing.ts) | SSRF checks, per-site URL allowlists, job-only path rules (`/jobs/*` for LinkedIn), pacing floors, and Trust Profile gating (`evaluateTrustPolicy`). | Enforce `accounts.google.com` temporary-only allowlist during S2/S4, hard-block `mail.google.com` / Drive / Google workspace in browser tools, and gate `google_session_policy` changes & account creation. |
| **Guarded Browser Tools** | [guarded-browser-tools.ts](file:///e:/jobpilot/packages/apply/src/guarded-browser-tools.ts) (`GuardedBrowserToolbox`) | DOM/A11y snapshot extraction (`collectSnapshotFromPage` skips `type="password"` values) and blocks `typeIntoElement` on passwords/OTPs. | Hard-disable `browser_inspect` / generic DOM read & click tools when active page host is `accounts.google.com` except the narrow S2 account-tile selector click inside the worker. |
| **Gmail Integration** | [gmail-client.ts](file:///e:/jobpilot/packages/mail/src/gmail-client.ts), [composio.ts](file:///e:/jobpilot/packages/plugins/src/composio.ts) (`ComposioGoogleBridge`) | Supports Gmail App Password, Direct Google OAuth2, and Composio managed OAuth (`fetchRecentMessages`, `createDraft`, `sendEmail`). | Add narrow Gmail verification helpers (`get_verification_code`, `get_verification_link`) restricted strictly to expected sender domain during an active portal login/signup flow (Phases 5–6). |
| **Agent Tools & Gateway** | [jobpilot-tools.ts](file:///e:/jobpilot/packages/mypi-gateway/src/jobpilot-tools.ts), [gateway.ts](file:///e:/jobpilot/packages/mypi-gateway/src/gateway.ts) | Exposes `check_site_credentials`, `login_website`, `connect_account`, `request_takeover`; deterministic `YES <code>` confirmation parsing in `HardenedGatewayRuntime`. | Generalize to `ensure_logged_in(site)`, `list_site_connections`, deterministic one-time SMS/auth code reply capture in gateway (used once, never logged/stored), and plain-text status updates. |
| **Web Dashboard** | [App.tsx](file:///e:/jobpilot/apps/web/src/App.tsx), [AppShell.tsx](file:///e:/jobpilot/apps/web/src/components/AppShell.tsx), [SettingsPage.tsx](file:///e:/jobpilot/apps/web/src/pages/SettingsPage.tsx#L1718-L1911) | Vault card currently embedded deep inside `/settings`; sidebar has no dedicated `/connections` route. | Add dedicated **Connections** view (`/connections`) with per-site status, strategy, `Connect` / `Re-login` / `Check now` / `Disconnect`, `google_session_policy` toggle, passcode-gated reveal/copy, and login audit log. |

---

## 2. Live Login Page Findings (Verified 2026-12-21)

All targets were inspected read-only with Playwright (`channel: 'chrome'` headless & headed) against live production URLs. **No credentials or site actions were submitted.**

| Portal | URL Tested & Status | Bot / Render Findings | Observed Input & Submit Selectors | Observed Social SSO & Verification |
|---|---|---|---|---|
| **Naukri** | `https://www.naukri.com/nlogin/login`<br>Headless: `403 Access Denied` (Akamai)<br>Headed Chrome: `200 OK` | Akamai Edgesuite blocks headless Chromium on direct `/nlogin/login`; headed Chrome loads full form. Page has 3 top search `input[type="text"]` inputs *before* `#usernameField`. | Email/User: `input#usernameField[type="text"][placeholder="Enter Email ID / Username"]` (`name` is `null`)<br>Password: `input#passwordField[type="password"][placeholder="Enter Password"]` (`name` is `null`)<br>Submit: `button[type="submit"]:has-text("Login")` (`button.blue-btn`) | Google SSO: **`a.socialbtn.google`** (`Sign in with Google`, `href=null` — JS click popup/redirect)<br>Alt Login: `button.otpButton:has-text("Use OTP to Login")`<br>Register: `/registration/createAccount` |
| **LinkedIn** | `https://www.linkedin.com/login` -> `/login/`<br>Headless: `200 OK` | React SSR with **random generated DOM `id`s** (`_R_3kuutrh79phikuj96_`, `_R_deutrh79phikuj96_`) and **no `name` attributes**. | Email/Phone: `input[type="email"][autocomplete~="username"]`<br>Password: `input[type="password"][autocomplete="current-password"]`<br>Remember: `input[type="checkbox"][aria-label="Keep me signed in"]`<br>Submit: **`button:has-text("Sign in")`** (`type="button"`, not `type="submit"`) | Google SSO: **Google Identity Services (GIS) iframe** (`iframe[src^="https://accounts.google.com/gsi/button"][title="Sign in with Google Button"]`), plus Microsoft & Apple buttons.<br>Captcha: `iframe[src*="recaptcha/enterprise/anchor"]` |
| **Instahyre** | `https://www.instahyre.com/login/`<br>Headless: `403` (Cloudflare Turnstile)<br>Headed Chrome: `200 OK` | Headless hits Cloudflare Turnstile (`input[name="cf-turnstile-response"]`); headed Chrome renders Django/Angular form cleanly. | CSRF: `input[name="csrfmiddlewaretoken"]`<br>Email: **`input#email[name="email"][type="text"]`** (`type="text"`, not `type="email"`)<br>Password: `input#password[name="password"][type="password"]`<br>Submit: `button[type="submit"]:has-text("Log in")` (`.btn-filled.success.btn-xl`) | Google SSO: **`a.social-button.google[href*="/login/google-oauth2/"]`** (full-page redirect)<br>LinkedIn SSO: `a.social-button.linkedin[href*="/login/linkedin-oauth2/"]` |
| **Cutshort** | `https://cutshort.io/login` -> **`404 Error`!**<br>`https://cutshort.io/` -> `200 OK` | **Previous `/login` URL is invalid (404).** Candidate login is a modal on `https://cutshort.io/` opened via `button:has-text("Candidate login")`. May serve hidden `cf-turnstile-response` check on headless. | **No email+password login form exists.** Modal presents social SSO & Phone OTP only. | Google SSO: **`button:has-text("Signup or login with Google")`**<br>OTP: `button:has-text("Login using phone")` |
| **Wellfound** | `https://wellfound.com/login`<br>Headless: `200 OK` | Rails auth form with CSRF `authenticity_token`. | Email: `input#user_email[name="username"][type="email"]`<br>Password: `input#user_password[name="password"][type="password"]`<br>Submit: `input[type="submit"][name="commit"].auth-btn--primary` | Google SSO: **`a.auth-google[href*="/auth/google_oauth2"]`** (`Continue with Google`) and `button.auth-btn:has-text("Continue with Google")` |
| **MyGreenhouse** (Candidate ATS) | `https://my.greenhouse.io/users/sign_in`<br>Headless: `200 OK` | Passwordless OTP + Social SSO candidate portal (separate from employer `app.greenhouse.io`). | Email: `input#email-address[type="email"]` + `button[type="submit"]:has-text("Send security code")` (triggers email verification code!) | Social: `button.social-login__button:has-text("Google")`, `"Apple"`, `"LinkedIn"` |
| **Workday** (Sample ATS) | `https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite` (`.../login`)<br>Headed Chrome: `200 OK` | GWT SPA shell loads asynchronously; must wait for `[data-automation-id]` hydration before reading form. | Entry trigger: `button[data-automation-id="utilityButtonSignIn"]` ("Sign In") -> modal shows `button[data-automation-id="SignInWithEmailButton"]` ("Sign in with email"), revealing email/password/create-account `[data-automation-id]` fields. | Social: `button[data-automation-id="GoogleSignInButton"]` ("Sign in with Google"), `button[data-automation-id="LinkedInSignInButton"]` |

### Key Takeaways From Live Inspection
1. **Cutshort `/login` bug:** Existing `PORTAL_LOGIN_URLS.cuttshort = 'https://cutshort.io/login'` hits 404. Must update to `https://cutshort.io/` + click `button:has-text("Candidate login")` (`S2` Google SSO / `S4` Phone OTP).
2. **Naukri & Instahyre Akamai/Cloudflare sensitivity:** Both portals challenge bare headless Chromium on login pages (`403 Access Denied` / `cf-turnstile-response`), while headed system Chrome loads `200 OK`. Site profiles must configure `preferHeadedForLogin: true` and treat Akamai/Cloudflare challenge screens strictly as security stops -> **S4 Human Takeover** (never bypass/evade).
3. **LinkedIn dynamic IDs & GIS iframe:** Cannot depend on `#username` or `name="session_key"`; must use `input[type="email"][autocomplete~="username"]`, `input[type="password"][autocomplete="current-password"]`, `button:has-text("Sign in")`, and support clicking Google's GIS iframe (`iframe[src^="https://accounts.google.com/gsi/button"]`) cleanly in S2.
4. **MyGreenhouse uses email codes instead of passwords:** Candidate portals using email one-time codes benefit directly from Phase 6's narrow `get_verification_code` Gmail API helper rather than password storage.

---

## 3. Security Architecture & Design Decisions

### Core Invariants (Updated 2026-12-21 — See `docs/GOOGLE-LOGIN-PLAN.md`)
1. **Global Google Credential With Strict Origin & Worker Isolation *(Supersedes earlier "No Stored Google Passwords" rule)*:**
   Previously, Decision #1 prohibited storing the user's Google password or typing on `accounts.google.com`. The user has explicitly decided to store a global Google email and password in JobPilot's encrypted local vault so JobPilot can sign into any company career portal offering **"Sign in with Google"** automatically, escalating to human action only when security requires it. The following mandatory safeguards remain enforced:
   - The Google email and password are stored encrypted at rest via `SecretsVault` (`AES-256-GCM` + OS keychain master key), entered only in the local Dashboard Vault form (never through chat), and deleted cleanly on `Remove password` / `"forget my Google password"`.
   - Passwords and cookies **never** enter LLM prompts, tool responses, logs, error messages, or screenshots.
   - Credential injection runs **only** inside the backend `GoogleSignInWorker` (launched with the user's real installed headed Chrome on the dedicated persistent profile, without stealth/evasion) and **only** when the verified origin is strictly `https://accounts.google.com` during an authorized backend apply, task, or `Test sign-in` flow.
   - On `"this browser or app may not be secure"`, CAPTCHA, passkey, recovery screens, or extra non-identity OAuth consent scopes (Gmail/Drive/Calendar/Contacts), the worker immediately stops typing, logs the outcome in vault status, alerts the user in plain text, and hands off to plain-Chrome Human Takeover.
   - Default `google_session_policy` is `keep_session` (reduces repeat logins and password entry); `sign_out_after_login` remains available via gated settings change to clear only Google cookies/storage after portal login succeeds.
2. **No Evasion / No CAPTCHA Solving:**
   No stealth plugins, fingerprint/UA spoofing, proxy rotation, or automated CAPTCHA solvers. On Akamai 403, Cloudflare Turnstile, reCAPTCHA, OTP, MFA, passkey, or account restriction notices, immediately halt automated steps, record status `needs_attention`, and request human takeover.
3. **Browser Tool Isolation on Google Domains:**
   - `accounts.google.com` is placed on the browser allowlist **only** for the duration of an active `S2`/`S4` login flow.
   - `mail.google.com`, `drive.google.com`, `calendar.google.com`, etc. remain permanently blocked in `PolicyGuard` for browser automation (Gmail & Calendar access stays strictly API-only).
   - Generic agent DOM snapshot/click tools (`browser_inspect`) refuse `accounts.google.com` pages so raw Google page content never enters LLM context.
4. **Zero Secret Exposure:**
   - Passwords, decrypted cookies, and verification codes/links never enter LLM prompts, tool responses, iMessage chats, audit logs, error stacks, or screenshots.
   - Agent tools (`ensure_logged_in`, `list_site_connections`) receive only status enums, site keys, timestamps, and masked metadata.
   - Revealing/copying a saved credential password in the local dashboard requires passcode session authentication + an explicit `credential.revealed` audit entry.
5. **Anti-Phishing Exact Origin Verification:**
   Before injecting any credential or OTP code:
   - Verify exact origin match (`scheme` + `host` + allowed path prefix) against the static site profile (which page content cannot modify).
   - Verify the input sits in the main frame or an explicitly allowlisted frame origin (`frame.url()`).
   - Track every HTTP `3xx` redirect & client navigation (`frame.url()`) and abort immediately with an alert if any hop leaves allowed domains.

### Architecture Alignment & Deviations Note
Before this roadmap, JobPilot added an initial `WebsiteLoginBroker` (`packages/apply/src/credential-broker.ts`) that ran on an isolated ephemeral `withIsolatedSessionPage` context for password-only logins (`site_credentials` + `encrypted_browser_sessions`). Under this Universal Login Broker:
- We **preserve** `SecretsVault`, `site_credentials`, `BrowserManager.openInteractiveLogin`, `AccountConnectionManager`, and `TakeoverManager`.
- We **generalize** `WebsiteLoginBroker` into the **5-step Strategy Ladder (`S1` -> `S5`, detailed in `docs/GOOGLE-LOGIN-PLAN.md`)** supporting both shipped profiles and arbitrary unknown company career portals:
  - `S1` (Session Reuse): uses the persistent profile to verify logged-in DOM/cookie markers without unnecessary logins.
  - `S2` (Google SSO + Worker): locates `"Sign in with Google"` (popup, redirect, GIS iframe) and delegates to `GoogleSignInWorker` (chooser click or strict `https://accounts.google.com` vaulted login, consent scope guard, and `google_session_policy` defaulting to `keep_session`).
  - `S3` (Saved Site Login): uses optional per-portal credentials from `"Other site logins (advanced)"` in the AES-256-GCM vault.
  - `S4` (Portal Account Creation): creates unique per-portal credentials (guarded confirmation under guarded mode, capped under automatic profiles) and retrieves email verification codes/links strictly via narrow Gmail tools.
  - `S5` (Human Takeover): launches plain Chrome via `openInteractiveLogin`, handles Chrome profile locks cleanly, polls logged-in markers or `"DONE"` reply, and resumes the interrupted task once.

---

## 4. Declarative Site Profile Model & Strategy Ladder

Each portal profile (`packages/apply/src/login/profiles/*.ts`) defines pure configuration:
- `id`, `displayName`, `allowedDomains`, `allowedOrigins`, `loginUrl`, `preferHeadedForLogin`
- `strategyOrder`: e.g. `['S1', 'S2', 'S3', 'S4']` (for Cutshort: `['S1', 'S2', 'S4']` since no password form exists; for Wellfound/Instahyre: `['S1', 'S2', 'S3', 'S4']`; for Workday ATS: `['S1', 'S3', 'S2', 'S4']`)
- `loggedInMarkers`: deterministic DOM selector(s) + required cookie names (never URL-only heuristics!)
- `sso`: variant (`redirect` | `popup` | `gis_iframe`), button selectors, iframe selector if GIS
- `credentialForm`: email/username selectors, password selectors, submit button selectors, frame origin rules
- `accountCreation`: optional `createAccountTrigger`, email/password/confirm fields, verification type (`email_code` | `email_link`)
- `challengeIndicators`: Turnstile/reCAPTCHA/Akamai/lockout selectors & text patterns
- `healthCheckIntervalMs`, `dailyLoginCap`, `cooldownMinutes`

### Session Health, Concurrency & Google Session Policy
- **In-flight single-flight lock:** `Map<siteKey, Promise<EnsureLoginResult>>` guarantees at most one active login flow per site; duplicate triggers attach to or return the running flow's status cleanly.
- **Health checks:** Low-frequency checks mark `not_connected`, `pending`, `connected`, `expired`, or `needs_attention` with `lastVerifiedAt` and daily attempt counters + exponential backoff on failures.
- **Google Session Policy (`google_session_policy`):** Stored in settings/preferences (`sign_out_after_login` default; `keep` optional, gated by backend confirmation code). Under `sign_out_after_login`, right after `S2` establishes the target site's own cookies/session, the broker clears `accounts.google.com` / `.google.com` auth cookies and Google origin storage (`localStorage`/`indexedDB`/cookies) from the profile and verifies the site stays logged in.

---

## 5. Phased Delivery Plan

- **Phase 1 (Current):** Codebase audit + live login page inspection (7 sites) + `docs/LOGIN-BROKER-PLAN.md` + `PROGRESS.md`.
- **Phase 2:** Site profile Zod schema + shipped configs (`naukri`, `linkedin`, `instahyre`, `cuttshort`, `wellfound`, `generic-ats`), `S1` logged-in detection (DOM + cookie markers), health checks, single-flight login lock, daily attempt caps, and connection status model.
- **Phase 3:** `S4` Human Takeover using plain Chrome (`openInteractiveLogin`), Chromium singleton profile lock lifecycle & user recovery messages, background polling of logged-in markers + `"done"` reply resume.
- **Phase 4:** `S2` Google SSO engine (popup, redirect, GIS iframe) + strict `accounts.google.com` domain scoping (no typing, no agent reading/clicking) + `google_session_policy` (`sign_out_after_login` cleanup vs `keep` gated switch) + comprehensive mock SSO tests.
- **Phase 5:** Vault upgrade (typed `site_credential` / `session_ref`, rotation metadata, passcode-gated dashboard copy/reveal with audit log, encrypted backup export, `"test login"`), strict `S3` exact-origin + frame anti-phishing checks, and deterministic one-time SMS/authenticator OTP chat flow (max 2 reminders, never logged/stored).
- **Phase 6:** ATS Account Creation in `S3` (unique strong per-site password generation, guarded approval vs trusted-profile daily cap) + narrow Gmail API tools (`get_verification_code`, `get_verification_link` scoped strictly to expected sender domain during active flow).
- **Phase 7:** Full mid-task expiration recovery & exactly-once task resumption, dedicated `/connections` Dashboard UI + `ensure_logged_in` iMessage chat tools/skills, full E2E mock + security tests, docs, and PC manual verification checklist.
