# Job Relevance Bug Reproduction & Root-Cause Analysis

> Inspected against real workspace code and `~/.jobpilot/jobpilot.db` (3,024 stored jobs as of 2026-12-20). Read-only forensic diagnosis; no runtime code changed in Phase 1.

---

## 1. Executive Summary

With the user's profile configured for **Intern & Entry-level (`0–1` years)** targeting **AI Engineer / ML Engineer** roles in **`bengaluru, gurugram, mumbai, noida`**, the pipeline repeatedly admits **Senior, Staff, Lead, Manager, Principal-equivalent, unrelated role families (Design Advocates, Demand Gen, Tax Data Manager, Cloud Architect, Frontend Developer), and non-India locations (San Francisco, Mountain View, Bellevue, New York, Paris, Singapore)** directly into `pending_approval`, `scored`, and iMessage digests.

**The root causes are confirmed by both database rows and source inspection (in priority order):**

1. **`canHighRecallAdmit` bypasses hard gates (`scorer.ts` L597–621) + early-return bug skips Location Gate (`gates.ts` L280–412):**
   - Stage 1 `retrieveCandidateJobs` (`retrieval.ts` L257–269, L394–400) includes ~100% of jobs via OR strategies (`semantic_embedding >= 0.35` hits `120/120` in recent runs `e45a1f89` and `d2985cf1`).
   - `scorer.ts` L603 overrides any failed `'role_mismatch'`, `'seniority_mismatch'`, or `'years_gap'` (`< 5` yrs or project-backed) gate back to `gate.passed = true`.
   - Because `evaluateHardGates` returns immediately on Gate 4 (`role_mismatch`, L280) or Gate 7 (`seniority_mismatch`, L333) or Gate 8 (`years_gap`, L361), **Gate 9 (`location_mismatch`, L370) never runs** before `canHighRecallAdmit` sets `gate.passed = true`! That is why Paris / Mountain View / Bellevue / New York / Singapore Greenhouse jobs entered `pending_approval` on 2026-12-20 despite `locations: ["bengaluru", "gurugram", "mumbai", "noida"]`.
2. **`scoreThreshold: 50` and `reviewThreshold: 50` in DB + seniority/stub caps land at `50–58` (`scorer.ts` L243–299, `context.ts` L478–513):**
   - Live `profile.preferences` in `~/.jobpilot/jobpilot.db` has `scoreThreshold: 50` and `reviewThreshold: 50` (diverging from code defaults `75` / `55`).
   - Every job capped by `Seniority mismatch` (`55`), `Stub/truncated JD (< 120 chars)` (`58`), or `High uncertainty (3–5 unknown fields)` (`68`) satisfies `finalScore >= 50` -> `decision: 'apply'` -> `onJobScored` moves it into `pending_approval`.
3. **Unknown experience (`minYears: null`, `seniority: 'unknown'`) silently passes all hard gates (`gates.ts` L156, L330, L358) + LinkedIn card-only stubs (`linkedin.ts` L85):**
   - **47 of the latest 50** pending/scored/applied/skipped jobs have `minYears: null`.
   - `linkedin.ts` L85 stops opening full job details after `detailOpens >= 6` (out of 35 cards), leaving ~80% of LinkedIn jobs as 81–117 char card stubs with zero description years/seniority. All pass gates and score `58` or `68`.
4. **Experience extractor picks minimum year anywhere in text (`extract.ts` L277) + rubric cap string contradicts numeric cap (`scorer.ts` L221 vs L266):**
   - `extractYearsDeterministic` (`extract.ts` L277) sorts matches ascending (`candidates.sort((a, b) => a.min - b.min)`), so `"Staff Machine Learning Engineer, CustomerLake"` (`10+ years` in JD) extracted `minYears: 1, maxYears: 2`.
   - `scorer.ts` L222 appends `"Years gap > tolerance capped at 48"`, while L266 raises the numeric cap to `62` when `candidate.projectCount >= 2` — producing `"Staff Machine Learning Engineer"` with `score: 50`, `dec: "apply"`, and `"Years gap > tolerance capped at 48"` in `capsApplied`.
5. **Role-family classifier mislabels non-tech/manager roles as `'ai_ml'` from company intro boilerplate (`extract.ts` L88–149, L426–441, L663):**
   - `extractRoleFamily` checks title first, then `cleanDescription.slice(0, 600)` in rule array order where `ai_ml` is #1. Mentioning "AI" in Databricks/Figma company boilerplate tags `"Manager, Designer Advocates - Figma Weave"`, `"Strategy & Operations Manager"`, `"Sr. Public Relations Manager"`, and `"Sr. Recruiter"` as `roleFamily: 'ai_ml'`, and L663 blocks LLM extraction from overwriting it.

