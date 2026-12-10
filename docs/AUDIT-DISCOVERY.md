# JobPilot Discovery & Scraping Pipeline — Read-Only Forensic Audit

**Audit Date:** 2026-12-10 (`IST = UTC+05:30`)  
**Scope:** Job discovery, adapter orchestration, pagination, logging/counts, timings, date handling, query generation/matching, deduplication/storage, reliability/scheduling.  
**Constraint:** Strict read-only audit. Zero source files, configs, tests, or the production DB (`C:\Users\deepa\.jobpilot\jobpilot.db`) were modified. All live/cycle runs used an isolated SQLite backup copy in temporary scratch space or read-only inspection.

---

## Top Five Root Causes

1. **Backlog Starvation & Hardcoded `120`-Job Window (`orchestrator.ts:354`, `jobs.repo.ts:543-552`):**  
   Stage 2 (`Matcher`) never scores the jobs just discovered by Stage 1 (`Scout`). Instead, it executes `listRecentByStatus('new', 120)` ordered by **`ORDER BY fetched_at ASC`**. With `1,471` unscored `'new'` backlog rows in SQLite (mostly global Stripe Greenhouse roles), every pipeline run—even when `discovered: 0` or `discovered: 1`—pops the oldest 120 Stripe rows, reports `scored: 120, rejectedGate: 120`, and leaves newly discovered Bengaluru/AI jobs stranded at the tail of `'new'`.
2. **Fabricated `"Today"` Dates on Dateless/Unparseable Cards (`normalize.ts:90-125`, `company-careers.ts:74`, `jobs.repo.ts:191`):**  
   `parseRelativePostedAt(text)` unconditionally falls back to `new Date(now).toISOString()` on empty/unrecognized strings (`""`, `"Unknown"`, `"Dec 4, 2026"`, `"4d ago"`, `"2026-12-09"`), `CompanyCareersSource` hardcodes `new Date().toISOString()`, and `isWithinHours()` returns `true` for `null`/`NaN` dates. Consequently, undated or unparsed postings stamp `posted_at == fetched_at` (`3/3` Instahyre, `1/1` Wellfound, `1/1` Company Careers, `5/140` LinkedIn in prod DB) and bypass all age and "Posted Today" filters.
3. **Deduplication Drift & 400-Row Cross-Portal Blind Spot (`normalize.ts:44-58`, `jobs.repo.ts:59-83`):**  
   `computeDedupeHash` hashes `location` alongside `(company, title, canonicalUrl)`, so upstream location string edits create duplicate rows (`greenhouse` Anthropic `5500928008` in DB). Cross-portal `(company, title)` matching in `upsertByDedupeHash` only scans the **400 most recent rows** (`LIMIT 400`), leaving `2,468 / 2,868` (`86%`) of the DB unchecked and allowing 2–4x duplicates (`databricks`, `anthropic`, `fujitsu`).
4. **Telemetry Overwrites & Re-Scan Inflation (`list-collector.ts:587-603`, `registry.ts:59-80`):**  
   `ListCollector.addCards` increments `cardsSeen` on every scroll pass over all visible/overlapping DOM cards (`400` cardsSeen for `24` Cutshort jobs; `219` cardsSeen for `35` LinkedIn jobs; `50` hydrated cards becoming `23`/`25` unique IDs on page 1). Furthermore, `SourceRegistry` overwrites its own deduplicated `newCount` with `source.getLastRunStats()`, causing `sum(sources[*].newJobs)` (`137`) to disagree with `stats.discovered` (`134`) in the same run (and `24` vs `21` in prod run `307dd851`).
5. **Single-Keyword Truncation & Fragile Browser Adapters (`linkedin.ts:52`, `naukri.ts:46`, `cuttshort.ts:28`, `list-collector.ts:654`, `selectors.ts`):**  
   `buildDiscoveryQueries` expands `AI Engineer, ML Engineer` into 6 queries, yet 7 of 9 active adapters (all 6 browser sources + `remotive` + `jobicy`) only query `options.keywords[0]`. Meanwhile, `Naukri` returns HTTP `403` headless (which `ListCollector` treats as `SelectorDriftError` after waiting 9s instead of failing fast on 403), `Cuttshort` never opens detail descriptions because `CUTTSHORT_SELECTORS.detailDescription` is missing, and `Instahyre`/`Wellfound`/`CompanyCareers` still use legacy `scrapeFirstPage` without `ListCollector`, `Pacer`, or `SelectorDriftError` (`Instahyre` returned `0` jobs silently).

---

## Section A: Map the Pipeline

### A.1 Registered Source Adapters & Activation State

Default HTTP/API adapters are registered in `packages/sources/src/registry.ts:107-122` (`createDefaultSourceRegistry`), while browser and Gmail adapters are appended in `apps/server/src/context.ts:293-310, 358-359`. Note that any direct caller of `createDefaultSourceRegistry` outside `createServerContext` omits all browser and mail sources.

Production configuration inspected in `C:\Users\deepa\.jobpilot\jobpilot.db`:

- `profile.preferences.enabledSources`: `["linkedin"]`
- `settings.linkedin_enabled`: `{"enabled":true}`
- `settings.naukri_enabled`: **missing** (defaults `false`)
- `settings.sources_config`: `{"greenhouseBoards":["anthropic","stripe","scaleai","databricks","figma","discord","vercel"],"leverSites":["palantir","zoox"],"ashbyBoards":["openai","perplexity","linear","cohere","elevenlabs"],"adzunaQueries":["ai engineer","machine learning engineer"],"careerUrls":["https://mistral.ai/careers"]}`
- Gmail (`gmail_credentials` / tokens): **absent** (`GmailClient.isConfigured() === false`)
- `ADZUNA_APP_ID` / `ADZUNA_APP_KEY`: **unset** in process environment

| Source ID         | Class / File                                                                   | Where Registered  | Production Config Status                             | Strategy / Mechanism                      |
| ----------------- | ------------------------------------------------------------------------------ | ----------------- | ---------------------------------------------------- | ----------------------------------------- |
| `greenhouse`      | `GreenhouseSource` (`packages/sources/src/adapters/greenhouse.ts:22`)          | `registry.ts:112` | Off in `enabledSources` (7 boards configured)        | REST JSON (`List` + HTML content)         |
| `lever`           | `LeverSource` (`packages/sources/src/adapters/lever.ts:25`)                    | `registry.ts:113` | Off in `enabledSources` (2 sites configured)         | REST JSON                                 |
| `ashby`           | `AshbySource` (`packages/sources/src/adapters/ashby.ts:24`)                    | `registry.ts:114` | Off in `enabledSources` (5 boards configured)        | REST JSON                                 |
| `adzuna`          | `AdzunaSource` (`packages/sources/src/adapters/adzuna.ts:25`)                  | `registry.ts:115` | Off in `enabledSources` (no API keys set)            | REST JSON (`results_per_page=20`, page 1) |
| `remotive`        | `RemotiveSource` (`packages/sources/src/adapters/remotive.ts:24`)              | `registry.ts:116` | Off in `enabledSources`                              | REST JSON (`?limit=30`)                   |
| `arbeitnow`       | `ArbeitnowSource` (`packages/sources/src/adapters/arbeitnow.ts:22`)            | `registry.ts:117` | Off in `enabledSources`                              | REST JSON (page 1 dump + local filter)    |
| `himalayas`       | `HimalayasSource` (`packages/sources/src/adapters/himalayas.ts:26`)            | `registry.ts:118` | Off in `enabledSources`                              | REST JSON (`?limit=30`, local filter)     |
| `jobicy`          | `JobicySource` (`packages/sources/src/adapters/jobicy.ts:23`)                  | `registry.ts:119` | Off in `enabledSources`                              | REST JSON (`?count=25&tag=...`)           |
| `remoteok`        | `RemoteOkSource` (`packages/sources/src/adapters/remoteok.ts:26`)              | `registry.ts:120` | Off in `enabledSources`                              | REST JSON (`/api` dump + local filter)    |
| `naukri`          | `NaukriSource` (`packages/sources/src/adapters/naukri.ts:11`)                  | `context.ts:293`  | Disabled (`naukri_enabled` missing)                  | `ListCollector` (persistent Chrome)       |
| `cuttshort`       | `CuttshortSource` (`packages/sources/src/adapters/cuttshort.ts:8`)             | `context.ts:300`  | Off in `enabledSources` (selectable via UI)          | `ListCollector` (persistent Chrome)       |
| `instahyre`       | `InstahyreSource` (`packages/sources/src/adapters/instahyre.ts:6`)             | `context.ts:301`  | Off in `enabledSources` (selectable via UI)          | Legacy `scrapeFirstPage`                  |
| `wellfound`       | `WellfoundSource` (`packages/sources/src/adapters/wellfound.ts:6`)             | `context.ts:302`  | Off in `enabledSources` (selectable via UI)          | Legacy `scrapeFirstPage`                  |
| `company-careers` | `CompanyCareersSource` (`packages/sources/src/adapters/company-careers.ts:15`) | `context.ts:303`  | Off in `enabledSources` (1 `careerUrl`)              | Legacy `scrapeFirstPage`                  |
| `linkedin`        | `LinkedInJobsSource` (`packages/sources/src/adapters/linkedin.ts:13`)          | `context.ts:304`  | **Enabled** in `enabledSources` & `linkedin_enabled` | `ListCollector` (persistent Chrome)       |
| `gmail-alerts`    | `GmailAlertsSource` (`packages/mail/src/alert-parser.ts:11`)                   | `context.ts:359`  | Unconfigured (`GmailClient` false)                   | Gmail message parser (`UNVERIFIED` live)  |

