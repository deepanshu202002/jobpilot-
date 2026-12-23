# Third-Party Notices

JobPilot is licensed under the [MIT License](LICENSE). It builds on and integrates with the following open-source libraries, tools, and design assets:

## React Bits (reactbits.dev)

- **Source:** https://reactbits.dev
- **License:** **MIT License with Commons Clause**
- **Summary:** Free to use in personal and commercial projects, including client work. Selling, sublicensing, or redistributing the components themselves (standalone, as a template bundle, or as a direct port) is prohibited under the Commons Clause.
- **Usage note:** Candidate UI flourishes tracked in `docs/design/COMPONENTS.md` (`CountUp`, `SpotlightCard`, `AnimatedList`, `BlurText`, `SplitText`, `Aurora`, `DarkVeil`).

## Open Instinct (Architecture Inspiration)

- **Source:** https://github.com/mariagorskikh/open-instinct
- **Note:** Studied for autonomous assistant architecture, memory/skills separation, and human takeover patterns (adapted independently for JobPilot's local-first backend).

## Pi Coding Agent & Inkbox

- **Pi (`@mariozechner/pi-coding-agent`):** MIT — hardened single-agent runtime hosted locally on your PC inside `@jobpilot/mypi-gateway` with shell/file tools disabled.
- **Inkbox (`@inkbox/sdk`, `@inkbox/pi-plugin`):** Optional iMessage relay connecting your local MyPiAgent gateway to your phone.

## Core Runtime & UI Dependencies

- **React, React DOM, React Router, TanStack Query, Zustand, Zod, Drizzle ORM, Express, Playwright, Tailwind CSS, Vite, Radix UI (`@radix-ui/react-*`), grammy:** MIT / Apache-2.0
- **Lucide Icons (`lucide-react`):** ISC
- **better-sqlite3:** MIT
