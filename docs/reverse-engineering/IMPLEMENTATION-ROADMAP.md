# Implementation Roadmap: 12 Phases & Trust Profiles

> **Status:** Design & planning phase complete. **Awaiting explicit user approval before modifying runtime code.**

---

## Trust & Confirmation Profiles Architecture

Every gated or high-impact capability runs under an active configurable **Trust Profile** stored in Settings (UI + `.env` defaults, never alterable by untrusted web/email text):

| Action Category | `guarded` (Safe Default) | `balanced` | `full_auto_test` (Opt-in Testing/Explicit User Enablement) |
|---|---|---|---|
| **Job discovery, JD extraction, matching, company research, read calendar/mail** | Auto | Auto | Auto |
| **Save job, skip job, mark preference memory, update digest filters** | Auto (with Undo read-back) | Auto | Auto |
| **Tailor resume / cover letter / create Gmail draft** | Auto on request; summary sent | Auto on request | Auto |
| **High-fit ATS Portal Apply** | Dry-run + `YES <code>` approval required | Auto if verified ATS AND score >= threshold AND `liveMode=true` AND daily cap allows; else ask | Auto within daily hard caps (never bypasses CAPTCHA/OTP/payment) |
| **Outreach Email Send** | `YES <code>` exact-hash approval required | Ask for `generic_info`/`personal`; allow verified `application_inbox` if opted in (domain cooldown enforced) | Auto up to daily cap |
| **Calendar event create/update** | Ask via `YES <code>` | Auto for interview prep holds; ask for external invites | Auto within active hours |
| **Account auth / CAPTCHA / OTP / 2FA / Unknown portal submit** | Always Human Takeover (`never` auto) | Always Human Takeover (`never` auto) | Always Human Takeover (`never` auto) |
| **Confirmed CV Facts (`profile_facts`) / Live Settings / Delete** | Always Human Confirmation | Always Human Confirmation | Always Human Confirmation |

---

## 12 Testable Implementation Phases

### Phase 1: Agent Loop, Durable Task Resume & Budget Controls
- **Scope:** Extend `packages/mypi-gateway` & `apps/server` (`agent_tasks`) with multi-step task checkpointing (`step_index`, `cursor`, `blocked_reason`), wall-clock timeout, tool-call & token budget tracking, and clean mid-task stop/resume reports.
- **Tests:** Task resume after simulated gateway restart; budget exhaustion returns partial progress + remaining steps.

### Phase 2: Account Connection Manager (`packages/core` / `packages/mail` / `apps/server`)
- **Scope:** Build `AccountConnectionManager` behind a unified `Connector` interface covering Direct Google OAuth (`gmail` + `calendar` scopes), Browser Profiles (`linkedin`, `naukri`, `cuttshort`, `instahyre`, `wellfound`), and optional `ComposioConnector`. Persist connection states (`not_connected`, `pending`, `connected`, `expired`, `needs_attention`) + task-resume listeners.
- **Tests:** State transitions, expired-token refresh failure detection, revoke/disconnect cleanup, task auto-resume callback on OAuth completion.

### Phase 3: Persistent Browser Tooling (DOM + A11y Tree + URL Allowlist)
- **Scope:** Add guarded interactive browser tools atop `BrowserManager` + `PolicyGuard` (`browse_open`, `browse_snapshot_a11y`, `browse_click`, `browse_type`, `browse_screenshot`) respecting SSRF, non-job path blocks, and `PACING_HARD_FLOORS`.
- **Tests:** Blocked URL paths fail in `PolicyGuard`; snapshot extracts structured interactive refs cleanly; Playwright stub integration passes.

### Phase 4: Async Human Takeover & Continuation Flow
- **Scope:** Implement `TakeoverManager` + `takeover_sessions` table + iMessage/Dashboard takeover cards + non-blocking session watcher (`openInteractiveLogin` + lightweight session check) that pauses the interrupted `agent_task` on `captcha` / `otp` / `login` and resumes automatically once connected.
- **Tests:** Mock `detectSecurityWall -> takeover -> resumed task` lifecycle; proves zero credential storage and no auto-CAPTCHA bypass.

