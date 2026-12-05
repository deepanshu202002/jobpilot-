# Contributing to jobpilot

Thank you for contributing to `jobpilot`!

## Development Setup

```bash
pnpm install
pnpm build
pnpm lint
pnpm test
```

## Guidelines

1. Follow the package boundaries described in `docs/ARCHITECTURE.md` (routes stay thin, business logic lives in `packages/*`, DB access lives in `packages/db/src/repositories/*`).
2. Validate all external boundaries with Zod schemas from `@jobpilot/shared`.
3. Never commit `.env` files, API keys, or personal resumes. `gitleaks` runs in CI and Husky `lint-staged` runs before commits.
4. Add unit or integration tests (`*.test.ts`) for every new source, applier, channel, or repository change.
5. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:`).
