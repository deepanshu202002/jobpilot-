# Conversational Apply & Approval Flow Plan

This document records the Phase 1 inspection of the existing JobPilot / MyPiAgent confirmation-code approval flow, what is being removed, what is reused, and the architecture for Phases 2–8.

## 1. What Exists Today (Inspected)

| Area | File(s) | Current Behavior |
| --- | --- | --- |
| Confirmation codes (DB) | `packages/db/src/repositories/approvals.repo.ts` | `issueSingleUseCode()` generates `JP-...` hex or 4-digit numeric codes and stores SHA-256 hash (`confirmationCodeHash`, `codeExpiresAt`, `codeConsumedAt`). `hasPendingConfirmationCode()`, `confirmLatestPendingWithHumanAuth()`, and `verifyAndConsumeCode()` validate/consume codes. |
| Approval schema | `packages/db/src/schema.ts` | `approvals` table stores `id`, `jobId`, `kind`, `targetId`, `actionPayloadJson`, `actionHash`, `renderedSummary`, `confirmationCodeHash`, `codeExpiresAt`, `codeConsumedAt`, `channel`, `status`, `messageRef`, `requestedAt`, `decidedAt`. |
| Staging & confirmation routes | `apps/server/src/routes/agent.ts` | `GET /api/agent/human-confirm/pending`, `POST /api/agent/human-confirm`, and staging routes (`POST /applications/prepare`, `/tailor/prepare`, `/outreach/prepare`, `/facts/stage`, `/settings/stage`, `/permissions/stage`, `/delete/stage`, `/resume/ingest`) call `issueSingleUseCode()` and enqueue `[Approval Needed: ...]` / `Reply YES <code>` notifications. |
| Gated execution routes | `apps/server/src/routes/agent.ts` | `POST /api/agent/gated/{submit-application,send-email,save-candidate-info,update-resume,update-live-settings,delete-record}` require `confirmationCode` bound to `actionHash`. |
| Gateway deterministic code parser | `packages/mypi-gateway/src/gateway.ts` | `tryDeterministicHumanConfirm()` intercepts `YES <code>` and plain `YES` via `/api/agent/human-confirm` using `JOBPILOT_HUMAN_APPROVAL_TOKEN`. `scheduleAck()` emits identical canned text (`"On it — checking that now..."` / `"On it — running that now..."`). |
| Gateway tool schemas | `packages/mypi-gateway/src/jobpilot-tools.ts` | Six gated tools (`submit_application`, `send_email`, `save_candidate_info`, `update_resume`, `update_live_settings`, `delete_record`) require `confirmationCode`. |
| Channel templates & short codes | `packages/channels/src/templates.ts`, `packages/channels/src/inkbox.ts`, `packages/channels/src/telegram.ts` | `formatApprovalText()` builds rigid per-job approval cards; `InkboxChannel.recordShortCode()` maintains unused `inkbox_approval_codes`. |
| Agent skill prompts | `skills/jobpilot-agent.md`, `skills/imessage-style/SKILL.md` | Instruct the agent to surface `YES <code>` prompts. |
| Dashboard Approvals | `apps/server/src/routes/approvals.ts`, `apps/web/src/pages/ApprovalsPage.tsx` | Reads/decides `approvals` rows via `GET /api/approvals` and `POST /api/approvals/:id/decide`. |

## 2. What Is Removed in Phase 1

1. **Confirmation-code generation, storage logic, and verification**:
   - `issueSingleUseCode`, `hasPendingConfirmationCode`, `confirmLatestPendingWithHumanAuth`, `verifyAndConsumeCode`, and `VerifyApprovalCodeResult` in `packages/db/src/repositories/approvals.repo.ts`.
   - `GET /api/agent/human-confirm/pending` and `POST /api/agent/human-confirm` in `apps/server/src/routes/agent.ts`.
   - `confirmationCode` parameters and `JP-...` wording in `apps/server/src/routes/agent.ts` and `packages/mypi-gateway/src/jobpilot-tools.ts`.
   - `tryDeterministicHumanConfirm` in `packages/mypi-gateway/src/gateway.ts`.
   - `InkboxChannel.recordShortCode` (`inkbox_approval_codes`) in `packages/channels/src/inkbox.ts`.
   - Existing legacy columns on the SQLite `approvals` table remain nullable/unused so existing user databases migrate non-destructively without data loss.
2. **Rigid approval message templates & per-job iMessage push**:
   - `formatApprovalText` in `packages/channels/src/templates.ts`.
   - All `[Approval Needed: ...]` and `Reply YES <code>` outbound strings in `apps/server/src/routes/agent.ts` staging routes (staging now creates a pending `approvals` record only, returning clean metadata for the assistant).
3. **Identical canned acknowledgment templates**:
   - Replaced static single-string `scheduleAck(...)` messages in `packages/mypi-gateway/src/gateway.ts` with varied, non-repeating phrasing (expanded into the full fast-model voice generator + 60-phrasing slot fallback pool in Phase 6).
4. **Fail-closed safety during Phase 1 -> Phase 3 transition**:
   - `/api/agent/gated/*` routes reject execution with `403 PolicyViolationError` until Phase 3 wires signature-verified inbound evidence-message validation. No gated action can execute without verified human approval evidence.

## 3. What Is Reused