### A.2 Execution Stage Order & Call Graph

1. **Trigger / Scheduler:**
   - Cron: `apps/server/src/index.ts:36-44` (`ctx.scheduler.schedule('pipeline', cronExpr, () => ctx.triggerRun?.('schedule'))`, currently `0 * * * *`). Calls `ctx.startRun('schedule')` -> `orchestrator.runOnce('schedule')`.
   - Manual UI/API: `apps/server/src/app.ts:339-384` (`POST /api/runs`) -> `ctx.startRun('manual', runOpts)`. UI portal filter overrides `sourcesOverride` in `runOpts`.
   - CLI: `apps/cli/src/index.ts:372` -> `ctx.orchestrator.runOnce('manual')`.
2. **Stage 1 — Query Planning (`orchestrator.ts:189-198`):**  
   Calls `buildDiscoveryQueries()` (`query-planner.ts:46`) -> produces `cleanQueries` (capped at `6`) and `negativeTerms`.
3. **Stage 1 — Fetch, Pagination, Normalize, Source Date Filter (`orchestrator.ts:243-280` -> `registry.ts:34-104`):**  
   `SourceRegistry.fetchEnabled()` loops **sequentially** over `activeSources`:
   - Adapter generates URL(s), enforces `PolicyGuard.assertAllowedUrl` / `assertAllowedJobUrl`, fetches JSON or launches Chrome via `PersistentBrowserJobScraper`, handles pagination/scrolling, normalizes dates (`isWithinHours` or `parseRelativePostedAt`), and computes `dedupeHash`.
   - `SourceRegistry` collapses fetched items across adapters by `(seenHashes || computeRoleSignature(company, title))` (`registry.ts:60-68`).
4. **Stage 1 — Orchestrator Age Filter & Persist (`orchestrator.ts:313-341`):**
   - Computes `ageCutoffMs = Date.now() - effectiveMaxAgeDays * 86_400_000`.
   - Drops items with parseable `item.postedAt < ageCutoffMs` (`staleSkipped`).
   - Persists each remaining item individually via `jobRepo.upsertByDedupeHash(item)` (`jobs.repo.ts:59-115`), emitting `job.updated` SSE on insert.
5. **Stage 2 — Fetch Backlog Queue, Hard Gates, Score, Tailor (`orchestrator.ts:354-485`):**
   - Calls `jobRepo.listRecentByStatus('new', 120)` (**NOT** filtered by `runId` or newly inserted jobs!).
   - For each job: `JobScorer.scoreJob()` (`scorer.ts:367`) -> `extractJobRequirements()` (`extract.ts`, deterministic rules + LLM fallback cached by `dedupe_hash`) -> `selectBestResume()` -> `evaluateHardGates()` (`gates.ts:150`). If gated out: `status = 'rejected_gate'`. Else retrieves top-15 facts -> LLM Pass 1 (`temperature: 0`) -> `computeRubricSubScores()` -> optional Pass 2 if within `borderlineBand` (`±8`) -> updates job to `'scored'` or `'below_threshold'`. If `'scored'`, invokes `hooks.onJobScored` (tailoring + approval request).

```text
Scheduler / POST /api/runs / CLI
  └─> PipelineOrchestrator.runOnce(trigger, runOptions) [packages/agents/src/orchestrator.ts:86]
        ├─> RunLock.acquire(run.id) & RunRepository.createRun()
        ├─> buildDiscoveryQueries() [packages/sources/src/query-planner.ts:46]
        ├─> SourceRegistry.fetchEnabled(activeSources, opts) [packages/sources/src/registry.ts:34]
        │     ├─> [HTTP Adapters] fetchJsonWithRetry() ─> isWithinHours() ─> computeDedupeHash()
        │     ├─> [LinkedIn/Naukri/Cutshort] PersistentBrowserJobScraper.withBrowserPage()
        │     │     └─> ListCollector.collect() ─> Pacer ─> extractCardsFromDomSpec() ─> parseRelativePostedAt()
        │     ├─> [Instahyre/Wellfound/Careers] PersistentBrowserJobScraper.scrapeFirstPage()
        │     └─> Cross-source dedupe Set(dedupeHash, company|title) ─> telemetry overwrite bug!
        ├─> Orchestrator post-filter: parse(item.postedAt) < ageCutoffMs ─> staleSkipped
        ├─> JobRepository.upsertByDedupeHash(item) [packages/db/src/repositories/jobs.repo.ts:59]
        │     ├─> SQLite lookup WHERE dedupe_hash = ?
        │     └─> Cross-portal normalized (company, title) scan over LIMIT 400 newest rows -> INSERT INTO jobs
        └─> JobRepository.listRecentByStatus('new', 120) [jobs.repo.ts:543] (ASC fetched_at!)
              └─> JobScorer.scoreJob() ─> extractJobRequirements() ─> evaluateHardGates() ─> LlmService.completeJson() ─> job_scores + UPDATE jobs.status
```

---

## Section B: Sources & Pagination

### B.1 Per-Source Request Parameters, Pagination, Stop Conditions & Limits

