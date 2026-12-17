# Tailored Resume & Cover Letter Preview — Diagnosis (`docs/PREVIEW-DEBUG.md`)

Reproduced live against Express (`apps/server/src/app.ts`) + React dashboard (`apps/web/dist`) in headless Chromium (`playwright`) on **2026-12-11** with a seeded job (`0fb11907-a314-489e-bdb8-82834a63244a`) and a `validation_status = 'failed'` job (`FailCo`).

---

## Findings by Check

### (a) PDF Generation (`packages/tailor/src/pdf.ts`, `packages/tailor/src/rewriter.ts`)

- **Reproduced result (when `validationPassed === true`):**
  - `renderPdfFromHtml()` rendered valid `%PDF-1.4` files: **34,180 bytes** (`resume.pdf`, 1 page) and **25,113 bytes** (`cover-letter.pdf`, 1 page).
  - Text extraction via `unpdf` succeeded: `"Ada Lovelace ada@example.com | +1-555-0100 | Remote | https://github.com/ada AI Engineer SUMMARY..."`.
- **Confirmed bugs:**
  1. **Non-atomic write:** `page.pdf({ path: outputPath })` writes directly to the final destination path rather than writing to a temporary file and atomically renaming after verifying size/validity.
  2. **Swallowed PDF errors:** `TailorService.tailorForJob()` (`packages/tailor/src/rewriter.ts:212-221`) catches any exception thrown during Playwright PDF rendering (`chromium.launch`, missing browser binary, locked file, timeout), logs only a transient `run.log` SSE warning, and saves `resumePdfPath: null` / `coverLetterPdfPath: null` with **no persisted error message** on `tailored_documents`.
  3. **Zero PDF metadata stored:** File byte size, page count, and generation duration (`generationMs`) are not recorded.

### (b) Stored Paths & Portability (`packages/db/src/repositories/jobs.repo.ts`, `apps/web/src/components/ui/PdfPreview.tsx`)

- **Confirmed behavior:**
  - `tailored_documents` stores full OS-specific absolute paths (`resume_pdf_path`, `cover_letter_pdf_path`).
  - `PdfPreview.tsx:3-9` strips directories with `fullPath.split(/[\\/]/).pop()` and builds `/api/outputs/pdfs/<basename>`.
  - **Root causes:**
    1. No document-ID-based endpoints (`/api/documents/:id/preview` or `/download`) exist, tying preview URLs to a flat filename string rather than a `TailoredDocument` record.
    2. If the database is opened after `pdfsDir` moves or across Windows/POSIX environments, stale absolute paths in SQLite have no portable basename fallback under `config.paths.pdfsDir` when verifying file presence.
    3. No generation lifecycle state (`generating` / `ready` / `failed`) exists to prevent premature or stale preview renders.

### (c) HTTP Serving & Headers (`apps/server/src/routes/jobs.ts:183-201`)

- **Observed headers on `GET /api/outputs/pdfs/<id>-resume.pdf`:**
  - Status: `200 OK`
  - `Content-Type: application/pdf`
  - `Accept-Ranges: bytes`
  - `Cache-Control: public, max-age=0`
  - **Missing:** `Content-Disposition: inline; filename="..."` on preview.
  - **Missing:** Separate download endpoint returning `Content-Disposition: attachment; filename="..."` — clicking `<a href={url} download>` in `PdfPreview.tsx:31-38` hits the exact same `res.sendFile()` route without attachment disposition or `no-store`/`private` cache headers.
  - Path traversal test (`GET /api/outputs/pdfs/..%2F..%2Fpackage.json`): returned `404 {"error":{"code":"NOT_FOUND","message":"Output file not found"}}` due to `path.basename()`, but lacks explicit `400` validation rejection of traversal attempts and lacks document ownership/status checks.

### (d) Security Headers & CSP (`apps/server/src/app.ts:52-66`)

- **Observed CSP header across HTML, JSON, and PDF responses:**
  ```text
  content-security-policy: default-src 'self';base-uri 'self';font-src 'self' https://fonts.gstatic.com;form-action 'self';frame-ancestors 'self';img-src 'self' data: blob:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;upgrade-insecure-requests;connect-src 'self'
  ```
- **Confirmed bugs:**
  1. **Helmet enforces `object-src 'none'` globally** and omits `frame-src 'self' blob:`, blocking browser PDF plugin `<object>` / `<embed>` rendering and `blob:` PDF embeds under strict CSP.
  2. **Helmet enables `upgrade-insecure-requests`** in plain local HTTP environments (`http://127.0.0.1` / LAN access), which can silently break sub-resource loads over non-TLS origins.
  3. **No route-scoped framing CSP** (`frame-ancestors 'self'; object-src 'self' blob:; frame-src 'self' blob:`) exists for document preview routes.

### (e) Frontend Preview, DiffViewer & Cache Invalidation (`PdfPreview.tsx`, `DiffViewer.tsx`, `JobDetailPage.tsx`, `useSSE.ts`)

- **Reproduced Chromium result on `JobDetailPage` (`/jobs/<id>`):**
  - Both `Tailored Resume PDF` and `Cover Letter PDF` iframes mounted (`471x384` px) with `src="/api/outputs/pdfs/..."`, yet `contentFrame.evaluate(() => document.body.innerText)` returned **`""` (`frameHtmlLen: 39`)** — **blank iframe box** with no HTML fallback viewer!
- **Confirmed bugs:**
  1. `PdfPreview.tsx` renders only `<iframe src={url}>` with **no sanitized HTML fallback** rendered from the same resume/cover-letter templates, leaving the preview unreadable whenever the browser's PDF viewer fails, lacks a plugin (e.g., headless Chromium, Safari/mobile), or is blocked by extensions.
  2. `PdfPreview.tsx` has **no UI states** for `generating` (SSE progress), `failed` (real error message + Regenerate), `stale` (warning + Regenerate), or `validation_failed` (rejected claims + Regenerate), and lacks an **Open in new tab** action.
  3. `useSSE.ts:65-72` invalidates `['jobs']` on `job.updated`, but **never invalidates `['job', evt.jobId]`** and has no `document.updated` event handling for live tailoring updates.
  4. `DiffViewer.tsx` only compares `summary`, `skills`, and `experience` — **omitting `projects`, `education`, and `coverLetterParagraphs`**, and lacks hover tooltips showing the underlying cited `ProfileFact` text for each `factId`.

### (f) Validation-Failed Tailoring (`rewriter.ts:200-241`, reproduced on `FailCo`)

- **Reproduced result on `/jobs/<failJobId>`:**
  - When `validation_status === 'failed'`, `TailorService` skips PDF generation and saves `resumePdfPath: null, coverLetterPdfPath: null` **without persisting `violations`** to `tailored_documents`.
  - The UI renders only a generic `Grounding: failed` badge plus `"Tailored Resume PDF: PDF not rendered yet (HTML/JSON content is saved)."` — **no explanation of which bullets failed grounding or why**, and no **Regenerate** control.