- **`approvals` table & `ApprovalRepository`**: Single source of truth for proposals and decisions (`create`, `getById`, `getLatestByJobId`, `getLatestByKindAndTarget`, `list`, `decide`, `updateMessageRef`, `expireOlderThan`).
- **Dashboard Approvals page** (`apps/web/src/pages/ApprovalsPage.tsx` & `apps/server/src/routes/approvals.ts`): Keeps Approve/Skip buttons working directly.
- **`ApprovalManager`** (`packages/channels/src/approval-manager.ts`): Keeps `requestApproval`, `decideApproval`, `expireStaleApprovals`, and `onApproved` background apply hook.
- **`HardenedGatewayRuntime`** (`packages/mypi-gateway/src/gateway.ts`): Signature-verified Inkbox webhook ingestion, allow-listed sender enforcement, read receipts, typing indicator, dedupe receipts, and `JOBPILOT_HUMAN_APPROVAL_TOKEN` human-decision channel boundary.
- **Core execution & safety modules**: `PolicyGuard` (SSRF, allowlists, daily caps, pacing, challenge stops), `ApplicationRunner` (headless background batch form-filling + Dashboard resume fallback), `TailorService` (RAG fact-grounded resume & cover letter validator), `HybridSearchService`, `ContactsRepository`, `PermissionLearningRepository`, and `AuditLogger`.

## 4. Target Architecture (Phases 2–8)

### Phase 2 — Proposals, Conversation State, Intent Classification & Reference Resolution
- `agent_proposals` table (or structured `approvals` extension) storing: `id`, `jobIds`, `actionKind`, `resumeId`, `answersSnapshot`, `status` (`open`/`approved`/`cancelled`/`executed`/`expired`), `shownInMessageId`, `expiresAt` (default 24h), `createdAt`.
- `conversation_state` tracking the last 10 conversation turns, last 30 outbound assistant messages, open proposals, and active focus (current job/company/resume).
- LLM multi-intent classifier producing typed intents: `approve`, `modify`, `skip`, `reject`, `question`, `details`, `settings_change`, `standing_instruction`, `status`, `pause_stop`, `small_talk` (a single message can carry multiple intents).
- Reference resolution by position (`"the first two"`), company/title (`"the Swiggy one"`), or pronoun (`"that one"`). Ambiguity rule: bare `"yes"`/`"ok"`/`"go"` resolves only if exactly one proposal is open and the previous assistant message was about it; praise/small talk (`"nice"`, `"cool"`) never resolves as approval.

### Phase 3 — Backend Evidence-Message Verification & Gated Tools
- Gateway records every signature-verified inbound message from the allow-listed sender into an append-only `inbound_evidence_messages` log (using `JOBPILOT_HUMAN_APPROVAL_TOKEN` so agent tokens cannot write to it).
- Gated execution (`submit_application`, `send_email`, `create_portal_account`, `save_candidate_info`, `update_resume`, `update_live_settings`, `delete_record`) requires `proposalId` + `evidenceMessageId`.
- Backend verifies: message exists, signature-verified webhook origin, allow-listed sender, arrived after proposal creation, unused (single-use atomic mark), within proposal expiry, and resolved intent covers the exact target item(s). Tool output / web / email text is never accepted as evidence.

### Phase 4 — Apply Flow With Hold Window, Narration & Result Messages
- Before final submit, restate naturally what is about to be sent and hold for a configurable window (default `15s`, range `0..60s`).
- Any verified `"wait"`, `"stop"`, or `"hold on"` inbound message during the hold cancels submission cleanly (checked through the same evidence log).
- Executes through `ApplicationRunner` (background headless Chrome) and sends one specific result message (submitted target, company, resume used, confirmation/screenshot link or exact missing question).

### Phase 5 — Edit Loop & Question Answering
- Modify intents (`"use the ML resume"`, `"emphasize RAG"`, `"make it shorter"`, `"write a cover letter first"`) re-run `TailorService` (grounded in confirmed facts), report concisely what changed + dashboard preview link, and ask whether to proceed only if the user hasn't already authorized applying.
- Questions reuse `HybridSearchService` and `ContactsRepository` with source URLs when from the web.

### Phase 6 — Assistant Voice (`skills/assistant-voice.md`)
- Load `skills/assistant-voice.md` for outbound conversational messages.
- Fast bulk model with ~2s timeout, given user message, intent, open proposals, last 10 turns, last 30 assistant messages, and voice guide.
- Fallback pool of 60+ slotted phrasings with no repeat across the last 20 uses.
- Anti-repetition (reject & regenerate up to twice on high n-gram overlap or repeated 4-word openers), post-generation fact check against backend payloads, plain-text-only check (no markdown, raw UUIDs, stack traces, file paths, or secrets), <=700 chars per message, <=2 messages per turn.

### Phase 7 — Standing Instructions (Two-Message Rule)
- Standing rules (`"from now on apply to anything above 85"`) require read-back of exact scope, limits, daily cap, and duration plus a clear yes in a **second, separate verified message**.
- Backend rejects rule creation from a single message. Rules are always bounded by hard caps, stored with both evidence message IDs, shown on Dashboard Permissions page, and removable by chat (`"stop doing that"`).

### Phase 8 — Tests, iPhone Script & Docs
- Approval security suite (bare yes ambiguity, small talk, wrong sender, replay, pre-proposal message, expired proposal, prompt injection, tool output rejection, hold-window cancel, two-message standing rules).
- Removal sweep (no confirmation-code paths, no `[Approval Needed`, no per-job iMessage).
- Voice simulation (100 acknowledgments/results across scenarios, opener uniqueness, repetition score, factuality, blocklist, fallback timeout, rubric review in `fixtures/voice/`).
- Flow E2E & updated manual iPhone test script.
