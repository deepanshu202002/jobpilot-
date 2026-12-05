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
