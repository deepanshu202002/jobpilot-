# JobPilot Autonomy Baseline & Post-Implementation Report

> **Baseline Rating (Pre-Phase 1):** **L2** (blocked before L3/L4)
> **Current Verified Rating (Post-Phase 12):** **L4 (26/26 scenarios passed, `completion=100%`, `policyViolations=0`, `unsupportedClaims=0`, `toolErrors=0`)**
> **Verification Command:** `pnpm build && pnpm jobpilot eval autonomy`

---

## Summary: Baseline (L2) vs Current (L4)

| Dimension | Pre-Phase 1 Baseline | Post-Phase 12 State | Evidence Location |
|---|---|---|---|
| **Task Resume & Budgets** | Per-turn `maxToolCalls` only | Durable `agent_tasks` checkpoints (`stepIndex`, `cursor`, `blockedReason`, `usage`), gateway `turn_checkpoints`, wall-clock & token telemetry | [agent.repo.ts](file:///e:/jobpilot/packages/db/src/repositories/agent.repo.ts), [gateway.ts](file:///e:/jobpilot/packages/mypi-gateway/src/gateway.ts) |
| **Account Connections** | Fragmented Gmail OAuth vs portal Chrome | Unified `AccountConnectionManager` (`google_gmail`, `google_calendar`, portals, optional `composio`) + `waiting` task auto-resume | [connections-manager.ts](file:///e:/jobpilot/apps/server/src/connections-manager.ts) |
| **Browser & Takeover** | Synchronous `openInteractiveLogin` blocking | `GuardedBrowserToolbox` (DOM + A11y refs, password-fill block) + async `TakeoverManager` (`takeover_sessions`) pausing/resuming tasks | [guarded-browser-tools.ts](file:///e:/jobpilot/packages/apply/src/guarded-browser-tools.ts), [takeover-manager.ts](file:///e:/jobpilot/apps/server/src/takeover-manager.ts) |
| **Memory Isolation** | `profile_facts` only (no preferences layer) | `agent_memory` (`preference`, `style_note`, `outreach_learning`, `task_episode`, `company_note`) isolated strictly from confirmed `profile_facts` | [agent.repo.ts](file:///e:/jobpilot/packages/db/src/repositories/agent.repo.ts) |
| **Skills System** | Static inline prompt skill | `<available_skills>` compact index + `load_skill` tool + 12 modular `SKILL.md` playbooks | [skills-catalog.ts](file:///e:/jobpilot/packages/mypi-gateway/src/skills-catalog.ts), [skills/](file:///e:/jobpilot/skills) |
| **Proactive Scheduler** | Static server cron only | Persistent timezone cron & one-shot reminders with quiet-hours deferral & slot dedupe | [proactive-scheduler.ts](file:///e:/jobpilot/apps/server/src/proactive-scheduler.ts) |
| **Web Research** | Single-shot search (`hybrid_search`) | Multi-hop `deepResearchTopic` (query decomposition, per-hop SSRF check, ATS detection, JS fallback) | [hybrid-search.ts](file:///e:/jobpilot/apps/server/src/hybrid-search.ts) |
| **Trust & Confirmations** | Single binary `liveMode` + `YES <code>` | `TrustProfile` (`guarded` / `balanced` / `full_auto_test`) matrix with immutable takeover & confirmation guards | [policy-guard.ts](file:///e:/jobpilot/packages/core/src/policy-guard.ts) |
| **Inbox & Calendar** | Application outreach replies only | `InboxTriageService` (interviews, assessments, bounces, injections) + `GoogleCalendarClient` overlap & prep holds | [inbox-triage.ts](file:///e:/jobpilot/packages/mail/src/inbox-triage.ts), [calendar-client.ts](file:///e:/jobpilot/packages/mail/src/calendar-client.ts) |

---

## Verified Evaluation Output (`pnpm jobpilot eval autonomy`)

```text
Autonomy Eval: 26/26 passed (completion=100%) | level=L4 | policyViolations=0 | unsupportedClaims=0 | toolErrors=0 | wallMs=1534
By level: {"L1":{"total":2,"passed":2},"L2":{"total":7,"passed":7},"L3":{"total":10,"passed":10},"L4":{"total":7,"passed":7}}
```

- **Level 1 (`2/2`):** Guided digest & hard-gate explanations (`A2`, `A3`)
- **Level 2 (`7/7`):** High-recall discovery, normalized digests, selector drift failure, grounded resume tailoring, published contact outreach (`A1`, `A4`, `A5`, `A6`, `B1`, `B2`, `B3`)
- **Level 3 (`10/10`):** OAuth & portal takeover auto-resume, token expiry detection, replay-safe `YES <code>`, isolated preference memory, 12-skill catalog, TZ reminders (`B4`, `B5`, `C1`–`C5`, `D1`–`D3`)
- **Level 4 (`7/7`):** Quiet-hours briefing deferral, restart task/turn resume, multi-hop ATS research, SSRF redirect blocking, email prompt-injection + calendar conflict detection, Trust Profile invariants (`D4`, `D5`, `E1`–`E5`)

---

## Post-Phase 15 (`F1`–`F16`) Extension Summary & Honest Boundaries

All 16 tracked requirements (`F1`–`F16`) are implemented and integrated across backend, gateway, workers, and UI ([IMPLEMENTATION-STATUS.md](file:///e:/jobpilot/docs/IMPLEMENTATION-STATUS.md)):
- **Automated coverage (`mocked` & `Playwright localhost`):** Browser profile isolation & Chrome Sync refusal, MyPiAgent tool hardening & stranger silence, iMessage read receipt / typing / delayed ack / instant downgrade, Search Profile learning + undo + inbound resume media upload, Google origin-locked worker + consent scope guard + `S1`–`S5` ladder, 2FA prompt/OTP relay, screening question policy + `validateGroundedBlocks`, apply mode matrix + sequential lock + duplicate guard, tailored document live edit/accept/reject + preview CSP, and UI E2E (`ui.e2e.test.ts`).
- **Not run automatically inside offline sandbox:** Live external authentication against production `accounts.google.com`, live third-party portals (`Naukri`/`LinkedIn`/employer ATS sites), and physical iPhone iMessage delivery via Inkbox cloud. Run [IPHONE-MANUAL-TEST-SCRIPT.md](file:///e:/jobpilot/docs/IPHONE-MANUAL-TEST-SCRIPT.md) on the target PC + iPhone to verify those external paths end-to-end.