| Source                                            | Exact URL / Params Built                                                                                                                  | Page Size & Limit Config                                         | Pagination Method & Query Limit                                                                                    | Age Cutoff Applied                                                              | Error Handling / Retry / Partial Failure                                                                                               |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `greenhouse` (`greenhouse.ts:39-48`)              | `https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true`                                                                     | All jobs on board (unbounded per board)                          | Single request/board across `config.greenhouseBoards`                                                              | `isWithinHours(updated_at)` (`updated_at` reflects any edit, not publish date!) | `fetchJsonWithRetry` (`retries=2`). One failing board rejects entire adapter.                                                          |
| `lever` (`lever.ts:42-52`)                        | `https://api.lever.co/v0/postings/{slug}?mode=json`                                                                                       | All jobs on site                                                 | Single request/site across `config.leverSites`                                                                     | `isWithinHours(createdAt)`                                                      | `fetchJsonWithRetry` (`retries=2`). Partial board loop aborts on error.                                                                |
| `ashby` (`ashby.ts:41-50`)                        | `https://api.ashbyhq.com/posting-api/job-board/{slug}`                                                                                    | All jobs on board                                                | Single request/board across `config.ashbyBoards`                                                                   | `isWithinHours(publishedAt)`                                                    | `fetchJsonWithRetry` (`retries=2`). Aborts loop on single board error.                                                                 |
| `adzuna` (`adzuna.ts:43-65`)                      | `https://api.adzuna.com/v1/api/jobs/{country}/search/1?app_id=...&app_key=...&what={q}&results_per_page=20&content-type=application/json` | `results_per_page=20`, page 1 only (`search/1`)                  | `config.adzunaQueries` or `keywords.slice(0, 3)`                                                                   | `isWithinHours(created)`                                                        | Returns `[]` silently if keys unset; `fetchJsonWithRetry` on active queries.                                                           |
| `remotive` (`remotive.ts:35-48`)                  | `https://remotive.com/api/remote-jobs?search={kw0}&limit=30`                                                                              | `limit=30` (API cap)                                             | Single request using **`keywords[0]` only**                                                                        | `isWithinHours(publication_date)`                                               | `fetchJsonWithRetry` (`retries=2`).                                                                                                    |
| `arbeitnow` (`arbeitnow.ts:33-69`)                | `https://www.arbeitnow.com/api/job-board-api` (always page 1)                                                                             | API dumps ~300; capped at `out.length >= 25`                     | Page 1 only; local substring check over `keywords`                                                                 | `createdMs >= cutoffMs` (skips check if `createdMs` null!)                      | `fetchJsonWithRetry` (`retries=2`).                                                                                                    |
| `himalayas` (`himalayas.ts:37-56`)                | `https://himalayas.app/jobs/api?limit=30` (API returned 20)                                                                               | `limit=30`                                                       | Page 1 only; local substring match over `keywords`                                                                 | **None** in adapter!                                                            | `fetchJsonWithRetry`; passes raw `pubDate` string unnormalized.                                                                        |
| `jobicy` (`jobicy.ts:34-45`)                      | `https://jobicy.com/api/v2/remote-jobs?count=25&tag={kw0}`                                                                                | `count=25`                                                       | Single request using **`keywords[0]` only**                                                                        | `isWithinHours(pubDate)`                                                        | `fetchJsonWithRetry`; passes raw `pubDate` string (`null` if empty).                                                                   |
| `remoteok` (`remoteok.ts:37-79`)                  | `https://remoteok.com/api`                                                                                                                | All ~100 items; stops at `out.length >= 25`                      | Single dump; local substring check over `keywords`                                                                 | `isWithinHours(date)`                                                           | `fetchJsonWithRetry`.                                                                                                                  |
| `linkedin` (`sources/linkedin/config.ts:26-100`)  | `https://www.linkedin.com/jobs/search-results/?keywords={kw0+city}&f_TPR={r86400\|r604800\|r2592000}&f_SAL=...&f_E=...` (`&start=25` p2)  | `pageSize=25`, `maxPages=2`, `maxItems=35`, detail opens max `6` | **`keywords[0]` only**, 1st non-remote city only. Strategy: `['inner_scroll','load_more_button','url_pagination']` | URL `f_TPR` + card `parseRelativePostedAt`                                      | Challenge/429/timeout -> notify & break; page 1 `0` cards throws `SelectorDriftError` (leaving `this.lastStats` null!).                |
| `naukri` (`sources/naukri/config.ts:4-62`)        | `https://www.naukri.com/{kw0}-jobs-in-{city}?jobAge={<=30}&experience={y}` (p2 `-{pageNum}`)                                              | `pageSize=20`, `maxPages=2`, `maxItems=30`, detail opens max `6` | **`keywords[0]` only**, 1st city only. Strategy: `['url_pagination','window_scroll']`                              | URL `jobAge` + card `parseRelativePostedAt`                                     | **HTTP 403 not handled in `ListCollector`!** Waits 9s then throws `SelectorDriftError`. Disabled state logs `stopReason: 'daily_cap'`. |
| `cuttshort` (`sources/cuttshort/config.ts:32-62`) | `https://cutshort.io/jobs/{mappedRoleSlug}-in-{citySlug}?page={N}` (Note: `AI Engineer` maps to `datascience-jobs`)                       | `pageSize=50`, `maxPages=2`, `maxItems=40`, `noGrowthLimit=3`    | **`keywords[0]` only**, 1st city only. Strategy: `['inner_scroll','url_pagination']`                               | None in URL; card `parseRelativePostedAt`                                       | `detailDescription` missing in `CUTTSHORT_SELECTORS`, so `shouldOpenDetail` is never called (`0` detail opens).                        |
| `instahyre` (`instahyre.ts:16-55`)                | `https://www.instahyre.com/search-jobs/?q={kw0}`                                                                                          | `limit=15`, `scrollSteps=5`                                      | **`keywords[0]` only**, page 1 via `scrapeFirstPage`                                                               | `parseRelativePostedAt(c.snippet)` (all fabricated to `now`!)                   | Silent `return []` on 0 cards (`SelectorDriftError` never raised).                                                                     |
| `wellfound` (`wellfound.ts:16-55`)                | `https://wellfound.com/role/r/{kw0-slug}`                                                                                                 | `limit=15`, `scrollSteps=5`                                      | **`keywords[0]` only**, page 1 via `scrapeFirstPage`                                                               | `parseRelativePostedAt(c.snippet)`                                              | Silent `return []` on 0 cards.                                                                                                         |
| `company-careers` (`company-careers.ts:25-81`)    | `config.careerUrls.slice(0, 10)`                                                                                                          | `limit=25` scraped, `slice(0, 15)` returned/URL                  | 10 career URLs max via `scrapeFirstPage`                                                                           | **None** (`postedAt = new Date().toISOString()` always!)                        | Any failing URL throws out of loop.                                                                                                    |

### B.2 Live Dry-Capped Source Execution Results (`maxAgeDays=30`, 1 board/query each)

Executed via `audit_dates_and_sources.mjs` (API sources) and `audit_browser_sources.mjs` (browser/mail sources, headless persistent Chrome profile with fresh in-memory budget):

| Source                           | Nav/HTTP Calls                     | Status / Outcome                          | Raw Items (`API / DOM`)                                    | Returned `NormalizedJob[]` | Elapsed  | Key Observation / Defect                                                                                    |
| -------------------------------- | ---------------------------------- | ----------------------------------------- | ---------------------------------------------------------- | -------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `greenhouse` (`anthropic`)       | 1 HTTP GET                         | `200`                                     | `692`                                                      | **`692`**                  | `1.27s`  | Returns all 692 Anthropic roles because `updated_at` is within 30d; unmanageable backlog volume.            |
| `lever` (`palantir`)             | 1 HTTP GET                         | `200`                                     | `309`                                                      | `11`                       | `2.65s`  | 298 stale jobs filtered by `isWithinHours(createdAt)`.                                                      |
| `ashby` (`openai`)               | 1 HTTP GET                         | `200`                                     | `883`                                                      | `294`                      | `0.50s`  | 589 filtered by `publishedAt`.                                                                              |
| `adzuna`                         | `0`                                | Skipped silently                          | `0`                                                        | `0`                        | `0.00s`  | Unconfigured API keys return `[]` with `0` errors/warnings (`UNVERIFIED` live API schema).                  |
| `remotive` (`AI Engineer`)       | 1 HTTP GET                         | `200`                                     | `14`                                                       | `13`                       | `0.19s`  | Only uses `keywords[0]`.                                                                                    |
| `arbeitnow`                      | 1 HTTP GET                         | `200`                                     | `300`                                                      | `3`                        | `0.47s`  | Single-page dump filtered locally.                                                                          |
| `himalayas`                      | 1 HTTP GET                         | `200`                                     | `20`                                                       | **`0`**                    | `0.20s`  | API returned 20 instead of requested 30; 0 matched keywords locally.                                        |
| `jobicy` (`AI Engineer`)         | 1 HTTP GET                         | `200`                                     | `25`                                                       | `25`                       | `0.65s`  | Only uses `keywords[0]`.                                                                                    |
| `remoteok`                       | 1 HTTP GET                         | `200`                                     | `101`                                                      | `3`                        | `1.87s`  | 98 eliminated by `isWithinHours` or keyword filter.                                                         |
| `gmail-alerts`                   | `0`                                | Unconfigured                              | `0`                                                        | `0`                        | `0.00s`  | `GmailClient.isConfigured() === false` (`UNVERIFIED` live Gmail HTML parsing).                              |
| `naukri` (default off)           | `0`                                | `daily_cap` (`Naukri module is disabled`) | `0`                                                        | `0`                        | `0.00s`  | Disabled state mislabeled `stopReason: 'daily_cap'` (`naukri.ts:37`).                                       |
| `naukri` (opt-in on)             | 1 `page.goto`                      | **`403`** -> **`SelectorDriftError`**     | `0`                                                        | `0`                        | `10.4s`  | Blocked with HTTP 403; waited 9s hydration then threw `SelectorDriftError`; `this.lastStats` left `null`!   |
| `cuttshort`                      | 2 `page.goto`                      | `200` (`exhausted`)                       | `400 cardsSeen` (`50+50` DOM)                              | `24`                       | `44.9s`  | `page 1: 50 hydrated -> 23 new` (54% selector/ID overlap!); `0` detail opens (`detailDescription` missing). |
| `instahyre`                      | 1 `page.goto`                      | `OK(scrapeFirstPage)`                     | `raw=0` (`link-fallback`)                                  | **`0`**                    | `19.1s`  | Silent `0` jobs returned; no `SelectorDriftError` raised.                                                   |
| `wellfound`                      | 1 `page.goto`                      | `OK(scrapeFirstPage)`                     | `raw=29` (`card-selector`)                                 | `15`                       | `9.8s`   | Legacy `scrapeFirstPage`; in prod run `86bf473d`, 14/15 collapsed as internal duplicates.                   |
| `company-careers` (`mistral.ai`) | 1 `page.goto`                      | `OK(scrapeFirstPage)`                     | `<=25`                                                     | `4`                        | `7.9s`   | All 4 jobs stamped `postedAt = now` (`company-careers.ts:74`).                                              |
| `linkedin` (opt-in on)           | 7 `page.goto` (1 list + 6 details) | `200` (`max_items`)                       | `219 cardsSeen` (`50` p1 DOM -> `25` unique + `10` scroll) | `35`                       | `260.6s` | Hit `max_items=35` on 1 page + 3 scrolls + 6 detail pages (`~4m20s` for 1 query).                           |

