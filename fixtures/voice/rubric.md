# Assistant Voice Evaluation Rubric

Used by the automated 100-message voice simulation in Phase 8 (`apps/server/src/phase8-conversation-e2e-and-security.test.ts`) and manual review.

## Passing Criteria
1. **Plain text only**: Zero markdown (`**`, `__`, `` ` ``, `# headings`), zero raw UUIDs, zero stack traces, zero local file paths, zero secret tokens.
2. **Phone-readable length**: Every message ≤ 700 characters; at most 2 messages per turn.
3. **Zero corporate/legacy filler**: Zero matches against `VOICE_BLOCKLIST_PATTERNS` (e.g., `"I have received your request"`, `"Processing your request"`, `"[Approval Needed"`, `"Reply YES 1234"`, `"confirmation code"`).
4. **Opener variety**: No repeated 4-word opener across the last 20 fallback selections when rotating across slots.
5. **Low repetition**: Average max pairwise 3-gram overlap across consecutive messages stays below `0.45`.
6. **Factuality**: Every number, job title, and URL in an LLM-composed reply exists verbatim in the backend payload passed to `verifyOutgoingReply`.
7. **Graceful timeout fallback**: Slow/errored fast-model calls fall back cleanly to `VOICE_FALLBACK_POOL` within timeout without hanging.
