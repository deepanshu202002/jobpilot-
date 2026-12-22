# Study Phase 2: Agent Runtime, Memory, Skills & Proactive Scheduler

## 1. Pi Agent Runtime & Guard Loop (`IMPLEMENTED`)

### How Open Instinct Runs Pi (`packages/core/src/runtime.ts`, `policy.ts`, `approvals.ts`)

1. **Per-Conversation Agent (`Conversation` + `AgentRuntime`, `runtime.ts` L166–378):**
   - Each `(channel, thread/principal)` gets a persistent `Conversation` wrapping Pi `@earendil-works/pi-agent-core` `Agent`, backed by `<data>/sessions/<encodedKey>.jsonl` (`writeSession` / `readSession`).
   - Context bounded via `transformContext: trimContext` (`SESSION_KEEP_MESSAGES = 60`, `SESSION_KEEP_CHARS = 240_000`, `KEEP_RECENT_IMAGES = 2`; older messages are folded via `summarizeMessages`).
   - Dynamic prompt rebuild: `conv.run()` refreshes the system prompt on **every** turn (`refreshPrompt: () => this.systemPromptFor(conv)`).
2. **Two-Layer Policy Guard (`runtime.ts` L356, L729–799 & `policy.ts` L39–431):**
   - Layer 1 (Tool visibility): prompt only binds tools whose required capabilities exist in the caller's tier/grant (`owner`, `staff`, `partner`, `family`, `friend`, `contact`, `stranger`). Note: for Open Instinct's `owner`, `fileTools` (`read`, `write`, `edit`, `ls`, `grep`, `bash` with `SHELL_ENV_ALLOWLIST` minus `SECRET_NAME`) ARE enabled (`packages/server/src/file-tools.ts` L41–81).
   - Layer 2 (`beforeToolCall` -> `AgentRuntime.guard()`): inspects capability table + `SpendPolicy` (`askAbove`, `perActionUsd`, `perDayUsd`) + `ApprovalStore` (`approvals.json`, 4-character alphanumeric unambiguous tokens, 2-hour TTL, `APPROVAL_USE_WINDOW_MS = 15 min`), logs every decision to `audit.jsonl`.
   - `phone.call` is uniquely `"ask"` even for the owner to prevent prompt injection in fetched pages/emails from dialing arbitrary numbers (`docs/PERMISSIONS.md` L91–99).
3. **20s Fast-Ack Inbound Queue (`runtime.ts` L380–411, L462–495):**
   - Deduplicates event IDs (`seen-ids.json`, max 500 + gateway 5000), serializes turns per `conversationKey` (`inboundQueues`), and returns an immediate `"on it"` carrier acknowledgement if execution exceeds `DEFAULT_REPLY_BUDGET_MS` (`20_000` ms).

### How JobPilot Already Improves on This (and Remaining Gaps)

- **Hardening Advantage in JobPilot (`packages/mypi-gateway/src/hardened-extension.ts` L66–224, `pi-runner.ts` L56–100+, `gateway.ts` L533–751):**
  - Spawns `@earendil-works/pi-coding-agent` CLI in `--mode rpc` with `--no-builtin-tools --no-extensions --no-skills --no-mcp --no-context-files --no-prompt-templates --no-approve`, registering ONLY Zod-validated backend HTTP tools (`JOBPILOT_TOOL_SPECS`, `packages/mypi-gateway/src/jobpilot-tools.ts` L4–52).
  - Performs a mandatory startup self-check (`assertNoForbiddenTools`) exiting with code `78` if `bash`, `read`, `write`, `edit`, `grep`, `find`, `ls`, or `inkbox_*` ever appear.
  - Approval confirmations (`YES <code>`) bypass the LLM completely in `gateway.ts` (`tryDeterministicHumanConfirm` -> `/api/agent/human-confirm` with separate `humanApprovalToken`), preventing model tampering.
  - Outgoing replies run through `verifyOutgoingReply()` (`gateway.ts` L10–14) against actual tool payloads (`__MYPI_TOOL_DATA__`) so numbers, titles, and URLs cannot be hallucinated.
- **Gaps:** JobPilot's `hardened-extension.ts` tracks `maxToolCalls` (default 12), but lacks explicit **total task wall-clock checkpointing / durable multi-hour task resumption across gateway restarts** and per-session token/cost budgeting tied to dashboard/iMessage reporting.

> Diagram: [agent-tool-execution.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/agent-tool-execution.mmd)

---

## 2. Memory Architecture (`IMPLEMENTED` in Open Instinct vs JobPilot)

