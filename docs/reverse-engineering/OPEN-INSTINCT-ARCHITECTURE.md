# Open Instinct Architecture Study & Reverse-Engineering Overview

> **Attribution & License Respect:** This architectural study examines [`open-instinct`](https://github.com/mariagorskikh/open-instinct), licensed under the **MIT License** (`LICENSE` L1–21, Copyright (c) 2026 Maria Gorskikh). JobPilot does not copy Open Instinct verbatim; instead we analyze verified patterns in its implementation and adapt equivalent capabilities onto JobPilot's local-first job discovery, matching, tailoring, and approval architecture.

## Evidence Taxonomy

Every technical claim in `docs/reverse-engineering/` uses strict source-verified labels:

| Label | Meaning |
|---|---|
| **`IMPLEMENTED`** | Verified directly in Open Instinct TypeScript/Markdown source files with exact file path, symbol, and line range. |
| **`DOCUMENTED ONLY`** | Stated in `docs/` or `skills/` Markdown, without corresponding enforcement code found in the inspected runtime packages. |
| **`EXTERNAL SERVICE CAPABILITY`** | Provided by a third-party SaaS/cloud platform (Inkbox, Maritime Cloud, Composio Tool Router, Stripe Link), invoked by Open Instinct over HTTP/MCP rather than implemented locally in the repo. |
| **`NOT FOUND`** | Searched across the cloned repository (`packages/`, `skills/`, `docs/`) and confirmed absent from source code. |

---

## High-Level Component Map (`IMPLEMENTED` vs `EXTERNAL SERVICE CAPABILITY`)

Open Instinct separates **brain** (Pi agent loop + policy guard), **computer** (`desktopd` / Maritime Xvnc desktop), **apps** (Composio MCP bridge), **phone/channels** (Inkbox iMessage/SMS/Email/A2A + webhook gateway), and **server wiring**:

| Package / Folder | Role | Key Verified Entry Points & Mechanisms | Label |
|---|---|---|---|
| `packages/core` | Agent loop, policy guard, approvals, memory, prompt layers, scheduler, SSRF-safe web tools | `AgentRuntime` (`runtime.ts` L251–857), `Conversation` (`runtime.ts` L166–240), `PolicyEngine` (`policy.ts` L39–431), `ApprovalStore` (`approvals.ts` L111–250), `MemoryStore` (`memory.ts` L41–112), `Scheduler` (`scheduler.ts` L27–378), `buildSystemPrompt` (`prompt.ts` L61–85), `fetchPublic` (`core-tools.ts` L353–383, `net-guard.ts` L15–139) | `IMPLEMENTED` |
| `packages/apps` | Multi-app OAuth & dynamic MCP tool execution via Composio | `ComposioApps` (`composio.ts` L135–383), `appsTools` (`tools.ts` L28–87), `wrapMcpTool` (`wrap.ts` L17–88), `capabilitiesForSlug` (`capabilities.ts` L37–84), `appsGuidance` (`guidance.ts` L1–50) | `IMPLEMENTED` (backed by `EXTERNAL SERVICE CAPABILITY`: `@composio/core` + remote Composio MCP router) |
| `packages/computer` | OS-level GUI control (screenshots + `xdotool`) & human takeover | `detectComputer` (`detect.ts` L1–136), `desktopdTools` (`desktopd.ts` L227–329), `MaritimeMcpBackend` (`maritime.ts` L1–217) | `IMPLEMENTED` (talks to external/VM `desktopd` on `:5911` or `mcp.maritime.sh`) |
| `packages/server` | Process bootstrap, HTTP endpoints (`/health`, `/chat`, `/schedules`, `/webhooks/inkbox`), workspace-scoped Pi file tools, dynamic skill catalog | `boot` (`boot.ts` L92+), HTTP server & `TUNNEL_ROUTES` (`http.ts` L1–100+), `fileTools` (`file-tools.ts` L41–100+), `createSkillCatalog` & `loadSkillTool` (`skills.ts` L88–351), `createScheduleSync` (`maritime-schedules.ts` L30–87) | `IMPLEMENTED` |
| `packages/inkbox` | iMessage/SMS/Email/A2A messaging, HMAC verification, durable queue | `parseConversationKey` (`channel.ts` L88–100+), `DurableInbox`, `verifyInkboxSignature`, Inkbox SDK calls | `IMPLEMENTED` (calls `EXTERNAL SERVICE CAPABILITY`: Inkbox Cloud & Voice AI) |
| `skills/` | On-demand `SKILL.md` playbooks indexed in prompt & loaded via `load_skill` | `research/SKILL.md` (L1–109), `email-triage/SKILL.md` (L1–81), `daily-brief/SKILL.md` (L1–72), `scheduling/SKILL.md` (L1–84), `maritime-computer/SKILL.md` (L1–107) | `IMPLEMENTED` |
| Job domain (`LinkedIn`, `Naukri`, ATS scrapers, JD extraction, CV tailoring, rubric scoring) | None in source | Verified grep across all `.ts` files in `packages/` returned 0 job-board or CV-tailoring modules | `NOT FOUND` |

---

## Core Architectural Principles Observed in Open Instinct

1. **Deterministic Policy Guard in `beforeToolCall`, Not Prompt Rules (`IMPLEMENTED`)**
   - Every tool carries static capability tags (`Meta` e.g. `["files.read"]`, `["email.send"]`, `["computer.use"]`, `["phone.call"]`).
   - `AgentRuntime.guard()` (`packages/core/src/runtime.ts` L729–799) intercepts every Pi `beforeToolCall` event, runs `PolicyEngine.evaluate()` (`packages/core/src/policy.ts` L39+), writes to `audit.jsonl`, blocks denied calls, or suspends `"ask"` actions using `ApprovalStore` (`packages/core/src/approvals.ts` L111–250).
2. **Defense Against Prompt Injection via Principal Scoping + Untrusted Data Wrapping (`IMPLEMENTED`)**
   - Non-owner inputs, emails, web search snippets, and `web_fetch` page text are sanitized of embedded `</untrusted>` tags and wrapped via `wrapUntrusted()` (`packages/core/src/prompt.ts` L92–96).
   - High-risk capabilities (`phone.call`, `purchase`, `email.send` by non-owners) require explicit owner confirmation even inside the owner's thread (`docs/SECURITY.md` L56–93).
3. **Human Takeover Rather Than CAPTCHA/Password Handling (`IMPLEMENTED`)**
   - When the agent encounters login walls, 2FA/OTP, CAPTCHAs, or checkout confirmation on the desktop, it calls `request_takeover` (`packages/computer/src/desktopd.ts` L260+), locking the desktop into `mode = "human"` while the owner logs in visually (`docs/SECURITY.md` L137–149).
4. **Thin Default System Prompt + On-Demand `SKILL.md` Loading (`IMPLEMENTED`)**
   - `describePromptLayers()` (`packages/core/src/prompt.ts` L61–79) injects modular files (`PERSONA.md`, `AGENTS.md`, `MEMORY.md` + recent journal digest) and a compact `<available_skills>` XML index (`packages/server/src/skills.ts` L289–303). Full instructions are only pulled into context when the model calls `load_skill` (`skills.ts` L321–350).

---

## Comparison Summary vs Existing JobPilot Architecture

JobPilot (`apps/server`, `packages/mypi-gateway`, `packages/sources`, `packages/matching`, `packages/tailor`, `packages/apply`, `packages/mail`) already solves the domain problems Open Instinct lacks (`NOT FOUND`), and in several areas (such as `hardened-extension.ts` + deterministic `YES <code>` confirmation in `packages/mypi-gateway/src/gateway.ts`, `PolicyGuard` URL allowlisting & pacing floors in `packages/core/src/policy-guard.ts`, and `GroundingValidator` in `packages/tailor/src/validator.ts`) has stronger security properties for our single-owner career agent than Open Instinct's general-purpose defaults (`bash` enabled for owner).

What JobPilot lacks compared to Open Instinct—and what forms our 12-phase upgrade plan—is **unified autonomous execution lifecycle**: an Account Connection Manager across OAuth + browser profiles, async human takeover + resume of interrupted tasks, self-directed multi-hop research, additive preference/learning memory, on-demand `SKILL.md` playbooks, proactive scheduled agent wakeups (email triage, interview spotting, reminders, morning brief), and configurable trust profiles (`guarded` / `balanced` / `full_auto_test`).

---

## Detailed Documents & Diagrams in This Series

- [AUTH-AND-TAKEOVER.md](file:///e:/jobpilot/docs/reverse-engineering/AUTH-AND-TAKEOVER.md) ([auth-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/auth-flow.mmd), [browser-takeover-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/browser-takeover-flow.mmd))
- [AGENT-MEMORY-SKILLS-SCHEDULER.md](file:///e:/jobpilot/docs/reverse-engineering/AGENT-MEMORY-SKILLS-SCHEDULER.md) ([agent-tool-execution.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/agent-tool-execution.mmd), [memory-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/memory-flow.mmd), [scheduler-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/scheduler-flow.mmd))
- [BROWSER-AND-RESEARCH.md](file:///e:/jobpilot/docs/reverse-engineering/BROWSER-AND-RESEARCH.md) ([research-workflow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/research-workflow.mmd))
- [JOB-RELEVANCE.md](file:///e:/jobpilot/docs/reverse-engineering/JOB-RELEVANCE.md) ([job-discovery-matching.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/job-discovery-matching.mmd))
- [GAP-ANALYSIS.md](file:///e:/jobpilot/docs/reverse-engineering/GAP-ANALYSIS.md)
- [IMPLEMENTATION-ROADMAP.md](file:///e:/jobpilot/docs/reverse-engineering/IMPLEMENTATION-ROADMAP.md)
- [AUTONOMY-PLAN.md](file:///e:/jobpilot/docs/AUTONOMY-PLAN.md) & [AUTONOMY-REPORT.md](file:///e:/jobpilot/docs/AUTONOMY-REPORT.md)