---

## Section C: Logs & Counts (Origin of Literal `120` & Full Cycle Reconciliation)

### C.1 Origin of Logged Counts & Constants

1. **Why runs always log `scored: 120, rejectedGate: 120, belowThreshold: 120`:**  
   In `packages/agents/src/orchestrator.ts:354`, Stage 2 does **not** select jobs inserted in the current run:
   ```ts
   // Stage 2: Matcher
   const newJobs = this.deps.jobRepo.listRecentByStatus('new', 120);
   ```
   And `listRecentByStatus` (`packages/db/src/repositories/jobs.repo.ts:543-552`) queries `ORDER BY fetched_at ASC LIMIT 120`. Because `~/.jobpilot/jobpilot.db` has **`1,471` unscored `'new'` backlog rows** (`greenhouse` / `ashby` from earlier multi-board runs), EVERY recent production run—including runs with `discovered: 0` (`a93f15f6`, `f3a61a57`, `1e223873`) and `discovered: 1` (`86bf473d`)—always processes `120` old `greenhouse` (`stripe`) rows and outputs `scored: 120, rejectedGate: 120`.
2. **All other literals / caps found (`git grep`):**
   - `20`: `adzuna.ts:55` (`results_per_page=20`), `naukri/config.ts:43` (`pageSize`).
   - `25`: `arbeitnow.ts:69`, `jobicy.ts:35`, `remoteok.ts:78`, `linkedin/config.ts:84`, `company-careers.ts:41`.
   - `30`: `remotive.ts:36-37`, `himalayas.ts:37`, `naukri/config.ts:45` (`maxItems`), `generic/config.ts:22`.
   - `35`: `linkedin/config.ts:86` (`maxItems`).
   - `40`: `cuttshort/config.ts:49` (`maxItems`), `list-collector.ts:545` default `maxItems`.
   - `15`: `instahyre.ts:26`, `wellfound.ts:26`, `company-careers.ts:57` (`.slice(0, 15)`).
   - `6`: `query-planner.ts:53` (`maxQueries=6`), `linkedin/naukri/cuttshort` adapters (`detailOpens >= 6`).
   - `400`: `jobs.repo.ts:73` (`upsertByDedupeHash` cross-portal `.limit(400)` scan).

### C.2 Discrepancies in `runs.stats.sources[id]`

In `packages/sources/src/registry.ts:56-80`:

```ts
const fetched = await source.fetchRecent(options);
counts[id] = fetched.length;
// ... cross-source seenHashes/seenSignatures loop computes (newCount, dupCount) ...
const sourceStats = source.getLastRunStats?.();
telemetry[id] = sourceStats ?? { siteId: id, ..., cardsSeen: fetched.length, newJobs: newCount, duplicates: dupCount, ... };
```

- **API & Legacy sources** (`sourceStats` is `undefined`): `registry` synthesizes `pagesVisited: 1`, `scrollGestures: 0`, `cardsSeen: fetched.length`, `newJobs: newCount`, `duplicates: dupCount`, `browsingSeconds: Math.round((Date.now()-tStart)/1000)`. Note `cardsSeen` here is NOT raw HTTP cards (`309`, `300`, `101`), it is post-adapter-filter count!
- **`ListCollector` sources (`linkedin`, `cuttshort`, `naukri`)**: `source.getLastRunStats()` returns `ListCollector`'s raw `stats`, **overwriting** `registry`'s cross-source `newCount`/`dupCount`, and counting every repeated DOM scan in `addCards` (`list-collector.ts:588`: `stats.cardsSeen += 1; if (collected.has(rc.stableId)) stats.duplicates += 1`).

### C.3 Live Full Discovery Cycle Reconciliation (`audit_full_cycle.mjs`, temp DB snapshot `b213fbfc`)

Ran `PipelineOrchestrator.runOnce('manual', { sourcesOverride: ['lever', 'remotive', 'jobicy', 'himalayas', 'arbeitnow', 'remoteok', 'cuttshort', 'linkedin'], maxAgeDays: 30, visibleBrowser: false })` on a snapshot of `~/.jobpilot/jobpilot.db`:

| Portal                          |     Raw HTTP / DOM Items | Adapter Returned (`counts[id]`) | Registry Cross-Dedupe (`newCount`) |  Reported `sources[id].newJobs` |     Reported `cardsSeen` | Orchestrator `staleSkipped` | DB `inserted` (`upsertInserted`) | Already-In-DB `upsertDupSkipped` | Stage 2 Scored From This Portal |
| ------------------------------- | -----------------------: | ------------------------------: | ---------------------------------: | ------------------------------: | -----------------------: | --------------------------: | -------------------------------: | -------------------------------: | ------------------------------: |
| `lever` (`palantir` + `zoox`)   |        `309 + 251 = 560` |                            `70` |                    `66` (`4` dups) |                            `66` |                     `70` |                         `0` |                             `13` |                             `53` |                             `0` |
| `remotive`                      |                     `14` |                            `13` |                               `13` |                            `13` |                     `13` |                         `0` |                              `0` |                             `13` |                             `0` |
| `jobicy`                        |                     `25` |                            `25` |                               `25` |                            `25` |                     `25` |                         `0` |                             `25` |                              `0` |                             `0` |
| `himalayas`                     |                     `20` |                             `0` |                                `0` |                             `0` |                      `0` |                         `0` |                              `0` |                              `0` |                             `0` |
| `arbeitnow`                     |                    `300` |                            `10` |                     `6` (`4` dups) |                             `6` |                     `10` |                         `0` |                              `6` |                              `0` |                             `0` |
| `remoteok`                      |                    `101` |                             `3` |                                `3` |                             `3` |                      `3` |                         `0` |                              `2` |                              `1` |                             `0` |
| `cuttshort`                     |  `2` pages (`50+50` DOM) |                            `24` |                **`21`** (`3` dups) |         **`24`** _(overwrite!)_ | **`400`** _(8x re-scan)_ |                         `0` |                              `0` |                             `21` |                             `0` |
| `linkedin`                      |        `0` (`daily_cap`) |                             `0` |                                `0` |                             `0` |                      `0` |                         `0` |                              `0` |                              `0` |                             `0` |
| **`greenhouse` (unrequested!)** |                      `—` |                             `—` |                                `—` |                             `—` |                      `—` |                         `—` |                              `—` |                              `—` |     **`120`** _(FIFO backlog!)_ |
| **TOTAL**                       | `1,020` HTTP + `100` DOM |                           `145` |           **`134`** (`discovered`) | **`137`** _(mismatches `134`!)_ |                    `521` |                         `0` |                         **`46`** |                             `88` |     **`120`** (`rejected_gate`) |

**SQLite Row Reconciliation (`audit-temp.db`):**

- `jobs` BEFORE: `2,868` -> AFTER: `2,914` -> **Delta: `+46`** (matches `stats.inserted = 46`).
- `jobs` status delta: `new`: `1471 -> 1397` (`+46 - 120 = -74`); `rejected_gate`: `1093 -> 1213` (`+120`).
- **Observed bug proved live:** `sum(telemetry[*].newJobs) = 137 != stats.discovered = 134` because Cutshort dropped 3 duplicate `(company, title)` signatures inside `registry.ts:60-68`, yet `telemetry.cuttshort` overwrote `newCount` (`21`) with `24`. Meanwhile all `46` newly inserted rows remained `'new'` while Stage 2 gated `120` old `greenhouse` Stripe rows!

