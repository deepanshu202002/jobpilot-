import {
  type ApplierRunInput,
  type ApplierRunResult,
  type AtsApplier,
  runCommonAtsFlow,
} from './common.js';

export class GreenhouseApplier implements AtsApplier {
  readonly id = 'greenhouse';

  matches(url: string): boolean {
    return /greenhouse\.io|mock-greenhouse/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    return runCommonAtsFlow(input, [
      '#submit_app',
      'button[type="submit"]',
      'input[type="submit"]',
    ]);
  }
}

export class LeverApplier implements AtsApplier {
  readonly id = 'lever';

  matches(url: string): boolean {
    return /lever\.co|mock-lever/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    return runCommonAtsFlow(input, ['button.postings-btn[type="submit"]', 'button[type="submit"]']);
  }
}

export class WorkdayAssistedApplier implements AtsApplier {
  readonly id = 'workday-assisted';

  matches(url: string): boolean {
    return /myworkdayjobs\.com|workday\.com/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    // Workday flows vary heavily per employer and often require account login/multi-step review;
    // fill standard visible fields & capture screenshot, then pause as assisted if in live mode.
    const res = await runCommonAtsFlow({ ...input, mode: 'dry_run' }, []);
    if (input.mode === 'submitted' && res.status === 'filled') {
      await input.approvalManager?.notify(
        `Workday assisted fill completed for ${input.job.title} at ${input.job.company}. Please review and click final Submit in the browser profile.`,
      );
      return { ...res, status: 'blocked', error: 'Workday requires assisted final review' };
    }
    return res;
  }
}

export class GenericFallbackApplier implements AtsApplier {
  readonly id = 'generic';

  matches(): boolean {
    return true;
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    return runCommonAtsFlow(input, ['button[type="submit"]', 'input[type="submit"]']);
  }
}