---

## 2. Live Database Snapshot & Reproduction

### 2.1 Active Profile & Thresholds (`~/.jobpilot/jobpilot.db`)

Query on `profile` (`updated_at: 2026-12-18T19:09:15.979Z`):

- `targetRoles`: `["AI Engineer", "ML Engineer"]`
- `locations`: `["bengaluru", "gurugram", "mumbai", "noida"]`
- `remotePreference`: `"any"`
- `seniority`: `["intern", "entry"]`
- `yearsOfExperience`: `1`
- `maxYearsGap`: `1`
- `countInternshipsAsExperience`: `false`, `countProjectsAsExperience`: `false`
- **`scoreThreshold`: `50`**, **`reviewThreshold`: `50`**, `borderlineBand`: `8`
- **`highRecallMode`: `true`**
- `enabledSources`: `["linkedin"]` (Note: previously enabled `greenhouse`, `ashby`, `lever`, `cuttshort` left rows scored in later runs because `orchestrator.ts` scores queued/new jobs across `listPrioritizedForMatching`).

Job status distribution (`3,024` total rows):
- `rejected_gate`: `2,169`
- `below_threshold`: `518`
- `pending_approval`: `246`
- `scored`: `78`
- `new`: `4`
- `incomplete`: `4`
- `applied`: `2`
- `skipped`: `2`
- `failed`: `1`

Location leak count across `pending_approval` + `scored` (non-India / non-remote):
- `ashby`: `11 / 34` outside India/remote
- `cuttshort`: `8 / 9` outside India/remote
- `greenhouse`: `31 / 37` outside India/remote
- `lever`: `4 / 4` outside India/remote
- `linkedin`: `2 / 239` outside India/remote
- `naukri`: `0 / 1` outside India/remote

Recent run telemetry (`runs` table):
- Run `e45a1f89-b1ed-4fd8-95e6-26503709bcfc` (`2026-12-20T19:30:00Z`): `discovered=35, inserted=6, scored=118, aboveThreshold=11, rejectedGate=69, belowThreshold=107`, `retrievalByStrategy: { exact_skill: 100, semantic_embedding: 120, related_skill: 57, title_expansion: 88, transferable_skill: 109, project_to_job: 24 }`.
- Run `d2985cf1-b1ed-4ad7-9eeb-2d78ece19536` (`2026-12-19T12:30:00Z`): `discovered=35, scored=104, aboveThreshold=6, rejectedGate=82`, `semantic_embedding: 120`.

### 2.2 Reproduction Table — Latest 50 Approval / Scored Jobs (`WHERE status IN ('pending_approval','scored','applied','skipped')`)