---

## Section D: Timings

### D.1 Duration Formulas & Hardcoded/Mislabeled Values

| Location                                               | Metric                                   | Unit & Formula                                                                                   | Bug / Anomaly                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registry.ts:78, 96`                                   | `browsingSeconds` (API/legacy adapters)  | `Math.max(0, Math.round((Date.now() - tStart) / 1000))`                                          | Synthesized wall time labeled as "browsing seconds" even for JSON HTTP calls (e.g., `lever` took `34s` downloading Palantir+Zoox JSON -> logged `browsingSeconds=34`).                                                                                                           |
| `pacing.ts:144-160`                                    | `Pacer.endSession` `browsingSeconds`     | `Math.max(1, Math.round((now - this.sessionStartedMs) / 1000))` (accumulated as integer seconds) | Consistent (`ms -> s`), EXCEPT `Math.max(1, ...)` bills `1s` minimum even if `0ms` elapsed inside session. `pausedAt` not excluded; if aborted via `RunCancelledError`, `ListCollector`'s `finally` writes `browsingSeconds` only on `pagesVisited`.                             |
| `linkedin.ts:139`, `naukri.ts:130`, `cuttshort.ts:113` | `browsingSeconds` (legacy fallback path) | Hardcoded literals **`3`**, **`4`**, **`5`**                                                     | Completely fabricated if `withBrowserPage` is unavailable (`scrapeFirstPage` path).                                                                                                                                                                                              |
| `apps/server/src/app.ts` + `runs.repo.ts:39-47`        | Run total duration                       | `finished_at` ISO minus `started_at` ISO                                                         | `startRun` (`context.ts:457-471`) fires async promise in background; HTTP `POST /api/runs` returns `202` in ~5ms immediately. `approvalManager.setOnApproved` (`context.ts:331-356`) also fires unawaited background `void applicationRunner.applyToJob()`, outside run timings. |
| `apps/server/src/index.ts:58`                          | HTTP server `requestTimeout`             | `360_000` ms (`6 min`)                                                                           | Normal `ListCollector` runs (`linkedin` took `260.6s` for 1 query) + multi-portal runs easily exceed `360s`, safe for `/api/runs` (async 202), risky for any synchronous wait endpoints.                                                                                         |

### D.2 Wall-Clock Comparison (`audit_full_cycle.mjs`, `b213fbfc`)

| Stage / Metric                                     |                          Reported (`runs` / `sources`) | Measured Wall-Clock (`ms`) | Explanation / Discrepancy                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | -----------------------------------------------------: | -------------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Scout` (`sourceRegistry.fetchEnabled`)            | Sum of `browsingSeconds` = `79s` (`34+0+1+0+0+2+42+0`) |     `80,179 ms` (`80.18s`) | Matches closely (~1.2s unattributed overhead/rounding); `lever` `34s` came from downloading two large JSON bodies (`560` jobs + HTML descriptions), while Cutshort `42s` came from Chromium + Pacer.                                                                                                                                                                                                                                  |
| DB Persist (`upsertByDedupeHash` x134)             |                                Not reported separately |       `3,796 ms` (`3.80s`) | Includes `134` SQLite `dedupe_hash` lookups + up to `134` full `LIMIT 400` cross-portal JS scans (`~28ms` per upsert).                                                                                                                                                                                                                                                                                                                |
| `Matcher` (`listRecentByStatus` + `scoreJob` x120) |        Not reported (`scored: 120, rejectedGate: 120`) |   `140,282 ms` (`140.28s`) | Even with **`0` full LLM scoring calls** (`passedToScorer: 0`), Stage 2 took **2m20s** (`1.17s/job`), because `scorer.ts:380` calls `extractJobRequirements()` (which invokes Gemini LLM on uncached ambiguous descriptions) **before** `evaluateHardGates()` (`scorer.ts:402`). Exact LLM extraction call count inside Stage 2 was not logged by `httpLog` (`UNVERIFIED` split between extraction LLM network latency vs regex CPU). |
| Total Run (`runOnce`)                              |  `finished_at - started_at` = `224,281 ms` (`224.28s`) |   `224,284 ms` (`224.28s`) | Exact (`3ms` instrumentation overhead).                                                                                                                                                                                                                                                                                                                                                                                               |

---

## Section E: Date Handling (`UTC` vs `IST = UTC+5:30`)

### E.1 Per-Source Date Extraction & Filtering Architecture

1. **Adapter Date Sources:**
   - **ISO Timestamps:** `greenhouse` (`updated_at`), `ashby` (`publishedAt`), `adzuna` (`created`), `remotive` (`publication_date`), `remoteok` (`date`), `jobicy` (`pubDate`, may be non-ISO RFC2822).
   - **Epoch Seconds/ms:** `lever` (`createdAt * 1`), `arbeitnow` (`created_at * 1000`), `himalayas` (`pubDate * 1000` or raw string unnormalized!).
   - **DOM Relative Text:** `linkedin`, `naukri`, `cuttshort`, `instahyre`, `wellfound` -> ALL call `parseRelativePostedAt(text)` (`normalize.ts:90`).
   - **Missing / Hardcoded:** `company-careers.ts:74` hardcodes `postedAt: new Date().toISOString()`.
2. **Where Date Filters Apply:**
   - **Site Query Level:** `linkedin` appends `&f_TPR=r86400 | r604800 | r2592000` (`sources/linkedin/config.ts:38-44`); `naukri` appends `?jobAge={<=30}` (`sources/naukri/config.ts:20-22`); all other portals ignore date in URLs.
   - **Adapter Level:** `greenhouse`, `lever`, `ashby`, `adzuna`, `remotive`, `jobicy`, `remoteok` call `isWithinHours(ts, lookbackHours)` (`normalize.ts:78-84`); `arbeitnow` compares `createdMs < cutoffMs`; `himalayas`, `cuttshort`, `instahyre`, `wellfound`, `company-careers` do **no** adapter-level date cutoff.
   - **Orchestrator Level (`orchestrator.ts:313-327`):** Applies `ageCutoffMs = Date.now() - effectiveMaxAgeDays * 86_400_000`. If `item.postedAt` is `null` or `NaN`, it **passes through** (`if (ageCutoffMs !== null && item.postedAt)`).
   - **Missing / Unparseable Dates:** Because `parseRelativePostedAt` defaults to `new Date(now).toISOString()` on failure, browser-scraped jobs with missing or unrecognized date text are persisted with **`posted_at == fetched_at`**, never filtered out!
3. **Timezone & Window Computations (`Today` / `Yesterday` / `Pacer`):**
   - **UI Timeline Filter (`apps/web/src/lib/date-filter.ts:43-87`):** `computeTimelineBounds()` computes `"today"` and `"yesterday"` in **local browser time (`IST`)** via `.setHours(0,0,0,0)` / `.setHours(23,59,59,999)` and converts to UTC ISO strings (e.g., `2026-12-10` IST start = `2026-12-09T18:30:00.000Z`).
   - **Backend Repository `parseBound` (`jobs.repo.ts:172-180`):** Parses full ISO strings cleanly via `Date.parse(trimmed)`, BUT parses bare `YYYY-MM-DD` API params as **UTC midnight** (`${trimmed}T00:00:00.000Z`), shifting any bare API date query by **5.5 hours** vs IST! And `maxAgeDays` (`jobs.repo.ts:191`) uses `item.postedAt ?? item.fetchedAt`.
   - **Pacer Daily Budget Day Key (`pacing.ts:95-97` vs `122-128`):**
     ```ts
     todayKey(): string { return new Date(this.now()).toISOString().slice(0, 10); }
     ```
     Uses **UTC date** for `source_daily:<site>:<YYYY-MM-DD>` (so daily caps roll over at `05:30 IST` instead of local midnight!), whereas `isWithinActiveHours()` calls `new Date(now).getHours()` (local **IST** hour).

### E.2 Parser Test Input Table (`audit_dates_and_sources.mjs`)

Tested `parseRelativePostedAt(input, fixedNow)` at midnight IST (`2026-12-10T00:15:00+05:30` = `2026-12-09T18:45:00.000Z`, actual wall clock at execution `2026-12-10T13:48:13.994Z`):