| Memory Aspect | Open Instinct (`packages/core/src/memory.ts`, `core-tools.ts`) | JobPilot Existing (`packages/db`, `packages/rag`, `packages/tailor`) | Gap & Recommended Target |
|---|---|---|---|
| **Storage Format** | Plain Markdown files: `<data>/memory/MEMORY.md` (durable facts, owner editable) + `<data>/memory/journal/YYYY-MM-DD.md` (timestamped entries). | Structured SQLite tables: `profile`, `profile_facts`, `profile_fact_versions` (with provenance + confirmation), `jobs`, `applications`, `answer_bank`, `contacts`, `suppression_list`, `agent_digests`. | Keep **SQLite + confirmed-fact provenance as single source of truth** so `GroundingValidator` (`packages/tailor/src/validator.ts`) can never be poisoned. |
| **Prompt Injection & Retrieval** | `MemoryStore.digest(4000)` (`memory.ts` L101–111) statically injects 60% head of `MEMORY.md`, 25% tail of today's journal, 15% tail of yesterday's journal into every turn's system prompt. | `FactRetriever` + `EmbeddingService` (`packages/rag`) retrieve relevant `profile_facts` per JD; `profile` preferences load per API call; Pi RPC JSONL session keeps conversation context. | Add a **Curated Preference & Episode Memory Layer** (additive markdown / structured `agent_memory` entries: preferences, style notes, outreach learnings, task outcomes, completed company research summaries), retrieved selectively + injected compactly into MyPiAgent turns. |
| **Write Safeguards** | `memory_write` & `journal_append` gated by `memory.write` (owner only), but `MEMORY.md` accepts unverified model beliefs (`docs/SECURITY.md` L213 warns of contamination risk). | `stage_candidate_fact` + gated `save_candidate_info` require human confirmation (`approvals_v6` + provenance) so scraped JDs/emails never enter CV facts. | **Preserve strict separation:** never let unconfirmed notes enter `profile_facts` used for CV/email generation; label non-CV behavioral preferences separately (`memory_kind: 'preference' | 'task_episode'`). |

> Diagram: [memory-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/memory-flow.mmd)

---

## 3. On-Demand Skills (`SKILL.md` Loader) (`IMPLEMENTED`)

- **Open Instinct Pattern (`packages/server/src/skills.ts` L1–351):**
  - Resolves built-in `<repo>/skills/` + owner `<data>/skills/` safely (no symlink traversal, max depth 3, max 500 dirs, max 64 KB per `SKILL.md`, duplicate check, 30s catalog cache refresh).
  - Prompt receives ONLY `<available_skills><skill><name>...</name><description>...</description></skill></available_skills>` (`formatSkillsIndex`, L289–303).
  - Full markdown instructions stay out of the context window until the model calls `load_skill(name)` (`loadSkillTool`, L321–350).
- **JobPilot Current State & Gap:**
  - JobPilot currently has static prompt skills (`skills/jobpilot-agent.md` read wholly into every turn via `loadJobPilotAgentSkillText()` in `gateway.ts` L43–56, plus `skills/matcher.md`).
  - **Target:** Adopt Open Instinct's compact index + `load_skill(name)` pattern for modular playbooks: `job-discovery`, `resume-tailoring`, `job-applications`, `gmail-management`, `email-analysis`, `daily-briefings`, `calendar-management`, `reminders`, `company-research`, `outreach`, `follow-up`, and `imessage-style`. Keep total prompt lean and context-efficient.

---

## 4. Proactive Scheduler (`IMPLEMENTED` vs Target JobPilot Wakeups)

| Scheduler Feature | Open Instinct (`packages/core/src/scheduler.ts`, `runtime.ts` L590–604, `maritime-schedules.ts`) | JobPilot (`packages/core/src/scheduler.ts`, `apps/server/src/context.ts`, `packages/mypi-gateway/src/notification-poller.ts`) |
|---|---|---|
| **Schedule Store & TZ Cron** | `schedules.json` persistent store supporting 5-field Vixie cron evaluated in entry's IANA `tz` + one-shot `nextRunAt` ISO timestamps; agent creates/lists/deletes dynamically via `schedule_create`, `schedule_list`, `schedule_delete`. | `Scheduler` uses `croner` (`{ protect: true }`) + `parseIntervalMs` in-memory (`apps/server` registers fixed background jobs on boot), plus `agent_tasks` & `agent_notifications` in SQLite. Dynamic agent-created user reminders / one-shot follow-ups are missing. |
| **Wake Mechanism & Delivery** | When due (`Scheduler.due()` or Maritime `/schedules` wake), `AgentRuntime.runScheduled(entry)` runs in isolated `scheduled:<id>` conversation and texts owner via `sendToOwner`. Quiet-hour and anti-duplicate daily brief rules enforced in `daily-brief/SKILL.md`. | Deterministic `PipelineOrchestrator` pushes events to `agent_notifications`; `NotificationPoller` polls & batches via Inkbox with hourly/daily caps (`gateway.ts` L75–78, L1138). MyPiAgent cannot currently schedule its own recurring briefs, inbox checks, interview reminders, or incomplete-task follow-ups. |

> Diagram: [scheduler-flow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/scheduler-flow.mmd)