### Phase 5: Curated Preference & Episode Memory (`packages/db`, `packages/rag`, `packages/mypi-gateway`)
- **Scope:** Add additive `agent_memory` / Markdown workspace layer (`preferences`, `outreach_learnings`, `task_episodes`) injected concisely into MyPiAgent turns while enforcing hard isolation from user-confirmed `profile_facts`.
- **Tests:** Untrusted JD/email injection cannot write to `profile_facts`; preference updates reflect in subsequent turns; token-budgeted digest truncation verified.

### Phase 6: Dynamic On-Demand `SKILL.md` Loader
- **Scope:** Port Open Instinct's catalog + `load_skill` tool pattern into `packages/mypi-gateway` & `skills/`: compact `<available_skills>` XML index in system prompt + 12 modular skills (`job-discovery`, `resume-tailoring`, `job-applications`, `gmail-management`, `email-analysis`, `daily-briefings`, `calendar-management`, `reminders`, `company-research`, `outreach`, `follow-up`, `imessage-style`).
- **Tests:** Prompt size shrinks dramatically vs full monolith; `load_skill` rejects symlink escapes / unknown skill names.

### Phase 7: Proactive Scheduler & Notification Integration
- **Scope:** Persist dynamic `scheduled_agent_tasks` (cron + TZ + one-shot reminders) in SQLite, add agent schedule tools (`create_reminder`, `list_schedules`, `cancel_schedule`), wire quiet-hours + `NotificationPoller` batching for morning briefings, interview alerts, and stalled-task nudges.
- **Tests:** Timezone cron calculation, quiet-hours deferral, one-shot auto-disable, idempotent firing under duplicate ticks.

### Phase 8: Iterative Multi-Hop Web & Career Research
- **Scope:** Upgrade `HybridSearchService` into a bounded multi-step research workflow (decompose goal -> query -> SSRF-safe fetch -> extract -> cross-check contradictions -> save company dossier / career ATS URLs -> browser fallback for JS pages), preserving PII stripping and `<untrusted>` wrapping.
- **Tests:** Multi-hop career page + ATS detection scenario; PII scrub proof; SSRF redirect blocking proof.

### Phase 9: High-Recall Discovery & Strict Rubric Matching Polish
- **Scope:** Ensure every MyPiAgent discovery/match tool wires cleanly through the existing 2-stage pipeline (`QueryPlanner` + `retrieveCandidateJobs` + `extractJobRequirements` + `evaluateHardGates` + `JobScorer` + `buildAndPersistRunDigest`), adding clean explanations for borderline/discovery-band candidates.
- **Tests:** Verify zero regression on existing `packages/matching`, `packages/sources`, and digest tests.

### Phase 10: Trust Profiles & Deterministic Confirmation Alignment
- **Scope:** Implement `trustProfile` (`guarded` / `balanced` / `full_auto_test`) setting enforced inside `PolicyGuard` & `apps/server/src/routes/agent.ts`, keeping `YES <code>` deterministic code confirmation for any action above the active profile's auto boundary.
- **Tests:** Policy matrix tests verifying every profile x action combination + replay/expiry resistance on `YES <code>`.

### Phase 11: Unified Gmail Triage, Google Calendar & Follow-Up Automation
- **Scope:** Expand `GmailClient` for general inbox triage classification (interview invites, recruiter replies, deadlines, unsubscribe candidates) + add Google Calendar API client (`freebusy`, event list, interview reminders, opt-in event creation).
- **Tests:** Mocked Gmail/Calendar API integration tests; email prompt-injection containment (instructions inside emails cannot invoke send/apply tools).

### Phase 12: Autonomy Evals (`evals/autonomy/`) & End-to-End Verification
- **Scope:** Implement `jobpilot eval autonomy` harness with 25+ mocked scenarios covering L1–L4 autonomy, report real pass/fail/policy/grounding metrics, verify full workspace build + full test suite.
- **Tests:** All 25+ autonomy eval scenarios pass at target criteria with 0 policy violations and 0 unsupported claims.