| # | Source | Title (Company) | Loc | Query | Desc Len | Extracted (`sen / minY / fam`) | Hard Gate Result | Score / Dec | Why Wrong Job Passed (Verified Evidence) |
|---|---|---|---|---|---:|---|---|---|---|
| 1 | greenhouse | Sr Software Engineer- CXI (databricks) | Mountain View; SF, CA | *(none)* | 7294 | `senior / null / software` | **Bypassed** (`role_mismatch`) | 55 / `apply` | `canHighRecallAdmit` bypassed Gate 4 (`role_mismatch`), skipping Gate 9 (`location_mismatch`) & Gate 7 (`seniority_mismatch`); capped 55 >= `scoreThreshold` (50). |
| 2 | greenhouse | Sr. Specialist Solutions Architect - Platform Security... (databricks) | Paris, France | *(none)* | 6201 | `lead / null / Solutions Architecture` | **Bypassed** (`role_mismatch`) | 55 / `apply` | `canHighRecallAdmit` bypassed Gate 4 (`role_mismatch`), skipping Gate 9 (Paris); capped 55 >= 50. |
| 3 | greenhouse | Staff Machine Learning Engineer (databricks) | San Francisco, CA | *(none)* | 7883 | `lead / 2 / ai_ml` | **Bypassed** (`seniority_mismatch`) | 50 / `apply` | `canHighRecallAdmit` bypassed Gate 7 (`lead` vs `intern,entry`), skipping Gate 9 (SF); `scorer.ts` L222 logged `capped at 48` but L267 raised cap to 62 (`projectCount>=2`), leaving 50 >= 50. |
| 4 | greenhouse | Staff Machine Learning Engineer, CustomerLake (ML/LLM) (databricks) | New York City, NY | *(none)* | 7676 | `lead / 1 / ai_ml` | **Bypassed** (`seniority_mismatch`) | 55 / `apply` | `extract.ts` L277 picked `1-2y` instead of JD's `10+ years`; `canHighRecallAdmit` bypassed Gate 7 (`lead`) & skipped Gate 9 (NYC); capped 55 >= 50. |
| 5 | greenhouse | Staff Software Engineer- CXI (databricks) | Mountain View; SF, CA | *(none)* | 7288 | `lead / null / software` | **Bypassed** (`role_mismatch`) | 55 / `apply` | `canHighRecallAdmit` bypassed Gate 4 (`role_mismatch`) & skipped Gate 9 (US); capped 55 >= 50. |
| 6 | greenhouse | Staff Software Engineer - Money Team (databricks) | Bellevue, WA | *(none)* | 7324 | `lead / null / software` | **Bypassed** (`role_mismatch`) | 53 / `apply` | `canHighRecallAdmit` bypassed Gate 4 (`role_mismatch`) & skipped Gate 9 (Bellevue); capped 55 >= 50 (final 53 >= 50). |
| 7 | greenhouse | Tax Data & Technology Manager (databricks) | San Francisco, CA | *(none)* | 8195 | `manager / 2 / unknown` | **Bypassed** (`role_mismatch`) | 55 / `apply` | Unrelated finance/tax domain bypassed Gate 4 (`role_mismatch`) & skipped Gate 9 (SF); `extractYears` got 2y vs 6+y in JD; capped 55 >= 50. |
| 8 | greenhouse | Manager, Designer Advocates - Figma Weave (figma) | New York, NY | *(none)* | 6999 | `manager / null / ai_ml` | **Bypassed** (`seniority_mismatch`) | 52 / `apply` | Boilerplate `"Figma Weave"`/`AI` caused false `fam=ai_ml`; `canHighRecallAdmit` bypassed Gate 7 (`manager`) & skipped Gate 9 (NY); 52 >= 50. |
| 9 | linkedin | AI/Software Engineer (Applied Systems) | Bengaluru | ML Engineer | 112 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stub (112 chars, `detailOpens>=6`); `unknown` sen/years skipped Gates 7–8; Stub cap 58 >= 50. |
| 10 | linkedin | Machine Learning Engineer - L3 (RZR) | Bengaluru | ML Engineer | 112 | `junior / null / ai_ml` | **Bypassed** (`seniority_mismatch`) | 55 / `apply` | `junior` failed `intern,entry` Gate 7, overridden by `canHighRecallAdmit`; capped 55 >= 50. |
| 11 | linkedin | Machine Learning Engineer (Movate) | Bengaluru | ML Engineer | 113 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stub (113 chars); unknown sen/years skipped Gates 7–8; Stub cap 58 >= 50. |
| 12 | greenhouse | Strategy & Operations Manager - Demand Gen Programs (APJ) (databricks) | Singapore | *(none)* | 10396 | `manager / null / ai_ml` | **Bypassed** (`seniority_mismatch`) | 51 / `apply` | False `fam=ai_ml` from company intro; `canHighRecallAdmit` bypassed Gate 7 (`manager`) & skipped Gate 9 (Singapore); 51 >= 50. |
| 13 | greenhouse | Systems PhD - Software Engineer (databricks) | Bellevue; Seattle, WA | *(none)* | 5741 | `unknown / null / software` | **Bypassed** (`role_mismatch`) | 61 / `apply` | PhD level missed by `extractSeniorityDeterministic`; `role_mismatch` bypassed Gate 4 & skipped Gate 9 (US); uncertainty cap 68 -> 61 >= 50. |
| 14 | linkedin | Artificial Intelligence Engineer (Mstack AI) | Bengaluru | ML Engineer | 106 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stub (106 chars); unknown sen/years; Stub cap 58 >= 50. |
| 15 | linkedin | Machine Learning Engineer (Convin) | Bengaluru | ML Engineer | 96 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stub (96 chars); unknown sen/years; Stub cap 58 >= 50. |
| 16 | linkedin | ML System Software Engineer (Apple) | Bengaluru | MLOps Engineer | 142 | `unknown / null / ai_ml` | Passed (unknowns) | 68 / `apply` | Card-only stub (142 chars); unknown sen/years; Uncertainty cap 68 >= 50. |
| 17 | linkedin | ML Engineer (Credit Saison India) | Bengaluru | MLOps Engineer | 93 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stub (93 chars); Stub cap 58 >= 50. |
| 18 | linkedin | Data Platform Engineer (DigiKey) | Bengaluru | MLOps Engineer | 103 | `unknown / null / backend` | **Bypassed** (`role_mismatch`) | 58 / `apply` | `role_mismatch` bypassed; card stub (103 chars); Stub cap 58 >= 50. |
| 19 | linkedin | Forward Deployment Engineer-Gen AI (Prodapt) | Bengaluru | MLOps Engineer | 81 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stub (81 chars); Stub cap 58 >= 50. |
| 20 | linkedin | 2-MONTH TRAINING -> 100% JOB OPPORTUNITY(Website & App Dev) (OXOO) | Bengaluru | Frontend Engineer | 180 | `unknown / null / unknown` | **Bypassed** (`role_mismatch`) | 68 / `apply` | Training scam/spam; `role_mismatch` bypassed via `highRecallMode`; Uncertainty cap 68 >= 50. |
| 21 | linkedin | Frontend Developer (Recro) | Bengaluru | Frontend Engineer | 159 | `unknown / null / frontend` | **Bypassed** (`role_mismatch`) | 68 / `apply` | `role_mismatch` (`frontend` vs AI/ML) bypassed via `highRecallMode`; 68 >= 50. |
| 22 | linkedin | SDE I - Frontend (React) (Flexiple) | Bengaluru | Frontend Engineer | 107 | `junior / null / frontend` | **Bypassed** (`role_mismatch`) | 55 / `apply` | `role_mismatch` bypassed; capped 55 >= 50. |
| 23 | linkedin | Apprentice (American Express) | Bengaluru | Frontend Engineer | 127 | `intern / null / unknown` | **Bypassed** (`role_mismatch`) | 68 / `apply` | `role_mismatch` (`unknown`) bypassed; Uncertainty cap 68 >= 50. |
| 24–27 | linkedin | 3x Frontend Developer (Ditto, UST, XZerate AI), Assoc SWE (FM) | Bengaluru | Frontend Engineer | 107–113 | `unknown / null / frontend\|software` | **Bypassed** (`role_mismatch`) | 55–58 / `apply` | Frontend/SWE stubs from rotated `Frontend Engineer` query; `role_mismatch` bypassed by `highRecallMode`; 55–58 >= 50. |
| 28–31 | linkedin | AI & Automation Eng (JOOLA), Data Scientist (Weekday), AI Eng (Scoutit, Flexiple) | Bengaluru | ML Engineer | 82–99 | `unknown / null / ai_ml` | Passed (unknowns) | 58 / `apply` | Card-only stubs (82–99 chars); unknown sen/years -> Stub cap 58 >= 50. |
| 32–33 | linkedin | Generative AI Eng (Saaki), AI Eng (Shuru) | Bengaluru | ML Engineer | 181–203 | `unknown / null / ai_ml` | Passed (unknowns) | 68 / `apply` | Short stubs; unknown sen/years -> Uncertainty cap 68 >= 50. |
| 34–35 | linkedin | Data Scientist (Weekday, MyCareernet) | Bengaluru | ML Engineer | 106–173 | `unknown / null / unknown` | **Bypassed** (`role_mismatch`) | 52–68 / `apply` | `role_mismatch` bypassed; unknown sen/years -> 52–68 >= 50. |
| 36 | linkedin | Applied Scientist II (Swiggy) | Bengaluru | ML Engineer | 157 | `unknown / null / unknown` | Passed (unknowns) | 68 / `apply` | `"II"` level not detected as `mid`/`senior`; unknown sen/years; Uncertainty cap 68 >= 50. |
| 37 | linkedin | Risk - Model Risk - Associate (Goldman Sachs) | Bengaluru | ML Engineer | 143 | `junior / null / unknown` | **Bypassed** (`role_mismatch`) | 55 / `apply` | `role_mismatch` (`Model Risk`) bypassed; Seniority cap 55 >= 50. |
| 38 | linkedin | AWS Cloud Engineer (Lakshya Software) | Bengaluru | ML Engineer | 193 | `unknown / null / devops_cloud` | **Bypassed** (`role_mismatch`) | 68 / `apply` | `role_mismatch` (`devops_cloud`) bypassed; 68 >= 50. |
| 39 | linkedin | Engineer Data (Empower India) | Bengaluru | ML Engineer | 92 | `unknown / null / unknown` | **Bypassed** (`role_mismatch`) | 50 / `apply` | `role_mismatch` bypassed; stub cap -> 50 >= 50. |
| 40–45 | linkedin | Data Sci/ML (Infosys), MLOps (Vestas), AI/ML (Foundrings, Populace), Data Sci (NAM), Full Stack AI (Tario) | Bengaluru | ML Engineer | 113–133 | `unknown / null / ai_ml\|unknown` | Passed / Bypassed (`44`) | 58–68 / `apply` | Short stubs / unknown sen+years; score 58–68 >= 50. |
| 46 | linkedin | TOT- AI Build Associate (PwC) | Bengaluru | ML Engineer | 152 | `junior / null / ai_ml` | **Bypassed** (`seniority_mismatch`) | 55 / `apply` | `junior` failed `intern,entry`, overridden by `canHighRecallAdmit`; 55 >= 50. |
| 47–49 | linkedin | ML Researcher (Saturn), Technical Project Builder (Alignerr), Agentic AI/ML Specialists (Retail Insights) | Bengaluru | ML Engineer | 108–180 | `unknown / null / ai_ml` | Passed (unknowns) | 58–68 / `apply` | Card-only stubs; unknown sen/years -> 58–68 >= 50. |
| 50 | linkedin | **EY GDS-Staff-AppSec-AI-Automation-Engineer** (EY) | Bengaluru | ML Engineer | 146 | `lead / null / ai_ml` | **Bypassed** (`seniority_mismatch`) | 55 / `apply` | Detected `lead` (`Staff`), failed Gate 7, **re-admitted by `canHighRecallAdmit`**, capped at 55 -> `55 >= 50` -> `apply`! |

