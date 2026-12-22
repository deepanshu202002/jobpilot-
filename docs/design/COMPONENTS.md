# Component Catalog (`apps/web/src/components/ui/`)

## 1. Core Accessible Primitives & Data Components

| Component | File | Base / Notes | Key States |
| --- | --- | --- | --- |
| `Button` | `Button.tsx` | Semantic `<button>` | `primary`, `secondary`, `danger`, `ghost`, `sm/md/lg`, `loading`, `disabled` |
| `IconButton` | `IconButton.tsx` | Accessible icon-only button requiring `label` (`aria-label`) | `ghost`, `secondary`, `danger`, `sm/md` |
| `Input`, `Textarea` | `Input.tsx` | Forward-ref labeled form controls | `default`, `error`, `hint`, `disabled` |
| `Select` | `Select.tsx` | `@radix-ui/react-select` | open/closed, keyboard nav, disabled, error |
| `Switch` | `Switch.tsx` | `@radix-ui/react-switch` | checked, unchecked, disabled |
| `Checkbox` | `Checkbox.tsx` | Accessible checkbox with indeterminate support | checked, indeterminate, unchecked, disabled |
| `Tabs` | `Tabs.tsx` | `@radix-ui/react-tabs` | active, inactive, keyboard arrows |
| `Dialog`, `ConfirmDialog` | `Dialog.tsx`, `ConfirmDialog.tsx` | `@radix-ui/react-dialog` | open/closed, Escape dismiss, focus trap |
| `Drawer` | `Drawer.tsx` | `@radix-ui/react-dialog` slide-over panel | left/right, `sm/md/lg`, focus trap |
| `Popover` | `Popover.tsx` | Click-outside + Escape accessible floating panel | open/closed, aligned start/end |
| `Tooltip` | `Tooltip.tsx` | `@radix-ui/react-tooltip` | delayed hover/focus, keyboard safe |
| `Toast`, `ToastViewport` | `Toast.tsx` | Zustand-backed live region (`aria-live="polite"`) | `info`, `success`, `warning`, `danger` |
| `Badge` | `Badge.tsx` | Compact label pill | `neutral`, `success`, `warning`, `danger`, `info`, `accent` |
| `StatusChip` | `StatusChip.tsx` | Color + icon/dot status indicator (color-not-only) | `connected`, `pending`, `expired`, `needs_attention`, `applied`, `skipped`, `error`, `unverified` |
| `ScoreRing` | `ScoreRing.tsx` | Accessible SVG ring using score semantic tokens | `high` (80+), `good` (70–79), `mid` (55–69), `low` (<55) |
| `StatCard` | `StatCard.tsx` | Count-up KPI card honoring `prefers-reduced-motion` & `reduceAnimations` | loading skeleton, delta badge, clickable |
| `DataTable` | `DataTable.tsx` | Generic typed table | sort, filter, paginate, column toggle, row selection, empty state |
| `Card` | `Card.tsx` | Surface container with optional header/actions | default, elevated, interactive |
| `EmptyState`, `ErrorState`, `Skeleton` | `States.tsx` | Designed feedback states with action/retry button | empty, error+reason+retry, loading shimmer |
| `CommandPalette` | `CommandPalette.tsx` | `@radix-ui/react-dialog` (`Ctrl/Cmd+K`) | search filter, arrow/Enter nav, grouped commands |
| `Stepper` | `Stepper.tsx` | Multi-step wizard progress bar | completed, active, pending, optional skip |
| `FileDropzone` | `FileDropzone.tsx` | Keyboard + drag/drop file picker | idle, dragging, error, selected |
| `DiffViewer` | `DiffViewer.tsx` | Side-by-side / inline original vs tailored view | unchanged, added, removed, accept/reject callbacks |
| `PdfPreview` | `PdfPreview.tsx` | Embedded PDF viewer with download fallback | loading, ready, unavailable |
| `LogStream` | `LogStream.tsx` | Filterable SSE log viewer | level/source filter, pause, copy, error hint |
| `FunnelChart` | `FunnelChart.tsx` | Accessible horizontal SVG funnel + `<table>` fallback | zero-state, active counts, percentages |
| `Timeline` | `Timeline.tsx` | Vertical event/status timeline | completed, current, pending, error |
| `Banner` | `Banner.tsx` | Inline contextual alert banner | `info`, `success`, `warning`, `danger` |
| `TagInput` | `TagInput.tsx` | Multi-tag chip editor | add, remove, keyboard backspace |

## 2. Verified React Bits (`reactbits.dev`) Catalog Mapping

Catalog verified against `reactbits.dev` (TypeScript + Tailwind `TS-TW` variants; **MIT + Commons Clause** license — see `docs/design/LICENSES.md` and `THIRD_PARTY_NOTICES.md`).

| Component | Category | Planned Use | Install Command (`shadcn` CLI) |
| --- | --- | --- | --- |
| `CountUp` | Text Animation | Hero & KPI stat counters (disabled under reduced motion) | `npx shadcn@latest add @react-bits/CountUp-TS-TW` |
| `SpotlightCard` | Components / Cards | Subtle pointer hover highlight on job cards | `npx shadcn@latest add @react-bits/SpotlightCard-TS-TW` |
| `AnimatedList` | Lists & Layouts | Staggered reveal on approvals & notifications feeds | `npx shadcn@latest add @react-bits/AnimatedList-TS-TW` |
| `BlurText` | Text Animation | Hero headings on Login, Onboarding, Landing | `npx shadcn@latest add @react-bits/BlurText-TS-TW` |
| `SplitText` | Text Animation | Secondary reveal on empty states / Onboarding | `npx shadcn@latest add @react-bits/SplitText-TS-TW` |
| `Aurora` | Backgrounds | Lazy-loaded subtle ambient backdrop (Login/Onboarding/Landing only, paused when tab hidden) | `npx shadcn@latest add @react-bits/Aurora-TS-TW` |
| `DarkVeil` | Backgrounds | Optional dark-mode backdrop (Login/Onboarding/Landing only, paused when tab hidden) | `npx shadcn@latest add @react-bits/DarkVeil-TS-TW` |

> **Sandbox note:** Direct `npx shadcn@latest add` registry fetches require network access outside the sandbox. Phase 1 ships local zero-dependency accessible implementations in `apps/web/src/components/ui/` (including `StatCard` count-up) matching these exact interaction contracts; run the CLI commands above on a networked terminal if you want to drop in the upstream React Bits source files for Phase 8 flourishes.
