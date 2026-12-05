# Adding a New ATS Applier

1. Create an `AtsApplier` implementation in `packages/apply/src/appliers/`:

```ts
import {
  type ApplierRunInput,
  type ApplierRunResult,
  type AtsApplier,
  runCommonAtsFlow,
} from './common.js';

export class MyAtsApplier implements AtsApplier {
  readonly id = 'my-ats';

  matches(url: string): boolean {
    return /myats\.example/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    return runCommonAtsFlow(input, ['button[type="submit"]']);
  }
}
```

2. Add the applier instance before `GenericFallbackApplier` in `ApplicationRunner` (`packages/apply/src/dry-run-engine.ts`).
3. Add an HTML fixture in `fixtures/ats/` and a Playwright dry-run e2e test in `packages/apply/src/apply.test.ts`.
4. Ensure CAPTCHAs/2FA trigger `detectSecurityWall` so runs pause cleanly without attempting bypasses.
