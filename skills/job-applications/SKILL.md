---
name: job-applications
description: Prepare and submit job portal or ATS applications safely under the active Trust Profile, including zero-exposure Playwright portal login. Use when the user says "apply to 1", "log in to my Naukri account", asks about application status, or hits an ATS login/CAPTCHA wall.
---

# Job Applications & Secure Portal Login

1. When asked to log into a job portal (e.g., Naukri, LinkedIn, Instahyre, company career page), call `check_site_credentials(site)` first.
   - If `hasCredentials` is false, ask the user to add their credentials securely in **Dashboard -> Settings -> Website Login Vault** (never ask the user to type passwords in chat, and never claim you can retrieve passwords).
   - If `hasCredentials` is true, call `login_website(siteOrUrl, targetUrl?, taskId?)` so the trusted backend credential broker injects credentials directly into Playwright without exposing them.
   - Distinguish Sign in with Google (`google_oauth_required`) cleanly: connecting Gmail/Composio does not automatically sign into third-party websites; guide the user to complete Google sign-in via browser takeover.
2. Always prepare applications via `prepare_application` first (checking `PolicyGuard`, URL allowlist, daily caps, and tailored documents).
3. Under `guarded` mode, dry-run and request explicit `YES <code>` confirmation; never handle `YES <code>` manually in prompt text—the gateway processes confirmations deterministically.
4. If login or application encounters OTP, CAPTCHA, MFA, Passkey, or Google security approval (`additional_verification_required`), stop and let the user complete verification via takeover (`takeoverId`), never bypassing security controls.
5. Track outcomes accurately with `get_application_status` or `track_application`. Never report "submitted" when `mode` is `dry_run`.
