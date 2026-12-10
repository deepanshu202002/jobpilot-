# Matching & Discovery Live Diagnosis (`Step 1`)

This diagnosis is based on direct SQLite inspection of the last `100` scored jobs and top `40` (`score >= 50`) jobs in `~/.jobpilot/jobpilot.db`, plus inspection of `packages/matching`, `packages/sources`, `skills/matcher.md`, and `packages/agents`.

---

## 1. Exported Metrics (Last 100 Scored Jobs)

- **Candidate Profile Observed:**
  - `targetRoles`: `["AI Engineer", "ML Engineer"]`
  - `locations`: `["bengaluru", "gurugram", "mumbai", "noida"]` (`remotePreference: "any"`, `workAuthorization: "india"`)
  - `seniority`: `[]` (empty — no target seniority restriction was configured)
  - `yearsOfExperience`: `1` (`2` internship/experience facts, `3` project facts, `1` skill fact, `2` education facts, `1` certification fact, `2` link facts; `1` resume `AI Engineer` with `41` skills)
  - `scoreThreshold`: `50` (configured loose threshold)
- **Score Distribution (last 100 scored rows):**
  - `0–25`: `84`
  - `26–49`: `2`
  - `50–69`: `1`
  - `70–84`: `1`
  - `85–100`: `12`
- **Model & Stage Distribution (last 100 scored rows):**
  - `prefilter-heuristic`: `83`
  - `models/gemini-flash-lite-latest`: `14`
  - `heuristic-truncated-jd`: `3`
  - Statuses: `below_threshold`: `87`, `scored`: `6`, `pending_approval`: `6`, `applied`: `1`
  - Sources: `greenhouse`: `50`, `linkedin`: `23`, `ashby`: `11`, `naukri`: `8`, `instahyre`: `3`, `remoteok`: `2`, `remotive`: `1`, `cuttshort`: `1`, `lever`: `1`
- **70+ High-Score Audit (latest 13 rows with `score >= 70`):**
  - **13 / 13 (`100%`)** of recent `70+` scores came from stubbed list-card descriptions (`descLen = 68..249` chars, e.g., LinkedIn `"ML Engineer"` `68` chars = `85`; `"Junior Python with AI Engineer"` `86` chars = `90`; Naukri `"AI Engineer"` `249` chars = `90`) containing **no real requirements, required years, or skills list**.
- **Top 40 (`score >= 50`) Historical Mismatch Audit:**
  - `Sr. Forward Deployed Engineer (FDE) - Public Sector` (`databricks`, United States + Secret/Top Secret clearance): **`score = 91` (`pending_approval`)** via `prefilter-heuristic`
  - `Applied AI Engineer, Enterprise` (`anthropic`, `Paris, France`, `descLen = 21,358`): **`score = 85` (`pending_approval`)** via `prefilter-heuristic`
  - `Customer Support Engineer` (`vercel`, `Remote - Australia`): **`score = 84`** via `prefilter-heuristic`
  - `Deployment Strategist - AMER Industries` (`databricks`, `United States`): **`score = 83` (`pending_approval`)** via `prefilter-heuristic`

---

## 2. Prompt, Truncation, Model & Threshold Findings

1. **JD Truncation (`desc.slice(0, 12000)`):**
   - `2` of the last `100` jobs exceeded `12,000` chars (`anthropic` at `21,358` chars), silently dropping bottom-of-JD qualifications, experience years, and work-authorization sections.
2. **Stub JDs Passed as Full Matches:**
   - `scorer.ts` only rejected descriptions `< 40` chars, allowing `68–249` char card snippets through to the LLM, which extrapolated `"Strong Match"` (`85–90`) solely from the job title.
3. **All Facts Dumped Unfiltered:**
   - `scorer.ts` sliced `facts.slice(0, 35)` unconditionally instead of retrieving the top relevant facts per job via `FactRetriever`, and did not compute structured experience duration (`months` by role family, separating internships from full-time employment and projects).
4. **Model, Temperature & Uncalibrated Free-Form Score:**
   - Used `models/gemini-flash-lite-latest` at `temperature: 0.1` (instead of `0`) asking the model to invent an opaque single `0–100` integer with no evidence table, no score caps on missing must-haves/years/seniority gaps, and no borderline re-check.
5. **No Dedicated Gate Stage (`rejected_gate`) & No Structured JD Requirements:**
   - All rejections collapsed into generic `below_threshold` (`score: 25`), prefilter allowed high scores on mismatched geo/seniority when heuristic fallback ran, and `minYears` regex missed phrasings (`0-2 years`, `freshers`, non-English/title-implied seniority).
6. **Discovery Queries Too Broad & No Query Precision Tracking:**
   - Adapters queried raw `targetRoles` without role-synonym expansion, negative title terms, or live experience facets (`f_E=` on LinkedIn, `?experience=` on Naukri), and `jobs` did not store `search_query` to measure precision per query.
