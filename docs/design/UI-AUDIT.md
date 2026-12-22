# JobPilot Dashboard (`apps/web`) — UI Audit (Phase 1)

> Audited directly from the repository source (`apps/web/src/**`).
> **Note on screenshots:** This environment cannot run a live authenticated browser capture against `127.0.0.1:4310` inside the sandbox during Phase 1; placeholder folder `docs/design/screenshots/` is reserved for before/after Playwright captures (light/dark × 3 widths).

## 1. Current Theme & Token Gaps

- `apps/web/src/index.css` defines only 12 color variables (`bg`, `surface`, `surface-muted`, `border`, `fg`, `fg-muted`, `accent`, `accent-fg`, `success`, `warning`, `danger`, `info`). Missing:
  - `neutral`, `surface-elevated`, `border-strong`, `overlay`, `ring`, `danger-fg`, `success-fg`, `warning-fg`, `info-fg`.
  - Match score tokens (`score-high`, `score-good`, `score-mid`, `score-low`).
  - Elevation shadows, z-index layers, spacing (4px scale), motion duration & easing tokens.
- `apps/web/src/store/ui.ts` defaults theme strictly to `'light'` instead of `'system'` (respecting `prefers-color-scheme`), and lacks a global `reduceAnimations` switch persisted to `localStorage`.
- `apps/web/src/components/AppShell.tsx` still displays a single red `"LIVE SUBMIT MODE"` style indicator rather than a calm Mode control showing trust profile (`Asking first`, `Balanced`, `Full auto`), usage vs cap, and `Pause everything`.
- `apps/web/src/App.tsx` imports every page eagerly with zero route-level `React.lazy` code splitting (initial JS bundle currently **679 kB** minified / **191 kB** gzipped).

## 2. Existing Pages Inventory (15 files in `apps/web/src/pages/`)

| Page | File | Key Issues Found |
| --- | --- | --- |
| Overview | `OverviewPage.tsx` | Needs hero count-up stats, funnel chart, top picks, compact Sources panel, split Run Pipeline button, and enhanced SSE Live Run Log |
| Jobs | `JobsPage.tsx` | Needs table + card views, saved filter chips, inline "why this job" reasons, matched/missing skills, and Unverified seniority badge |
| Job Detail | `JobDetailPage.tsx` | Needs polished two-column JD/score layout, company context sources, side-by-side DiffViewer with accept/reject controls, and sticky action bar |
| Approvals | `ApprovalsPage.tsx` | Needs inbox-style numbered queue mirroring the iMessage digest, details drawer, bulk Approve selected, and top mode/cap bar |
| Applications | `ApplicationsPage.tsx` | Needs Kanban view alongside table view, per-application status timeline, form screenshots, and submitted answers view |
| Resumes | `ResumesPage.tsx` | Needs vault card polish with role tags and enhanced dropzone feedback |
| Profile & Facts | `ProfilePage.tsx` | Needs clearer separation between structured profile editor, confirmed facts (with provenance/version), and "What I've Learned" |
| Answer Bank | `AnswersPage.tsx` | Needs unified `DataTable` with search, filter, sort, and export |
| Outreach & Mail | `OutreachPage.tsx` | Needs polished contact cards with source links, grounding panel, draft queue, caps, and suppression list |
| Permissions | `PermissionsPage.tsx` | Standing Instructions card added in conversation-flow Phase 7; needs capability cards, autonomy level visual, track record, and unified polish |
| Audit Log | `AuditPage.tsx` | Needs unified `DataTable` with search, actor/action filters, and CSV/JSON export |
| Settings | `SettingsPage.tsx` | Needs global "Reduce animations" switch, theme selector (`System`/`Light`/`Dark`), clearer sectioning for Google Vault & optional Unsloth local provider |
| Login | `LoginPage.tsx` | Minimal card; target for animated hero & subtle lazy-loaded background |
| Setup Wizard | `SetupWizardPage.tsx` | Needs polished stepper, Test Connection feedback, skip support, and calm animated onboarding hero |
| Placeholder | `ModulePendingPage.tsx` | Legacy stub; review for removal or redirect once all routes are complete |

## 3. Existing Shared UI Components (16 files in `apps/web/src/components/ui/`)

Existing: `Badge`, `Button`, `Card`, `ConfirmDialog`, `DiffViewer`, `FileDropzone`, `Input` (+ `Textarea`), `LogStream`, `PdfPreview`, `ScoreRing`, `States` (`EmptyState`, `ErrorState`, `Skeleton`), `Stepper`, `Switch`, `TagInput`, `Toast`.

Missing (added in Phase 1): `IconButton`, `Select` (Radix), `Checkbox`, `Tabs` (Radix), `Dialog` (Radix), `Drawer` (Radix), `Popover`, `Tooltip` (Radix), `StatusChip`, `StatCard` (with reduced-motion-safe count-up), `DataTable` (sort, filter, paginate, column toggle, row selection), `CommandPalette` (Ctrl/Cmd+K), `FunnelChart` (accessible SVG + table fallback), `Timeline`, `Banner`.

## 4. Architecture Guardrail Check

- `apps/web/package.json` imports only `@jobpilot/shared` from workspace packages. Verified clean.
- No MotionSites prompts exist in `docs/design/motionsites/*.md`. Phase 8 will craft original animated designs for Login, Onboarding, and the landing page and mark clean drop-in slots.
