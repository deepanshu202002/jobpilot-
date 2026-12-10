# Matching, Hard Gates & Calibrated Scoring Guide

`packages/matching` implements a four-stage deterministic-first job matching pipeline so irrelevant roles, inflated stub-JD scores, and seniority/experience mismatches are filtered accurately and transparently.

## Stage 1: Discovery Query Planning (`packages/sources/src/query-planner.ts`)

- Expands each `targetRole` using built-in + custom `roleSynonyms` (e.g., `AI Engineer` → `ML Engineer`, `GenAI Engineer`, `LLM Engineer`, `Applied AI Engineer`).
- Attaches negative title filters (such as `-Senior -Staff -Principal -Lead -Manager` when `yearsOfExperience <= 2`, plus user `excludedTitleKeywords`).
- Maps candidate seniority and years of experience to live portal filters (`f_E=` on LinkedIn, `?experience=` on Naukri) alongside recency parameters (`f_TPR=`, `jobAge=`).
- Stores `search_query` on every discovered job to measure query precision (`passedGate`, `aboveThreshold`, `precision`).

## Stage 2: Structured JD Extraction (`packages/matching/src/extract.ts`)

Produces a Zod-validated `JobRequirements` object cached by `dedupe_hash` in SQLite (`job_requirements_cache`):

- `minYears`, `maxYears`, `freshersAllowed` (supports ranges like `0-2 years`, `3-5 yrs`, `minimum 2 years`, `at least 4 yrs`, `up to 2 years`, `"freshers"`, while ignoring company-age boilerplate)
- `seniority`: `intern | entry | junior | mid | senior | lead | manager | executive | unknown`
- `employmentType`: `full_time | part_time | contract | internship | freelance | unknown`
- `roleFamily`, `mustHaveSkills`, `niceToHaveSkills`, `education`, `location`, `remote`, `workAuthorization`
- Short `evidence` snippets for every extracted field and calibrated `confidence`

Deterministic rules run first; the LLM (`temperature: 0`) is invoked only when crucial fields remain `unknown` on a substantive JD (`>= 250` chars). Unstated fields stay `unknown` rather than being guessed.

## Stage 3: Candidate Model & Hard Gates (`candidate.ts`, `gates.ts`)

- `computeCandidateExperience()` separates full-time months by role family, internship months, and project counts cleanly (`countInternshipsAsExperience` and `countProjectsAsExperience` configurable, both `false` by default).
- Hard gates run **before** any LLM scoring call:
  1. `company_blocked`
  2. `deal_breaker`
  3. `excluded_title_keyword`
  4. `role_mismatch`
  5. `work_authorization`
  6. `employment_type`
  7. `seniority_mismatch`
  8. `years_gap` (`minYears > effectiveYears + maxYearsGap`, default tolerance `1`)
  9. `location_mismatch`
- Rejected jobs get status `rejected_gate` with `gateName`, `reason`, and `evidence` saved — they are never sent to the scoring LLM, tailor, or approval queue. Unknown fields do not auto-reject, but add `unknownWarnings` and lower confidence.

## Stage 4: Code-Computed Rubric & Borderline Re-Check (`scorer.ts`, `resume-selector.ts`)

- **Full JD & Relevant Facts Only:** Long descriptions are chunked without losing bottom qualifications (`chunkJobDescription`), and only top retrieved facts (`FactRetriever.retrieveRelevantFacts`, `k=15`) are passed.
- **No Free-Form Total Score:** At `temperature: 0`, the LLM outputs only a structured `requirementTable` linking each requirement to verified `matchedFactIds` (`matched | partial | missing`, evidence).
- **Sub-Scores (`100` max):**
  - Role Fit (`0–30`)
  - Required-Skills Coverage (`0–30`)
  - Experience-Level Fit (`0–25`)
  - Domain / Location / Other (`0–15`)
- **Explicit Score Caps:** Missing must-haves (`>=2` or `>=50%` → `58`, `1` missing → `72`), years deficit (`48–64`), seniority mismatch (`55`), stub JDs (`< 120` chars → `58`), and `>= 3` unknown fields (`68`).
- **Borderline Second Pass:** Scores within `borderlineBand` (`±8`) of `scoreThreshold` trigger a second independent LLM pass and average cleanly; disagreements `>= 10` flag `disagreementFlag = true` (`review` band).
- **Bands:** `apply` (`>= scoreThreshold`, status `scored`), `review` (`>= reviewThreshold` or `disagreementFlag`, status `below_threshold`), `reject` (`< reviewThreshold`, status `below_threshold`).
- **Evaluation:** Run `pnpm jobpilot eval scoring` against `fixtures/eval/scoring-cases.json` plus any labeled feedback jobs from the UI (`good_match` / `wrong_match`).
