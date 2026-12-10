# Job Sources Live Diagnosis (`Step 1`)

Live headed Chrome runs were executed against the persistent browser profile (`~/.jobpilot/browser-profile`) and recorded in `fixtures/debug/` (`diagnosis-report.json`, `deep-report.json`, `*.png`, `*-cards.html`).

---

## 1. LinkedIn Jobs Search (`linkedin`)

- **Tested URL:** `https://www.linkedin.com/jobs/search/?keywords=Full%20Stack%20Developer&location=Bengaluru&f_TPR=r604800`
- **Observed Final URL:** `https://www.linkedin.com/jobs/search-results/?currentJobId=4496420847&keywords=Full%20Stack%20Developer&f_TPR=r604800` (HTTP `200`, authenticated session, no authwall)
- **Scrolling Element:** Two separate inner `overflow-y: auto/scroll` containers exist:
  - Left job list pane (`rect: x=77, y=199, w=451, h=661`, `scrollHeight=3106`, `clientHeight=661`)
  - Right job detail pane (`rect: x=527, y=199, w=676, h=661`, `scrollHeight=1591`, `clientHeight=661`)
  - `window.scrollY` stays `0` (`docScrollHeight === 860`); document scrolling does nothing.
- **Root Causes Found:**
  1. Logged-in LinkedIn switched to obfuscated SDUI utility classes (`k3ikfs`, `k3i5c`, etc.)—old selectors `.jobs-search__results-list li`, `.scaffold-layout__list-container`, `li[data-occludable-job-id]`, and `.job-card-container` matched **0 elements** (`cardCount: 0` at every step).
  2. Job cards in the left pane render as interactive `<div role="button" componentkey="job-card-component-ref-<JOB_ID>">` elements **without `<a href="/jobs/view/...">` links** on unselected cards. Only the right detail pane had one `<a href="https://www.linkedin.com/jobs/view/...">` link, causing the old scraper to detect and wheel-scroll the _right detail pane_ (`x=527`) instead of the left job list (`x=77`).
  3. Pagination uses numbered `<button aria-label="Page 2">` / `<button>Next</button>` controls (`&start=25` also supported by `/jobs/search/`).
- **Verified Selectors & Attributes:**
  - Card container: `[componentkey^="job-card-component-ref-"]` (21+ cards rendered in left pane)
  - Job ID: parsed from `componentkey` suffix (`job-card-component-ref-(\d+)`) → canonical URL `https://www.linkedin.com/jobs/view/<id>/`
  - Title / Company / Location / Posted-time: structured `<p>` & `<span aria-hidden="true">` lines inside the card (`"RekNomics"`, `"Bengaluru (On-site)"`, `"Posted 6 days ago"`).

---

## 2. Naukri (`naukri`)

- **Tested URL:** `https://www.naukri.com/full-stack-developer-jobs-in-bengaluru?jobAge=7`
- **Observed Final URL:** `https://www.naukri.com/full-stack-developer-jobs-in-bengaluru?jobAge=7` (HTTP `200`, authenticated)
- **Scrolling Element:** `document.documentElement` / `window` (`docScrollHeight=6582`, `docClientHeight=860`).
- **Root Causes Found:**
  1. **False CAPTCHA positive:** Naukri embeds a `0x0` hidden reCAPTCHA iframe (`w=0, h=0, visible=false`). `detectSecurityWall` previously checked `.count() > 0` without checking visibility, risking false `'captcha'` aborts on normal listings pages.
  2. **No infinite scroll growth:** `cardCount` stayed at `40` (`20` `.srp-jobtuple-wrapper` wrappers + `20` inner `.cust-job-tuple` elements = `20` unique job cards) across `wheel-1`, `wheel-2`, `wheel-3`. Naukri uses **URL pagination** (`-jobs-in-bengaluru-2`, `-3`, ..., `-7` links in pagination bar) and `1` skeleton placeholder (`skeletonCount=1`).
  3. Selector `.srp-jobtuple-wrapper, .cust-job-tuple` matched _both_ outer and inner wrappers for the same card (`40` elements for `20` jobs). Primary selector must be `.srp-jobtuple-wrapper` (with `data-job-id`).
- **Verified Selectors & Parameters:**
  - Freshness parameter: `?jobAge=1 | 3 | 7 | 15 | 30`
  - URL pagination: `-<pageNumber>` path suffix before query string (`...bengaluru-2?jobAge=7`)
  - Card: `.srp-jobtuple-wrapper` (attr `data-job-id`)
  - Link & Title: `a.title`
  - Company: `a.comp-name`
  - Location: `.locWdth`
  - Posted time: `.job-post-day` (`"1 day ago"`, `"Few hours ago"`, `"6 days ago"`)

---

## 3. Cutshort (`cuttshort`)

- **Tested URLs:**
  - `https://cutshort.io/jobs?q=Full%20Stack%20Developer` (broken search behavior)
  - `https://cutshort.io/jobs/backend-developer-jobs` & `https://cutshort.io/jobs/fullstack-developer-jobs` (verified working)
- **Scrolling Element:** Inner scrollable container `div#unauthPageScrollableContainer` (`clientHeight=800`, `scrollHeight=16087`; `window` height fixed at `860`).
- **Root Causes Found:**
  1. `https://cutshort.io/jobs?q=Full%20Stack%20Developer` ignores the `?q=` parameter and displays the alphabetical category directory (`3d Printing Jobs`, `3d Rendering Jobs`), NOT role search results! Passing a multi-word hyphenated slug like `full-stack-developer-jobs` (with hyphen between `full` and `stack`) also fell through to footer links (`0` job cards).
  2. Real Cutshort role pages use canonical slugs observed in Cutshort's navigation: `/jobs/fullstack-developer-jobs`, `/jobs/backend-developer-jobs`, `/jobs/frontend-developer-jobs`, `/jobs/devops-jobs`, `/jobs/datascience-jobs`, `/jobs/product-manager-jobs`, `/jobs/android-developer-jobs`, `/jobs/ios-developer-jobs`, and city-scoped variants `...-in-bangalore-bengaluru`, `...-in-pune`, `...-in-hyderabad`, `...-in-mumbai`, `...-in-delhi-ncr-gurgaon-noida`.
  3. On working role pages (`50` live cards inside `#unauthPageScrollableContainer`), cards use styled-components `div.sc-...` without `[data-job-id]` or `.job-card`, and `document` does not scroll (`#unauthPageScrollableContainer` must receive pointer hover + wheel events).
- **Verified Selectors & Structure:**
  - Scroll container: `#unauthPageScrollableContainer`
  - Card: `div:has(> div > h2 a[href*="/job/"])` / ancestor container of `h2 a[href*="/job/"]`
  - Link & Title: `h2 a[href*="/job/"]`
  - Metadata (`company`, `location`, `posted-time`): `"at <Company>"`, location & `"Posted 4 Dec 2026"` inside card body.

---

## 4. Generic Board Reference (`greenhouse-generic` — Anthropic)

- **Tested URL:** `https://job-boards.greenhouse.io/anthropic` (HTTP `200`, `docScrollHeight=4353`)
- **Scrolling Element:** `window` (`document.documentElement`).
- **Pagination & Selectors:** Renders `50` postings (`tr.job-post`) per page; uses client-side pagination `<button class="pagination__link">` (`1..14`, `Next`), `tr.job-post a[href*="/jobs/"]`, `<p class="body--medium">` (title), `<p class="body--metadata">` (location).
