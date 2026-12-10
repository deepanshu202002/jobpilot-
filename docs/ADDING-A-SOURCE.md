# Adding a New Job Source

1. Create a new adapter file under `packages/sources/src/adapters/<name>.ts` implementing `JobSource`:

```ts
import type { PolicyGuard } from '@jobpilot/core';
import { computeDedupeHash } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

export class MySource implements JobSource {
  readonly id = 'mysource';
  readonly name = 'My Source';
  readonly allowedHosts = ['api.mysource.example'] as const;

  constructor(private readonly policyGuard: PolicyGuard) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const url = 'https://api.mysource.example/jobs';
    this.policyGuard.assertAllowedUrl(url, this.allowedHosts);
    // Fetch, filter by options.lookbackHours, normalize & computeDedupeHash(...)
    return [];
  }
}
```

2. Export it from `packages/sources/src/index.ts`.
3. Register it in `createDefaultSourceRegistry` (`packages/sources/src/registry.ts`) or `ServerContext` (`apps/server/src/context.ts`).
4. Add unit tests in `packages/sources/src/sources.test.ts` using mocked `fetch` responses or fixtures.

## Adding a Browser-Based Job Source (Shared `ListCollector` + `Pacer`)

For sites rendered in the persistent browser profile, avoid writing custom scroll loops. Instead, supply a declarative `SiteSelectorsSpec` and `SiteCollectorConfig`:

1. Create `packages/sources/src/sources/<site>/selectors.ts`:
   - Define `card` (primary + fallback CSS selectors), `idAttribute`, `title`, `company`, `location`, `postedTime`, `link`, `scrollContainer` (optional hint; `ListCollector` auto-detects overflow containers), `loadMoreButton`, `nextPageLink`, `detailDescription`, and `skeletonSelectors`.
2. Create `packages/sources/src/sources/<site>/config.ts`:
   - Export `build<Site>SearchUrl(...)` (preferring recency filters verified live on the site).
   - Define `strategies` in preferred order: `['url_pagination', 'inner_scroll', 'window_scroll', 'load_more_button']` (or reuse `createGenericBoardConfig(...)`).
   - Specify `pacing` overrides (never bypassing `PolicyGuard` minimum delay floors or daily hard caps), `maxPages`, `maxItems`, `maxSessionDurationMs`, and opt-in `isEnabled` if needed.
3. Wrap the config in a thin `JobSource` adapter calling `browserScraper.withBrowserPage(...)`, `ListCollector.collect()`, and `checkPageChallengeOrExpired(...)`.
4. Add an allowlist rule in `PolicyGuard.assertAllowedJobUrl(...)` (`packages/core/src/policy-guard.ts`) to keep navigation restricted to job search/list/detail URLs only.
5. Add recorded DOM fixtures and tests in `packages/sources/src/sources.test.ts` and `packages/apply/src/collector.e2e.test.ts`.
6. Run `jobpilot doctor --sources` after wiring to confirm selector and budget health.
