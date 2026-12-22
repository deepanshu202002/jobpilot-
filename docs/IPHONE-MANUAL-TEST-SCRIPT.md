# PC & iPhone End-to-End Manual Test Script

> Covers the live checks requiring your physical PC, Google/portal accounts, and iPhone iMessage client (beyond automated tests). The legacy confirmation-code flow (`YES <code>` / `[Approval Needed: ...]`) has been fully removed.

## 1. Local Startup & Browser Doctor (PC)

1. Verify build, dedicated Chrome isolation, and agent readiness:
   ```powershell
   pnpm build
   pnpm jobpilot doctor --browser
   pnpm jobpilot doctor --agent
   ```
   - Expected: `doctor --browser` passes path/Chrome-Sync guards (`<JOBPILOT_HOME>/browser-profile`), shows Chrome installed & lock free, and reports logged-in site status.
2. Start JobPilot backend (`http://127.0.0.1:4310`) and hardened MyPiAgent gateway (`mypi-gateway`) in separate terminals.

## 2. Settings -> Google Account & Site Vault (Dashboard PC)

1. Open `http://127.0.0.1:4310/settings`.
2. In **Google account (used for Sign in with Google)**:
   - Enter `Email` and `Password` (no URL/domain field needed), click **Save Encrypted Login**, verify status shows saved (password masked).
   - Click **Reveal** -> verify your dashboard passcode is required.
   - Click **Test sign-in** -> confirm automated Chrome runs cleanly and saves/verifies session status.
3. Expand **Other site logins (advanced)** -> verify optional Login URL and inline validation.

## 3. Search Profile & Natural Discovery (iPhone)

1. Open `http://127.0.0.1:4310/profile` and verify target roles, locations, `yearsOfExperience`, and thresholds (`Apply Threshold: 75`, `Review Threshold: 55`, `applyHoldSeconds: 15`).
2. Text: `Find new AI Engineer jobs posted today`
   - Expect read receipt, typing indicator, a varied warm acknowledgement if slow (never identical canned text), then **1–2 plain-text messages** (≤ 700 chars each, no markdown `**`, no raw 36-char UUIDs, no confirmation codes).
3. Reply naturally:
   - `details 1 and 2` -> concise plain-text detail cards with normalized title, company, location, friendly posted date, score + reasons, resume name, and direct link.
   - `what does Swiggy actually do?` -> separates JobPilot data from web facts with source URLs; verify a bare `yes` right after asks one short clarifying question instead of applying.

## 4. Natural Edit Loop, Approval & 15s Hold Window (iPhone)

1. Reply: `use the ML resume and make the summary shorter`
   - Expect a 1–2 sentence change summary + clickable `#tailored-preview` link on the dashboard + a short question asking if you want to go ahead.
2. Reply: `yes go for it` (when exactly one proposal is open)
   - Expect a natural read-back line stating job, company, resume, and hold window (`"Sending ... in 15s — say stop or hold on if you want me to wait."`).
3. Test cancellation during hold:
   - Start an apply, immediately reply `stop` or `hold on` -> expect clean cancel (`Nothing was submitted.`).
4. Let one run complete (or dry-run if Live Mode is off):
   - Expect one specific result message naming role, company, resume used, and confirmation/screenshot link.
5. Check Dashboard `http://127.0.0.1:4310/approvals` -> verify approvals queue still reflects decisions accurately.

## 5. Standing Instructions (Two-Message Rule) & Kill Switch (iPhone)

1. Text: `From now on apply to AI Engineer roles scoring 85+`
   - Expect a read-back showing scope, min score (floor `70`), daily cap (max `20/day`), and duration (max `30 days`), asking for a clear yes in your **next, separate message**.
   - Check `http://127.0.0.1:4310/permissions` -> verify status is `pending_confirmation` (NOT active yet).
2. Reply: `yes go ahead`
   - Expect activation and check Permissions page -> both evidence message IDs (`msg1` / `msg2`) are visible.
3. Text: `stop doing that` -> expect immediate revocation with zero confirmation.
4. Text: `stop everything` -> expect immediate halt/pause with zero confirmation.
5. Text from an unapproved phone number -> expect **0 replies, 0 read receipts, 0 typing events**, and `stranger_ignored` in gateway logs.

## 6. 2FA / Login Takeover & Cleanup (PC + iPhone)

1. On a Google number-match prompt, expect `Google is asking you to confirm a sign-in. Tap <NN> on your phone.` -> tap number -> login resumes.
2. On `"This browser may not be secure"` / CAPTCHA, expect automation to stop typing and offer plain Chrome takeover on `<JOBPILOT_HOME>/browser-profile`.
3. Verify `"forget my Google password"` removes the encrypted Google credential cleanly.
