# JobPilot Design System

## 1. Visual Direction
Calm, professional, data-forward workspace. Crisp neutral surfaces, restrained accent color, zero looping animations on data screens, full WCAG AA contrast in both light and dark modes.

## 2. Color Tokens (CSS Variables in `apps/web/src/index.css`)

All color variables store RGB triplets (`R G B`) so Tailwind opacity modifiers (`bg-accent/10`) work cleanly across light and dark modes.

| Token | Light | Dark | Purpose |
| --- | --- | --- | --- |
| `--color-bg` | `248 250 252` | `9 13 22` | App canvas |
| `--color-surface` | `255 255 255` | `15 23 42` | Cards, panels, tables |
| `--color-surface-muted` | `241 245 249` | `30 41 59` | Subtle wells, table headers, hover |
| `--color-surface-elevated` | `255 255 255` | `23 32 51` | Dialogs, drawers, popovers, command palette |
| `--color-border` | `226 232 240` | `51 65 85` | Default dividers |
| `--color-border-strong` | `203 213 225` | `71 85 105` | Active / focused inputs |
| `--color-fg` | `15 23 42` | `241 245 249` | Primary text (AA+) |
| `--color-fg-muted` | `71 85 105` | `148 163 184` | Secondary text (AA+) |
| `--color-accent` | `37 99 235` | `59 130 246` | Primary actions & active nav |
| `--color-accent-fg` | `255 255 255` | `255 255 255` | Text on accent |
| `--color-success` | `21 128 61` | `34 197 94` | Applied, passed, connected |
| `--color-warning` | `180 83 9` | `245 158 11` | Needs attention, review band |
| `--color-danger` | `185 28 28` | `239 68 68` | Errors, destructive, pause/stop |
| `--color-info` | `3 105 161` | `56 189 248` | Informational states |
| `--color-neutral` | `100 116 139` | `148 163 184` | Skipped, inactive, expired |
| `--color-score-high` | `21 128 61` | `34 197 94` | Match score ≥ 80 |
| `--color-score-good` | `3 105 161` | `56 189 248` | Match score 70–79 |
| `--color-score-mid` | `180 83 9` | `245 158 11` | Match score 55–69 |
| `--color-score-low` | `185 28 28` | `239 68 68` | Match score < 55 |

## 3. Typography, Spacing & Elevation
- **UI Sans:** `Inter, ui-sans-serif, system-ui, sans-serif`
- **Mono (logs/IDs/code):** `JetBrains Mono, ui-monospace, SFMono-Regular, monospace`
- **Spacing scale:** 4px base (`1 = 4px`, `2 = 8px`, `3 = 12px`, `4 = 16px`, `6 = 24px`, `8 = 32px`).
- **Radii:** `--radius-sm: 8px`, `--radius-md: 12px`, `--radius-lg: 16px`, `--radius-pill: 9999px`.
- **Elevation:** `--shadow-sm`, `--shadow-md`, `--shadow-lg` (tuned softer on light, crisp hairline border on dark).

## 4. Theme Switching
- `theme`: `'system' | 'light' | 'dark'` (default `'system'`, persisted in `localStorage` under `jobpilot_theme`).
- `system` follows `window.matchMedia('(prefers-color-scheme: dark)')` live.

## 5. Motion Rules & Performance Budget
- Durations: `--motion-fast: 150ms`, `--motion-base: 220ms`, `--motion-slow: 300ms`.
- Easing: `--ease-standard: cubic-bezier(0.2, 0, 0, 1)`.
- **No looping animations on data screens.**
- **Reduced motion:** Honors both OS `prefers-reduced-motion: reduce` and the persisted global `reduceAnimations` switch in Settings (`data-reduce-motion="true"` on `<html>`).
- **Background effects (WebGL/canvas/ambient CSS):** Allowed only on Login, Onboarding, and the public landing page; lazy-loaded and paused when `document.hidden` is true.
- **Note on Mode escalation dialog:** Per the completed Conversation Flow redesign (Phases 1–8), legacy `YES <code>` confirmation codes were removed in favor of backend-verified natural conversation (two-message rule for standing rules, Dashboard button confirmations for manual UI actions). Phase 2's Mode escalation dialog explains the exact effect and backend enforcement accurately without re-introducing removed confirmation codes.