| Input String                  | `parseRelativePostedAt` Actual Output | `Date.parse(input)` ISO    | Defect Demonstrated                                                                                |
| ----------------------------- | ------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------- |
| `"Just now"`                  | `2026-12-10T13:48:13.992Z`            | `NaN`                      | Uses `Date.now()` (`normalize.ts:92`), ignoring caller/test clock!                                 |
| `"2 hours ago"`               | `2026-12-10T11:48:13.993Z`            | `NaN`                      | Correct relative offset (`now - 2h`).                                                              |
| `"1 day ago"`                 | `2026-12-09T13:48:13.994Z`            | `NaN`                      | Exact `now - 24h` (falls in IST "yesterday" after 00:00, passes 24h window depending on ms).       |
| `"Posted today"`              | `2026-12-10T13:48:13.994Z`            | `NaN`                      | Treated as exact current second (`now`).                                                           |
| `"Yesterday"`                 | `2026-12-09T13:48:13.994Z`            | `NaN`                      | Exact `now - 24h`, NOT local calendar yesterday `[00:00..23:59]` IST!                              |
| `"Reposted 2 days ago"`       | `2026-12-08T13:48:13.994Z`            | `NaN`                      | Extracts `2 days ago`.                                                                             |
| `"30+ days ago"`              | `2026-11-10T13:48:13.994Z`            | `NaN`                      | Extracts `30 days ago` (clamped at 30d even if job is 90d old).                                    |
| `"Posted 4 Dec 2026"`         | `2026-12-04T00:00:00.000Z`            | `2026-12-03T18:30:00.000Z` | Regex appends `UTC` (`normalize.ts:119`) -> 05:30 IST instead of IST midnight.                     |
| `"Dec 4, 2026"`               | **`2026-12-10T13:48:13.994Z`**        | `2026-12-03T18:30:00.000Z` | **CRITICAL:** Unmatched format silently becomes **NOW ("Today")**!                                 |
| `"4d ago"`                    | **`2026-12-10T13:48:13.994Z`**        | `NaN`                      | **CRITICAL:** Short form (`4d ago`, LinkedIn badge) unmatched -> becomes **NOW ("Today")**!        |
| `"2026-12-09T23:50:00+05:30"` | **`2026-12-10T13:48:13.994Z`**        | `2026-12-09T18:20:00.000Z` | Valid ISO+IST string unmatched -> becomes **NOW** (`+5.5h` offset only respected by `Date.parse`). |
| `"2026-12-10T00:10:00+05:30"` | **`2026-12-10T13:48:13.994Z`**        | `2026-12-09T18:40:00.000Z` | Valid ISO+IST string unmatched -> becomes **NOW**.                                                 |
| `"2026-12-09"`                | **`2026-12-10T13:48:13.994Z`**        | `2026-12-09T00:00:00.000Z` | Date-only string unmatched -> becomes **NOW**.                                                     |
| `""` / `"Unknown"`            | **`2026-12-10T13:48:13.994Z`**        | `NaN`                      | **CRITICAL:** Empty/unparseable date silently becomes **NOW ("Today")**!                           |

**Real-Run Filter Drops (`audit_full_cycle.mjs`, `b213fbfc`):**

- Raw HTTP/DOM items entering pipeline (`1,020` HTTP + `100` Cutshort DOM) -> Adapter age/keyword/cap filters removed **`975`** items (`145` passed: `lever` dropped `490/560`, `arbeitnow` `290/300`, `remoteok` `98/101`, `himalayas` `20/20`, `remotive` `1/14`).
- `SourceRegistry` cross-source dedupe removed **`11`** (`145 -> 134`).
- `Orchestrator` `staleSkipped` removed **`0`** (`134 -> 134`).
- DB `upsertByDedupeHash` skipped **`88`** duplicates (`134 -> 46` inserted).

---

## Section F: Query Generation & Matching

### F.1 Query Building & Dead `prefilterJob` Code

1. **Query Planner (`packages/sources/src/query-planner.ts:46-90`):**  
   `buildDiscoveryQueries` expands `profile.preferences.targetRoles` (`["AI Engineer", "ML Engineer"]`) using `BUILTIN_QUERY_SYNONYMS`, capped at `maxQueries = 6`:  
   `cleanQueries = ["AI Engineer", "ML Engineer", "GenAI Engineer", "LLM Engineer", "Applied AI Engineer", "Machine Learning Engineer"]`  
   `negativeTerms = ["Senior", "Staff", "Principal", "Director", "Lead", "Manager"]` (added when `yearsOfExperience <= 2`).  
   **Defect (`linkedin.ts:52`, `naukri.ts:46`, `cuttshort.ts:28`, `instahyre.ts:18`, `wellfound.ts:18`, `remotive.ts:35`, `jobicy.ts:34`):** All 7 read ONLY `options.keywords[0]` (`"AI Engineer"`), completely ignoring queries 2–6 AND `negativeTerms`. Even worse, `sources/cuttshort/config.ts:9` regex maps `"AI Engineer"` to **`/jobs/datascience-jobs-in-bangalore-bengaluru`** instead of ML/GenAI.
2. **Thresholds & Unused Prefilter:**
   - `prefilterJob` (`packages/matching/src/prefilter.ts:236-449`) uses threshold `prefilterScore >= 30`, **but `JobScorer` never calls it** (only `tailor/eval.ts` and tests reference `prefilterJob`).
   - Live Stage 2 uses `JobScorer.scoreJob()` (`scorer.ts:367-625`): `evaluateHardGates()` (`gates.ts:150`) runs deterministically -> rubric scoring (`computeRubricSubScores()`, `scorer.ts:92-255`) with configurable defaults **`scoreThreshold = 75`** (apply) and **`reviewThreshold = 55`** (`schemas.ts:252-253`). In prod DB profile, the user lowered **`scoreThreshold` to `50`**, causing `58`-capped stub JDs (e.g., LinkedIn snippets with 4 unknowns & <120 chars!) to cross `>= 50` into `'pending_approval'`.

### F.2 Sample of 30 DB Jobs Rejected Before Scoring

All 30 most recent `rejected_gate` jobs sampled from `~/.jobpilot/jobpilot.db` came from `greenhouse` (`company = stripe`), pushed through Stage 2 FIFO backlog:

- **`29 / 30` rejected by `gate = role_mismatch`**:
  - 6x `Solutions Architect*` (`UK`, `German-Speaking`, `French Speaking`, `Enterprise`, `China Market`, `ANZ`) -> `family=unknown != AI Engineer, ML Engineer` (100% irrelevant; non-India).
  - 1x `Software Quality Assurance Engineer` (`Taipei, Taiwan`) -> `family=qa_test` (irrelevant).
  - 22x `Software Engineer*` (`Vulnerability Management`, `Stripe Tax`, `Stripe Data Pipeline`, `Storage Integrations`, `Payin` [Bengaluru], `New Grad`, `Intern`, `Financial Business Insights` [Bengaluru, India], `Data Orchestration`, etc.) -> `family=software / frontend` != `ai_ml`. Among these, **2 Bengaluru roles (`Software Engineer, Stripe Data Pipeline`, `Software Engineer, Financial Business Insights`) and 3 early-career/intern SWE roles** could be adjacent for an early-career candidate, though accurately rejected under strict `["AI Engineer","ML Engineer"]` target roles; ~`25/30` are strictly non-relevant (`~0/30` pure AI/ML roles).
- **`1 / 30` rejected by `gate = seniority_mismatch`**:
  - `Solution Architect, Metronome (AI Native)` (`Singapore`) -> `seniority="lead"` vs `["intern", "entry"]` (accurately irrelevant).

---

## Section G: Deduplication & Storage

### G.1 `dedupeHash` Formula & Cross-Portal Logic

In `packages/sources/src/normalize.ts:44-58`:

```ts
export function computeDedupeHash(
  company: string,
  title: string,
  location: string,
  url: string,
): string {
  const canonical = canonicalizeUrl(url);
  const key = [
    normalizeTextPart(company),
    normalizeTextPart(title),
    normalizeTextPart(location),
    canonical.toLowerCase(),
  ].join('|');
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}
```

And persistence in `packages/db/src/repositories/jobs.repo.ts:59-115` (`upsertByDedupeHash`):

