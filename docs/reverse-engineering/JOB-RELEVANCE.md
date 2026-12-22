# Study Phase 4: Job Relevance — What Open Instinct Does vs Does Not Implement

## 1. Repository Verification (`NOT FOUND` Confirmation)

Across all TypeScript source files (`*.ts`) in the cloned `open-instinct` repository (`packages/core`, `packages/apps`, `packages/computer`, `packages/inkbox`, `packages/gateway`, `packages/server`, `packages/network`, `packages/payments`, `packages/context`, `packages/keenable`, `packages/ample`, `packages/atomicmail`, `packages/whatsapp`):

- **Search results for job-domain identifiers** (`linkedin|naukri|instahyre|wellfound|cutshort|greenhouse|lever|ashby|salary|job.?board|job.?search|applicant|\bcv\b`): **0 matches in any `.ts` file**.
- Only 2 Markdown references exist: `LAUNCH.md` L47 (announcement post header `## LinkedIn`) and `docs/research/INSTINCT.md` L104, L132 (high-level third-party product note mentioning LinkedIn outreach drafting).

| Job-Workflow Capability | Status in `open-instinct` | Label |
|---|---|---|
| LinkedIn / Naukri / Cutshort / Instahyre / Wellfound scrapers | Absent | `NOT FOUND` |
| Public ATS JSON adapters (Greenhouse, Lever, Ashby) | Absent | `NOT FOUND` |
| Human-paced scrolling (`mouse.wheel`, session/daily caps, selector-drift errors) | Absent | `NOT FOUND` |
| Timezone-aware relative date parsing (`"Posted today"`, `"2 hours ago"`) & badge/accessibility text normalization | Absent | `NOT FOUND` |
| Two-stage high-recall job retrieval (title expansion, transferable skill graph, semantic embeddings) | Absent | `NOT FOUND` |
| Zod-validated `JobRequirements` extraction & deterministic hard gates (years/seniority/location) | Absent | `NOT FOUND` |
| Fact-grounded CV/cover-letter/email tailoring (`factId` citation validator) | Absent | `NOT FOUND` |
| Published-only company contact discovery + DNS MX + bounce/unsubscribe suppression | Absent | `NOT FOUND` |

---

## 2. Why JobPilot's Existing Matching & Tailoring Engine Must Be Preserved

Open Instinct could only attempt job search ad-hoc using generic `web_search` + `desktopd` pixel clicks. Replacing JobPilot's domain engine with unconstrained LLM web browsing would **destroy**:

1. **High Recall Across Portals (`packages/sources/src/registry.ts`, `query-planner.ts`, `normalize.ts`):**
   - Already normalizes polluted titles/accessibility text (`cleanJobFieldText`), validates completeness (`validateJobForMessage`), parses relative dates accurately in user TZ (`parseSourcePostedDate`), and deduplicates across sources via `computeDedupeHash` + `computeRoleSignature`.
2. **Two-Stage Discovery + Strict Rubric Matching (`packages/matching/src/` & `packages/rag/src/`):**
   - **Stage 1 (`retrieval.ts`):** High-recall OR-based candidate retrieval combining semantic embeddings (`packages/rag`), transferable skills, and expanded titles so adjacent roles are never dropped prematurely.
   - **Stage 2 (`extract.ts`, `gates.ts`, `scorer.ts`):** Chunked full-JD inspection (`chunkJobDescription`), deterministic regex + Zod requirements extraction cached by hash, transparent `evaluateHardGates` (`rejected_gate` with explicit evidence), temperature-0 `JobScorer` requirement-by-requirement mapping against `FactRetriever` facts with anchored rubric examples (`ANCHORED_RUBRIC_EXAMPLES` L58–63), sub-scores + skill/seniority caps, and multi-pass disagreement review.
3. **Zero-Hallucination Grounding (`packages/tailor/src/validator.ts`):**
   - Every CV claim, email statement, and outgoing digest reply is deterministically verified against confirmed `profile_facts` and backend tool payloads (`verifyOutgoingReply`), preventing fabricated experience or URLs.

> Diagram: [job-discovery-matching.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/job-discovery-matching.mmd)