### 2.3 Earlier Digest Items & Skipped / Rejected Samples Observed

- **`agent_digest_items` (#9–#25, scored before `2026-12-18` profile update):** included **`Engineering Manager (Agent Engine)`** @ Perplexity (SF, `score=88`), **`Manager, Customer Success`** @ Anthropic (US, `score=89`), **`Product Lead, Authorization Boost`** @ Stripe (US-Remote, `score=89`), **`Strategic Intelligence Analyst, Weapons and Violent Activities`** @ OpenAI (SF, `score=89`), **`APAC Regional Workplace Manager`** @ Anthropic (Sydney, `score=89`), **`Head of Digital Natives & Startups, ASEAN`** @ Anthropic (Singapore, `score=89`), **`Customer Success Manager`** @ Anthropic (London, `score=89`), **`Partner Sales Manager`** @ Anthropic (SF/NYC, `score=90`). (Note: these historical rows lack `requirements` sub-fields in `snapshot_json` because they predated the current rubric gate schema.)
- **Rejected / `below_threshold` samples (25 latest rows):**
  - `Sr Software Engineer - Agentic Applications (Full Stack)` (Bengaluru, `sen=senior, minY=5, fam=ai_ml`): passed gate because `candidate.projectCount >= 2` or `matchedProjects` wasn't zero (check `extremeGapWithoutProjects`: `5 - 0 = 5`, unless `matchedProjects.length >= 1` bypasses `>= 5` check in `scorer.ts` L601–602!), then scored **`48`** (`below_threshold` against `50`).
  - `Sr. Product Marketing Manager`, `Sr. Regional Marketing Manager`: `fam=ai_ml` (boilerplate false positive!), passed gate or bypassed `seniority_mismatch`, only stopped because LLM gave low skill/role score (`12`, `34` < `50`).
  - `Sr Software Engineer, Infrastructure`, `Sr. Software Engineer - AI Gateway`, `Sr. Software Engineer - Backend`, `Sr. Product Manager`: properly caught as `rejected_gate` ONLY when `extremeGapWithoutProjects` was true (`minYears >= 5` AND `matchedProjects.length === 0`)!

---

## 3. Verification of Suspected Root Causes `(a)`–`(g)`

### Cause `(a)`: Experience filter & seniority settings only change source queries and never reach scoring gates
- **Verdict:** **PARTIALLY CONFIRMED (Secondary; confirmed for programmatic overrides & non-LinkedIn/Naukri scrapers).**
- **Code Evidence:**
  - In `apps/server/src/app.ts` L362–375, `POST /api/runs` *does* persist `body.yearsOfExperience` and `body.seniority` onto `profile.preferences`.
  - However, in `packages/agents/src/orchestrator.ts` L223–230, L260, L313–314, L494–501, when `runOptions.yearsOfExperience` or `runOptions.seniorityOverride` is supplied (e.g., by `start_job_scraping` agent tool or direct `runOnce` calls), `orchestrator.ts` uses them ONLY for `buildDiscoveryQueries` and `sourceRegistry.fetchEnabled`, and passes unmodified `profile` to `scorer.scoreJob`.
  - In `packages/sources/src/adapters/instahyre.ts` L22–25 and `wellfound.ts` L22–25 (plus `greenhouse`, `lever`, `ashby`), `options.yearsOfExperience` and `options.targetSeniorities` are ignored. Even LinkedIn (`packages/sources/src/sources/linkedin/config.ts` L47–72) applies `f_E`/`f_SAL` URL hints softly, while LinkedIn often returns mixed-level cards in search results.
  - Meanwhile `buildDiscoveryQueries` (`packages/sources/src/query-planner.ts` L120–122) weakens negative exclusions when `hasExpanded` is true (`['Staff', 'Principal', 'Director', 'VP']` omits `'Senior'`, `'Lead'`, `'Manager'`) and generates `Frontend Engineer` queries from CV insight even when user `targetRoles` is `['AI Engineer', 'ML Engineer']` — producing LinkedIn `Frontend Developer` and `OXOO Training` cards (DB rows #20–27)!

### Cause `(b)`: Title seniority words (`senior`, `sr`, `lead`, `principal`, `staff`, `manager`, `head`, `director`, `architect`, `vp`) are not used as a gate
- **Verdict:** **PARTIALLY CONFIRMED — Present in `extract.ts`, with specific keyword gaps, AND systematically undone by `canHighRecallAdmit`.**
- **Code Evidence:**
  - `extractSeniorityDeterministic` (`packages/matching/src/extract.ts` L300–337) already maps `intern`, `vp|chief|head\s+of` (`executive`), `engineering manager|manager|director` (`manager`), `principal|staff|distinguished|architect|lead` (`lead`), `senior|sr\.?|sde-iii` (`senior`), `junior|jr\.?|associate|sde-i` (`junior`), and `entry-level|fresher` (`entry`).
  - **Keyword/title gaps found:**
    1. Does NOT detect Roman numerals / level bands like `Applied Scientist II` (DB #36 -> `unknown`), `Engineer III`, `SDE-2`, `SDE-II`, `IC4`/`IC5`, `L4`/`L7`, `Founding`, `Partner`, standalone `Head` (e.g., `Head, Engineering` vs `Head of`), `Associate Director`, or **`Systems PhD`** (DB #13 -> `unknown`).
    2. Maps bare `Product Manager` (`extract.ts` L316) to `mid` cleanly, though `Lead Product Manager` maps to `senior` (`L313`).
    3. Crucially: even on titles where seniority WAS accurately detected (`Sr Software Engineer`, `Staff Machine Learning Engineer`, `Manager, Designer Advocates`, `EY GDS-Staff-AppSec-AI-Automation-Engineer`), **`scorer.ts` L597–621 overrode Gate 7 (`seniority_mismatch`)** whenever `highRecallMode !== false`!

### Cause `(c)`: Years-of-experience extraction fails or is missing, and unknown values pass instead of being flagged/separated
- **Verdict:** **CONFIRMED (Primary Root Cause #2).**
- **Code Evidence:**
  - `gates.ts` L156 (`Unknown fields do NOT auto-reject — they add warnings and lower downstream confidence`), L330 (`if (requirements.seniority !== 'unknown')`), and L358 (`if (requirements.minYears !== null ...)`) skip BOTH seniority and years checks whenever those fields are `null`/`unknown`. In `~/.jobpilot/jobpilot.db`, **47/50** latest pending/scored jobs had `minYears: null`.
  - `linkedin.ts` L85 caps opening full job detail pages to `detailOpens >= 6` (out of 35 fetched cards), leaving 80%+ of LinkedIn rows as 81–117 char title+location+time stubs (`len=81..117` in DB rows #9–11, #14–19, #22, #24–35, #39, #41–49). Those stubs pass all gates with `minYears: null, seniority: 'unknown'` and receive Stub JD cap `58` (`scorer.ts` L244) — which becomes `apply` because `58 >= 50`!
  - `extractYearsDeterministic` (`extract.ts` L277) runs `candidates.sort((a, b) => a.min - b.min)` and picks `candidates[0]` (the **smallest** number anywhere in the text). DB Row #4 (`Staff Machine Learning Engineer, CustomerLake`) states `10+ years` in its JD yet extracted `minYears: 1, maxYears: 2`; DB Row #7 (`Tax Data & Technology Manager`) requires `6+ years` yet extracted `minYears: 2`.
  - `computeRubricSubScores` (`scorer.ts` L221–222 vs L261–269) appends `'Years gap > tolerance capped at 48'` to `capsApplied`, then at L267 sets `capVal = 62` if `candidate.projectCount >= 2`, leaving score `>= 50` (`Staff Machine Learning Engineer`, DB #3 scored `50`).

### Cause `(d)`: Semantic / LLM / High-Recall stage overrides the gates or scores unrelated roles highly
- **Verdict:** **CONFIRMED (#1 Critical Root Cause).**
- **Code & DB Evidence:**
  - `retrieveCandidateJobs` (`packages/matching/src/retrieval.ts` L257–269, L394–400) uses OR-logic across 7 strategies where `semantic_embedding >= 0.35` matches almost every job (`120/120` in recent DB runs).
  - `JobScorer.scoreJob` (`packages/matching/src/scorer.ts` L597–621):
    ```ts
    const softGateTypes = new Set(['role_mismatch', 'seniority_mismatch', 'years_gap']);
    const extremeGapWithoutProjects =
      requirements.minYears !== null &&
      requirements.minYears - candidate.effectiveYears >= 5 &&
      (retrievalSignal?.matchedProjects.length ?? 0) === 0;
    const canHighRecallAdmit =
      prefs.highRecallMode !== false &&
      !gate.passed &&
      softGateTypes.has(gate.gateName ?? '') &&
      Boolean(retrievalSignal?.included) &&
      !extremeGapWithoutProjects;
    ```
    When true, it sets `gate = { passed: true, ... }`.
  - **Double defect:**
    1. It unconditionally bypasses `seniority_mismatch` and `role_mismatch` for `apply` decisions (including `Manager`, `Staff`, `Sr.`, `Frontend`, `Solutions Architect`, `Tax Data Manager`), instead of confining uncertain/adjacent/stretch items to a separate discovery/review view and blocking `'apply'` / `'pending_approval'`.
    2. Because `evaluateHardGates` (`gates.ts` L280, L333, L361) returns on the *first* failing gate, admitting `role_mismatch` (Gate 4) or `seniority_mismatch` (Gate 7) **completely bypasses `work_authorization` (Gate 5), `employment_type` (Gate 6), and `location_mismatch` (Gate 9 at L370)** — explaining all 31/37 US/Paris/Singapore Greenhouse jobs in `pending_approval`!

### Cause `(e)`: Role-family check is too broad or missing, so roles in other fields match on shared keywords
- **Verdict:** **CONFIRMED.**
- **Code & DB Evidence:**
  - `extractRoleFamily` (`packages/matching/src/extract.ts` L88–149, L426–441) checks title patterns first, then `cleanDescription.slice(0, 600)` sequentially where `ai_ml` is the very first entry (`L90`). Non-engineering jobs at AI-heavy companies (`Manager, Designer Advocates - Figma Weave`, `Strategy & Operations Manager`, `Sr. Product Marketing Manager`, `Sr. Public Relations Manager`, `Sr. Recruiter`) contain `"AI"` in their first 600 chars and are tagged `roleFamily: 'ai_ml'`.
  - `extractJobRequirements` (`extract.ts` L663) refuses to let LLM override deterministic `roleFamily !== 'unknown'`, locking in false `'ai_ml'` classifications.
  - Meanwhile `canHighRecallAdmit` bypasses `'role_mismatch'` outright, and `computeRubricSubScores` has **no score cap on `role_mismatch`**, letting Frontend / Cloud / Risk / Data / Architect roles reach `55–68` (`pending_approval`).

### Cause `(f)`: Stale or duplicate settings (dashboard filter, Search Profile, preferences disagree)
- **Verdict:** **CONFIRMED.**
- **Evidence:**
  - Three UI pages edit overlapping parts of `profile.preferences`:
    - `OverviewPage.tsx` L86–101 (`yearsOfExperience`, `seniority`, `maxJobAgeDays`, `enabledSources`)
    - `ProfilePage.tsx` L83–256 (`targetRoles`, `locations`, `yearsOfExperience`, `seniority`, `scoreThreshold`, `highRecallMode`, etc.)
    - `SettingsPage.tsx` L931–935 (`scoreThreshold`, `reviewThreshold`, `borderlineBand`, `dailyProactiveCap`)
  - `db.profile.preferences` currently stores `scoreThreshold: 50, reviewThreshold: 50` (out of sync with code default `75 / 55`).
  - `orchestrator.ts` L223–230 uses `runOptions` for scraping without propagating them to `scorer.scoreJob`.

### Cause `(g)`: Approval threshold lets low or medium scores through
- **Verdict:** **CONFIRMED.**
- **Evidence:**
  - In `~/.jobpilot/jobpilot.db`, `profile.preferences.scoreThreshold = 50` and `reviewThreshold = 50`.
  - `computeRubricSubScores` (`scorer.ts` L290–299) sets `decision = 'apply'` whenever `finalScore >= applyThreshold && !disagreement`.
  - With `applyThreshold = 50`, every `Seniority mismatch` cap (`55`), every LinkedIn `Stub JD` cap (`58`), every `High uncertainty` cap (`68`), and even `Staff Machine Learning Engineer` (`50`) satisfied `finalScore >= 50` -> `decision: 'apply'` -> `onJobScored` (`context.ts` L485–512) created `approvals` rows in `pending_approval`.

---

## 4. Root Fix Blueprint (For Implementation in Phase 4)

1. **Single Source of Truth (Search Profile):** Pass resolved effective preferences (`Search Profile`, including any per-run overrides if used) into BOTH source discovery and `scorer.scoreJob` / `evaluateHardGates`. Keep default `scoreThreshold = 75`, `reviewThreshold = 55`, and add a clear Search Profile sync indicator across `Overview`, `Profile`, and `Settings`.
2. **Non-Short-Circuiting Hard Gates (`evaluateAllHardGates`):** Evaluate **every** hard gate independently (`company_blocked`, `deal_breaker`, `excluded_title_keyword`, `work_authorization`, `employment_type`, **`location_mismatch`**, `role_mismatch`, `seniority_mismatch`, `years_gap`) so `highRecallMode` can **never** bypass `location_mismatch`, `work_authorization`, `company_blocked`, or `deal_breaker`.
3. **Strict Apply vs Wide Discovery:**
   - Reject **unrelated role families** (marketing, recruiting, sales, PR, operations, design advocacy, tax/finance, non-target engineering specialties when strict role targets are set) and **title+intro false `'ai_ml'`** boilerplate BEFORE LLM scoring. Only check `ROLE_FAMILY_RULES` on title + role-summary cues, never generic company mission intros, and add explicit non-engineering role-family rules (`marketing_pr`, `ops_strategy`, `design`, `finance_legal`, `hr_recruiting`).
   - Strengthen `extractSeniorityDeterministic` (`II`, `III`, `IV`, `SDE-2`/`II`, `IC4+`, `L4`–`L7`, `PhD`, standalone `Head`, `Founding`) and `extractYearsDeterministic` (weight qualification/requirement sections properly instead of picking the lowest accidental `1-2y` phrase).
   - **Never** promote `seniority_mismatch`, `years_gap`, or `role_mismatch` jobs to `decision = 'apply'` / `pending_approval`. Even if `highRecallMode` keeps stretch/adjacent items visible for review/discovery, hard-cap their decision to `'review'` / `'discovery'` (status `below_threshold` / discovery bucket, excluded from approval queue and auto-apply).
4. **Explicit `'unverified'` Status & Handling for Unknown Seniority/Years:**
   - When both `seniority === 'unknown'` AND `minYears === null` after deterministic + LLM/title cue extraction, mark the job as **`unverified`** (new flag/status bucket, never `pending_approval`, never auto-applied, shown separately in UI/digest).
   - Raise LinkedIn detail fetching coverage (or flag card-only stubs as `unverified` before entering approvals).
5. **Fix `scorer.ts` L222 vs L267 Cap Inconsistency & Transparent Digest/Card Evidence:**
   - Make `capsApplied` reflect the true applied cap (`62` vs `48`), and show exact evidence lines (`Matched Role`, `Seniority & Years Evidence`, `Key Skills`) in digests and detail cards.
6. **Regression Suite (`fixtures/relevance/`):**
   - Export representative anonymized regression cases from the 50 bad jobs above (`Sr Software Engineer- CXI`, `Sr. Specialist Solutions Architect`, `Staff Machine Learning Engineer`, `Tax Data & Technology Manager`, `Manager, Designer Advocates`, `Strategy & Operations Manager`, `EY GDS-Staff-AppSec-AI-Automation-Engineer`, `Applied Scientist II`, `Systems PhD - Software Engineer`, `OXOO Training`, `Frontend Developer`, `Stub/unknown JD`) plus skip reasons (`too_senior`, `wrong_field`) so CI fails if any senior/unrelated/foreign job passes into `'apply'` or `'pending_approval'`.

---

## 5. Additional Wrong Examples Needed from User

Before Phase 4 implementation, please reply with any additional bad jobs (title + company + where you saw them: Digest, Approvals, or All Jobs) that slipped through recently so we include all of them in `fixtures/relevance/` as permanent CI regression tests.