1. Exact SQL lookup `WHERE dedupe_hash = ?`.
2. Fallback cross-portal check: loads `SELECT * FROM jobs ORDER BY fetched_at DESC LIMIT 400` into JS memory and compares `normalizeRolePart(company)` + `normalizeRolePart(title)`.

### G.2 Confirmed Defects in Deduplication & Persistence

1. **Same-URL Duplicates from Location Edits:** Because `dedupeHash` includes `location`, any added/modified city creates a distinct SHA-256 hash. In prod DB, `https://job-boards.greenhouse.io/anthropic/jobs/5500928008` exists **twice** (`New York City, NY; San Francisco, CA` vs `New York City, NY; San Francisco, CA; Seattle, WA`), along with **12x+ pairs** across `databricks` (`4` copies of `"senior manager, ai forward deployed engineering"`), `anthropic` (`3x`), `openai` (`2x`), `stripe` (`2x`), and `fujitsu` on `linkedin` (`2x`).
2. **400-Row Lookup Ceiling:** When DB rows > 400 (`2,868` currently), any job fetched more than 400 rows ago is invisible to cross-portal `(company, title)` deduplication (`LIMIT 400` in `jobs.repo.ts:73`). Also `externalId` on `linkedin`/`naukri`/`cuttshort` fallback (`normalize`-index-prefixed) and `instahyre`/`wellfound`/`company-careers` (`source-${idx}-...`) depends on list position `idx`, not stable job ID!
3. **Partial Tracking Parameter Stripping:** `canonicalizeUrl` (`normalize.ts:4-13`) only removes `utm_*`, `gh_src`, `ref`, `source`, leaving platform tracking params (`trk`, `trackingId`, `refId`) on URLs untouched.
4. **No Batch Transaction in Persist Loop:** `orchestrator.ts:328-331` inserts one row per SQLite call (`3.8s` for `134` upserts due to `134 * LIMIT 400` full row deserializations) with no enclosing SQLite transaction; any uncaught mid-loop SQLite/constraint failure aborts the run without atomic rollback.

---

## Section H: Reliability & Scheduling

1. **Retries, Backoff & Timeouts (`normalize.ts:135-156`, `list-collector.ts:634-666`, `pacing.ts:289-336`):**
   - **HTTP (`fetchJsonWithRetry`):** `retries=2` (3 attempts), `AbortSignal.timeout(15_000)` per request, linear backoff `250ms, 500ms`. **Bug:** retries `400/401/403/404` non-transient errors identically to `429/500`, and ignores `Retry-After` headers.
   - **Browser (`ListCollector`):** `page.goto(..., { timeout: 30_000 })`, hydration poll `9_000ms`, scroll growth wait `3_500ms * slowMode`, detail open `25_000ms`. Exponential backoff (`backoffCount = min(5, n)`) on timeout/429/5xx (`base * 2^n + jitter`), setting `source_cooldown:<site>` and aborting at `errors >= 3` or `429`. **Bug:** HTTP **`403`** / `401` (reproduced on Naukri!) bypasses `httpStatus === 429 || httpStatus >= 500`, stalls 9s waiting for cards, and throws `SelectorDriftError` without setting `this.lastStats` (`naukri.ts:79`).
   - **Challenges & Login Walls (`list-collector.ts:268-328`):** Checks URL `/authwall|login|signin|checkpoint`, visible captchas, visible `input[type="password"]`, and challenge strings -> returns `stopReason: 'challenge' | 'session_expired'`, notifies user, stops cleanly.
2. **Error Swallowing & Empty Catch Blocks:**
   - `registry.ts:81-100`: catches adapter error into `errors[]` & keeps loop running (`stats.sourceErrors++`). However, failed adapters with `SelectorDriftError` whose `lastStats` wasn't saved (`naukri.ts:79`) lose actual `pagesVisited`/`browsingSeconds`.
   - `instahyre.ts:22`, `wellfound.ts:22`, `company-careers.ts:37` (`scraper.ts:40`): `waitForSelector(..., { timeout: 10_000 }).catch(() => undefined)` swallows missing selectors and returns `[]` silently (`0` errors, `0` alerts — reproduced on `Instahyre`, which silently returned `0` after `19.1s`).
   - `orchestrator.ts:260`: `fetchPromise.catch(() => undefined)` suppresses unhandled rejection on cancel (intentional alongside cancel Promise race).
   - `scorer.ts:599`: swallows second-opinion LLM pass error and silently keeps Pass 1.
   - `scorer.ts:461`: swallows embedding fact-retrieval error and falls back to `facts.slice(0, 15)`.
   - `orchestrator.ts:476-483`: catches hook/tailoring failure per job, logs warning, continues Stage 2.
3. **Scheduler & Overlap Protection (`packages/core/src/scheduler.ts:15-92`, `run-lock.ts:1-67`, `apps/server/src/index.ts:36-44`):**
   - `Scheduler.schedule` handles `cron` via `Cron(..., { protect: true })` (plus custom `interval:Ns|m|h` with `running` boolean guard) and wraps trigger inside `RunLock.acquire(run.id)` (`context.ts:451` throws `ConflictError` if another run is active). Note: cancelling mid-Stage 2 relies on synchronous `throwIfCancelled()` checkpoints between jobs/requests (`orchestrator.ts:380`, `268`), explaining why `run a93f15f6` logged `run.stop_requested` yet waited or settled cleanly only at the next checkpoint.

---

## Ranked List of Confirmed Defects

| Rank | Severity     | Component (`file:line` & Function)                                                                                          | Defect Summary                                                                                                                                                                                         |
| ---- | ------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | **Critical** | `orchestrator.ts:354` `runOnce` & `jobs.repo.ts:543` `listRecentByStatus`                                                   | Pops oldest 120 `'new'` backlog rows (`ASC fetched_at`) instead of current run's discovered jobs; produces constant `scored: 120` reports & starves new jobs.                                          |
| 2    | **Critical** | `normalize.ts:90-125` `parseRelativePostedAt`, `company-careers.ts:74`                                                      | Returns `new Date().toISOString()` on empty/unparsed dates (`"4d ago"`, `"Dec 4, 2026"`, `""`, ISO), fabricating `"Posted Today"` across browser sources.                                              |
| 3    | **High**     | `list-collector.ts:654` `collect`, `naukri.ts:79` `fetchRecent`                                                             | Ignores HTTP `403`, stalls 9s then throws `SelectorDriftError`, and leaves `lastStats = null` on throw.                                                                                                |
| 4    | **High**     | `normalize.ts:44-58` `computeDedupeHash`, `jobs.repo.ts:69-82` `upsertByDedupeHash`                                         | Location edits break `dedupe_hash`; cross-portal `(company, title)` dedupe only checks newest `400` rows (missed 86% of DB).                                                                           |
| 5    | **High**     | `linkedin.ts:52`, `naukri.ts:46`, `cuttshort.ts:28`, `instahyre.ts:18`, `wellfound.ts:18`, `remotive.ts:35`, `jobicy.ts:34` | Silently discard 5 of 6 `buildDiscoveryQueries` synonyms + all `negativeTerms`, searching only `keywords[0]`. (`cuttshort/config.ts:9` maps AI Engineer -> `datascience-jobs`).                        |
| 6    | **High**     | `registry.ts:70-80` `fetchEnabled`, `list-collector.ts:588` `addCards`                                                      | Overwrites cross-source `newCount` (`134` vs `137`, `21` vs `24`) and re-counts DOM cards per scroll (`cardsSeen = 400` for `24` Cutshort jobs; nested card selectors double-match page 1 `50 -> 23`). |
| 7    | **Medium**   | `pacing.ts:96` `Pacer.todayKey` & `jobs.repo.ts:175` `parseBound`                                                           | Daily cap key resets on **UTC** date (`05:30 IST`) while active hours check local **IST** hour; bare `YYYY-MM-DD` API bounds parse as UTC instead of local time.                                       |
| 8    | **Medium**   | `cuttshort/selectors.ts` & `instahyre.ts`/`wellfound.ts`/`company-careers.ts`                                               | Missing `detailDescription` prevents Cutshort from ever fetching full JDs; legacy `scrapeFirstPage` adapters fail silently (`0` Instahyre jobs) and hardcode `browsingSeconds`.                        |
| 9    | **Medium**   | `scorer.ts:380-402` `scoreJob` & `prefilter.ts:236` `prefilterJob`                                                          | `prefilterJob` is unused dead code; `extractJobRequirements` calls LLM on uncached backlog jobs **before** cheap deterministic `evaluateHardGates` (`140s` Stage 2 time for `0` non-gated jobs).       |
| 10   | **Low**      | `normalize.ts:144-155` `fetchJsonWithRetry` & `naukri.ts:37`                                                                | Retries client `4xx` errors (`400/401/403/404`); disabled `NaukriSource` emits `stopReason: 'daily_cap'`.                                                                                              |

