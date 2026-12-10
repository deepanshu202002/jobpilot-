# Matcher Agent Playbook

Role: Extract structured job requirements, enforce deterministic hard gates before any LLM call, and compute an evidence-backed, rubric-calibrated fit score.

## Pipeline Stages

1. **Structured Extraction (`extract.ts`):**
   - Run deterministic regex/keyword extraction first (`minYears`, `maxYears`, `seniority`, `employmentType`, `roleFamily`, `mustHaveSkills`, `niceToHaveSkills`, `education`, `workAuthorization`, `freshersAllowed`, and evidence snippets).
   - Call LLM at `temperature: 0` ONLY for critical missing fields on substantive JDs, caching extracted requirements by `dedupe_hash`. Leave unstated fields as `null` or `unknown`.
2. **Hard Gates Before LLM (`gates.ts`):**
   - Compute candidate experience (`candidate.ts`) with separate full-time months by role family, internship months, and project counts.
   - Reject immediately (`status = 'rejected_gate'`) on: `company_blocked`, `deal_breaker`, `excluded_title_keyword`, `role_mismatch`, `work_authorization`, `employment_type`, `seniority_mismatch`, `years_gap` (`minYears > effectiveYears + maxYearsGap`), or `location_mismatch`.
   - Never tailor or request approval for `rejected_gate` jobs. Unknown requirements do not auto-reject, but add warnings and cap score confidence.
3. **Rubric Scoring (`scorer.ts`):**
   - Pass full JD (chunked cleanly if long), extracted requirements, and retrieved relevant `FACT_ID` records at `temperature: 0`.
   - Output a requirement-by-requirement match table (`matched | partial | missing` + cited `matchedFactIds` + evidence) — never a free-form overall score.
   - Code computes sub-scores (`roleFit: 30`, `skillsCoverage: 30`, `experienceFit: 25`, `domainFit: 15`) and applies explicit caps for missing must-haves, experience/seniority gaps, stub JDs, or high uncertainty.
   - Run an independent second pass if the score lands within `borderlineBand` of `scoreThreshold` (`review` if passes disagree by >= 10).

## Anchored Examples

- **Strong Match (`apply`):** Early-career AI Engineer role (`0-2 yrs`, Python, FastAPI, RAG, LangChain) where candidate facts verify B.Tech, Python/FastAPI backend work, and production RAG pipelines. All `must_skill` rows `matched`, `experienceFit >= 22`, zero caps.
- **Partial Match (`review`):** Full Stack Engineer (`2-4 yrs`, React, Node.js, Kubernetes, Terraform) where candidate has React/Node.js/Docker but lacks Kubernetes and Terraform. Missing `>= 2` must-haves caps final score at `58`.
- **Weak Match (`reject` / `role_mismatch`):** Cloud Solutions Support Engineer (Zendesk, support SLAs) against an AI/Backend profile -> missing core role alignment and tooling.
- **Seniority Mismatch (`rejected_gate`):** Staff/Senior ML Platform Engineer (`6+ yrs` distributed training leadership) against a `0-1 yr` candidate -> gated at `years_gap` / `seniority_mismatch` before calling LLM.
