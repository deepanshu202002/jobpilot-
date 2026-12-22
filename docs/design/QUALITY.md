# Design Quality, Performance & Accessibility Targets

## Performance Budgets
- **Initial JS (entry chunk, gzipped):** ≤ 120 kB target after Phase 9 route-level `React.lazy` splitting (current baseline before split: **190.34 kB** gzipped / **675.75 kB** minified across a single chunk).
- **Lazy loading:** Heavy hero backgrounds (`Aurora`, `DarkVeil`) and secondary routes (`/audit`, `/answers`, `/outreach`, `/settings`, `/setup`) must be code-split.
- **Background pause rule:** Ambient/canvas animations and count-up loops must pause when `document.hidden === true` and stay off on data screens.
- **Hardware awareness:** JobPilot runs alongside headless Chrome automation and local LLMs; zero continuous WebGL/canvas loops on Overview, Jobs, Approvals, Applications, or Log views.

## Lighthouse Targets (Desktop, Localhost Build)
- Performance: ≥ 90
- Accessibility: ≥ 95
- Best Practices: ≥ 95

## Accessibility Checklist
- WCAG AA contrast (≥ 4.5:1 normal text, ≥ 3:1 large text / UI icons) in both light and dark modes.
- Color is never the sole indicator of status (`StatusChip` pairs color + icon/dot + text label).
- Visible `:focus-visible` ring on every interactive control.
- Keyboard-only paths: `Ctrl/Cmd+K` command palette, Escape closes dialogs/drawers/popovers, Arrow keys navigate Tabs/Select/CommandPalette.
- Reduced motion respected via OS `prefers-reduced-motion` **and** persisted `Settings → Reduce animations`.
- Charts (`FunnelChart`, `ScoreRing`) include accessible labels and tabular fallback (`<table>` visually hidden / toggleable).
- Automated `axe` checks scheduled in Phase 9 once `@axe-core/playwright` or `vitest-axe` is installed outside the offline sandbox.