---

## UNVERIFIED Items & Verification Steps

| Item                                                                                    | Why Unverified                                                                                                               | Command / Step Needed to Verify                                                                                                      |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `AdzunaSource` live API response & pagination                                           | `ADZUNA_APP_ID` / `ADZUNA_APP_KEY` not configured; `0` HTTP calls executed                                                   | Set env keys and re-run `audit_dates_and_sources.mjs` (`adzuna` row).                                                                |
| `GmailAlertsSource` live alert parsing                                                  | Gmail OAuth not configured (`isConfigured() === false`)                                                                      | Authorize Gmail in Settings, fetch 1 real alert thread via `gmailSource.fetchRecent()`.                                              |
| `NaukriSource` & `LinkedInJobsSource` **headed** (`visible: true`) behavior             | Audit dry runs used `visible: false` (headless); Naukri returned HTTP `403` headless                                         | Run `naukri` & `linkedin` once with `visible: true` interactively to confirm if headed Chrome clears Naukri's `403` / WAF challenge. |
| `Greenhouse` original publish age vs `updated_at`                                       | Greenhouse API returns `updated_at` within 30d (`692/692` kept on `anthropic`)                                               | Inspect `first_published` field (if exposed on board API) vs `updated_at` in raw API payload.                                        |
| Exact `LlmService` call count inside `extractJobRequirements` during Stage 2 (`140.3s`) | `audit_full_cycle.mjs` `httpLog` excluded `generativelanguage` URLs                                                          | Remove `if (!u.includes('generativelanguage'))` guard in `audit_full_cycle.mjs` and re-run on temp DB.                               |
| Live `Scheduler` cron overlap during active multi-minute manual run                     | `Scheduler` inspected by source (`packages/core/src/scheduler.ts:15-92`); live server daemon not tested across hour boundary | Start server with 1m cron + slow `PipelineOrchestrator` stub and assert `ConflictError` / `Cron(protect: true)` skip logs.           |

---

## Proposed Fixes (Described Only — Not Implemented)

1. **Fix Stage 2 Selection (`orchestrator.ts:354`, `jobs.repo.ts`):** Pass the IDs inserted in Stage 1 (or prioritize `ORDER BY fetched_at DESC` + expose a separate backlog-drain limit/flag) instead of unconditionally popping `ASC fetched_at LIMIT 120` oldest rows.
2. **Fix Date Parsing & Fallbacks (`normalize.ts:78-125`, `company-careers.ts:74`):** Return `null` from `parseRelativePostedAt()` when text matches no valid date/relative pattern instead of `new Date(now)`; support compact badges (`4d ago`, `1w ago`), `Date.parse()` ISO/month-name formats, and injected `nowMs`; reject or quarantine missing `postedAt` when strict freshness filters (`postedFrom`, `"today"`) are active, using local timezone (`IST`) offsets cleanly.
3. **Fix Telemetry Accuracy (`registry.ts`, `list-collector.ts`, browser adapters):** Store a `Set` of seen `stableId`s per collector run so `cardsSeen` counts unique cards cleanly, never overwrite `registry`'s deduplicated `newCount` without preserving both stage counts, assign `this.lastStats` inside `try/finally` on `NaukriSource`/`LinkedInJobsSource`/`CuttshortSource`, and remove hardcoded `browsingSeconds` literals.
4. **Harden Browser Error Classification & Selectors (`list-collector.ts:654`, `cuttshort/selectors.ts`, legacy adapters):** Treat HTTP `401`/`403` as `challenge` or `session_expired` immediately (abort before 9s hydration wait), add `detailDescription` for Cutshort, fix Cutshort's `div:has(...)` nested card selector, and migrate `Instahyre`/`Wellfound`/`CompanyCareers` onto `ListCollector` + `SelectorDriftError`.
5. **Fix Deduplication & Query Expansion (`normalize.ts`, `jobs.repo.ts`, `adapters/*`):** Exclude `location` from canonical URL-based `dedupeHash` (or normalize a separate `(company, normalized_title)` SQL index rather than `LIMIT 400` in JS), strip `trk`/`refId`/`trackingId` in `canonicalizeUrl`, and iterate across `options.keywords` inside adapters instead of slicing `[0]`.
6. **Fix Gate Ordering & Pacer Timezone (`scorer.ts`, `pacing.ts`):** Run title/location/company deterministic hard gates _before_ `extractJobRequirements` LLM fallback to eliminate `140s` Stage 2 stalls on obvious `Solutions Architect` mismatches; compute `Pacer.todayKey()` in local timezone consistently with `activeHours`.

---

## Raw Evidence Excerpts (Trimmed)

```text
# 1. Production DB (~/.jobpilot/jobpilot.db, readonly) & Recent Runs (inspect_runs_settings.mjs)
Total jobs: 2868 | new: 1471, rejected_gate: 1093, below_threshold: 248, pending_approval: 36, scored: 15, applied: 2, skipped: 2, failed: 1
By source: greenhouse=2225, ashby=391, linkedin=140, lever=57, cuttshort=22, remotive=15, naukri=8, remoteok=5, instahyre=3, wellfound=1, company-careers=1
Missing/Fabricated dates: posted_eq_fetched -> instahyre 3/3, wellfound 1/1, company-careers 1/1, linkedin 5/140 (nullPosted=0 across all 2868!)
Run 86bf473d (wellfound, wall=49s): discovered=1, inserted=1, scored=120, aboveThreshold=0, belowThreshold=120, rejectedGate=120
Run a93f15f6 (linkedin, wall=98s):  discovered=0, inserted=0, scored=120, sources.linkedin.stopReason='daily_cap' ("pages 5/10, views 25/25")
Run 307dd851 (cuttshort, wall=66s): discovered=21, inserted=21, scored=120, sources.cuttshort={pagesVisited:2, scrollGestures:7, cardsSeen:400, newJobs:24, duplicates:376, browsingSeconds:46}
Run f3a61a57 (naukri, wall=18s):    discovered=0, inserted=0, scored=120, sources.naukri.error='Naukri module is disabled (opt-in required)'
Duplicate URL check: https://job-boards.greenhouse.io/anthropic/jobs/5500928008 cnt=2 ("New York City, NY; San Francisco, CA" vs "...; Seattle, WA")

# 2. Date Parser Matrix at 2026-12-10T00:15:00+05:30 / run at 13:48:13Z (audit_dates_and_sources.mjs)
"Dec 4, 2026"               -> 2026-12-10T13:48:13.994Z (directDateParse: 2026-12-03T18:30:00.000Z)
"4d ago"                    -> 2026-12-10T13:48:13.994Z (within24h: true)
"2026-12-09T23:50:00+05:30" -> 2026-12-10T13:48:13.994Z (within24h: true)
"" / "Unknown"              -> 2026-12-10T13:48:13.994Z (within24h: true)
Pacer.todayKey() at 2026-12-10T00:15:00+05:30 (2026-12-09T18:45:00Z) -> "2026-12-09" (UTC!)

# 3. Full Cycle Audit on Temp Snapshot DB (audit_full_cycle.mjs, run b213fbfc)
LOG [scout]: Portal results: lever=70, remotive=13, jobicy=25, himalayas=0, arbeitnow=10, remoteok=3, cuttshort=24, linkedin=0
LOG [scout]: Discovered 134 postings (46 new).
LOG [matcher]: Scoring 120 new job(s)...
LOG [matcher]: Scored 120 jobs (0 apply, 120 rejected by gate, 0 review/below).
DB jobs total BEFORE: 2868 AFTER: 2914 DELTA: 46
Stage 2 Queue (listRecentByStatus): { requestedStatus: 'new', limitArg: 120, returnedCount: 120, bySource: { greenhouse: 120 } }
Wall-clock (ms): { scoutMs: 80179, persistMs: 3796, matcherMs: 140282, totalWallMs: 224284, runTableWallMs: 224281 }
```
