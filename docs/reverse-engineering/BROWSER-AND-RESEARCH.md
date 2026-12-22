# Study Phase 3: Browser Automation & Web Research

## 1. Open Instinct Browser Mechanism (`IMPLEMENTED`)

Open Instinct does **not** embed Playwright, Puppeteer, or CDP selector scripts. Its browser and desktop interaction works exclusively via OS-level GUI simulation:

1. **Dual Backend (`packages/computer/src/detect.ts` L1–136, `desktopd.ts` L1–362, `maritime.ts` L1–217):**
   - Local micro-VM mode probes `http://127.0.0.1:5911` (`desktopd`, XFCE + Chromium + `xdotool`).
   - Hosted mode connects via `@earendil-works/pi-mcp` to `MaritimeMcpBackend` (`https://mcp.maritime.sh/mcp/u/{userId}`).
   - `skills/maritime-computer/SKILL.md` (L21–55) documents the exact loop: take screenshot -> inspect coordinates (`1200px` wide) -> dispatch `computer` (`click`, `double_click`, `type`, `key`, `scroll`, `wait`) or `computer_batch` -> re-screenshot.
2. **Error Recovery & Takeover (`desktopd.ts` L227–329):**
   - If the human takes control (`mode === "human"`), agent action calls reject cleanly (`human_in_control`) until `takeover_status` / `/takeover/wait` sees `mode === "agent"`.
   - Web pages, PDFs, and screenshots remain untrusted data.

---

## 2. Open Instinct Web Research Workflow (`IMPLEMENTED`)

Verified in `packages/core/src/core-tools.ts` (L320–530), `packages/core/src/net-guard.ts` (L1–139), and `skills/research/SKILL.md` (L1–109):

| Step | Mechanism in Open Instinct | Security & Quality Controls |
|---|---|---|
| **1. Scope & Depth** | `skills/research/SKILL.md` L11–16, L87–95 defines Quick (1 query), Standard (<=10 min), and Deep (>=5 primary sources, explicit disagreement summary). | Never cites unfetched pages; saves long reports to `workspace/research/<yyyy-mm-dd>-<slug>.md` or PDF via `create_pdf` + `send_file`. |
| **2. Multi-Backend Search** | `web_search` (`core-tools.ts` L423–510+) routes dynamically across **You.com** (`YOU_KEYED_URL` / `YOU_KEYLESS_URL` with 429 retry-after <= 10s), **Brave Search** (`api.search.brave.com`), or **DuckDuckGo HTML fallback** (`html.duckduckgo.com/html/`). Optional `context_answers` / `keenable_search` plugins also exist (`packages/context`, `packages/keenable`). | Wrapped in `<untrusted>` tags via `wrapUntrusted()`. |
| **3. SSRF-Guarded Fetch** | `web_fetch` calls `fetchPublic()` (`core-tools.ts` L353–383) backed by `net-guard.ts` (`isPublicAddress` L93–98): DNS-resolves every host upfront, blocks RFC1918 (`10/8`, `172.16/12`, `192.168/16`), loopback (`127/8`, `::1`), link-local/cloud metadata (`169.254/16`, `100.64/10`), handles <=3 manual redirects checking every hop, caps body reads at `1 MiB` (`WEB_BODY_CAP_BYTES`), strips HTML and truncates to `20k` chars. | Blocks `http://127.0.0.1:5911/...` VM escape even if prompt-injected. |
| **4. Heavy-JS Fallback** | When `web_fetch` hits client-rendered sites, maps, or PDFs needing a viewer, `research/SKILL.md` L30–32 switches to the Chromium desktop (`maritime-computer`). Still forbids logging in silently for research. | Never solves CAPTCHAs or bypasses logins. |

---

## 3. Existing JobPilot Browser & Search Capabilities vs Gaps

| Area | JobPilot Existing Implementation | Gap & Improvement Target |
|---|---|---|
| **Browser List Collection** | `ListCollector` + `Pacer` (`packages/sources/src/browser/list-collector.ts`, `pacing.ts`) uses Playwright with strategy order (`url_pagination`, `inner_scroll`, `window_scroll`, `load_more_button`), eased `page.mouse.wheel`, MutationObserver/growth checks, virtualized DOM per-step extraction + dedupe, skeleton hydration waiting, `SelectorDriftError`, and `PolicyGuard` strict `/jobs/*` allowlisting + daily caps (`packages/core/src/policy-guard.ts` L33–95). | Strongest in domain scraping. **Gap:** lacks a general-purpose interactive agent **DOM + Accessibility Tree + element-handle tool suite** (for clicking/filling unfamiliar company career forms or inspecting interactive tabs without fragile ad-hoc Playwright scripts), plus screenshot fallback for canvas widgets. |
| **Hybrid Web Research** | `HybridSearchService` (`apps/server/src/hybrid-search.ts` L1–100+) sanitizes PII from search queries (`sanitizeWebSearchQuery`), hits **Tavily** (`api.tavily.com/search`) or DuckDuckGo, rate-limits web searches (`10/min`), caches results (`5m` TTL), redacts prompt-injection strings (`INJECTION_LINE_RE`), and separates *"From your jobs data"* vs *"From the web"*. | Currently single-shot search per user question (`hybrid_search`). **Gap:** no **iterative multi-hop Research workflow** (`objective -> query decomposition -> fetch primary company/ATS/careers pages -> extract structured facts -> cross-check -> escalate to browser on JS pages -> store dossier in company/research memory`). |

> Diagram: [research-workflow.mmd](file:///e:/jobpilot/docs/reverse-engineering/diagrams/research-workflow.mmd)
