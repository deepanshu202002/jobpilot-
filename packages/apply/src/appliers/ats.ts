import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from 'playwright';
import { detectSecurityWall } from '../captcha-detector.js';
import {
  type ApplierRunInput,
  type ApplierRunResult,
  type AtsApplier,
  fillFormFieldsDetailed,
  fillStandardFormFields,
  resolveLoginWallIfPossible,
  runCommonAtsFlow,
} from './common.js';

async function clickFirstVisible(locators: readonly Locator[]): Promise<boolean> {
  for (const loc of locators) {
    if (
      (await loc.count()) > 0 &&
      (await loc
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await loc.first().click();
      return true;
    }
  }
  return false;
}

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
      await input.approvalManager
        ?.notify(
          `Workday assisted fill completed for ${input.job.title} at ${input.job.company}. Please review and click final Submit in the browser profile.`,
        )
        .catch(() => undefined);
      return { ...res, status: 'blocked', error: 'Workday requires assisted final review' };
    }
    return res;
  }
}

export class NaukriApplier implements AtsApplier {
  readonly id = 'naukri';

  matches(url: string): boolean {
    return /naukri\.com/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    const { page, job, mode, screenshotPath, approvalManager } = input;
    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });

    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page
      .waitForSelector('#apply-button, .apply-button, #already-applied, button:has-text("Apply")', {
        timeout: 8_000,
      })
      .catch(() => undefined);

    const initialWall = await detectSecurityWall(page);
    const { wall, overrideError } = await resolveLoginWallIfPossible(input, initialWall);
    if (
      wall.kind === 'captcha' ||
      wall.kind === 'login' ||
      wall.kind === 'otp' ||
      wall.kind === 'mfa' ||
      wall.kind === 'passkey' ||
      wall.kind === 'google_approval'
    ) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      const msg = overrideError || wall.detail;
      await approvalManager
        ?.notify(`Naukri application paused for ${job.title} at ${job.company}: ${msg}`)
        .catch(() => undefined);
      return { status: 'blocked', fieldsFilled: 0, screenshotPath, error: msg };
    }

    if (mode === 'dry_run') {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { status: 'filled', fieldsFilled: 0, screenshotPath };
    }

    // Already applied check
    const alreadyApplied = page.locator(
      '#already-applied, .already-applied, button:has-text("Applied")',
    );
    if (
      (await alreadyApplied.count()) > 0 &&
      (await alreadyApplied
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { status: 'submitted', fieldsFilled: 0, screenshotPath };
    }

    // External company-site apply opens another tab
    const companySiteBtn = page.locator(
      '#company-site-button, button:has-text("Apply on company site"), a:has-text("Apply on company site")',
    );
    if (
      (await companySiteBtn.count()) > 0 &&
      (await companySiteBtn
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      const popupPromise = page
        .context()
        .waitForEvent('page', { timeout: 6_000 })
        .catch(() => null);
      await companySiteBtn.first().click();
      const popup = await popupPromise;
      const targetPage = popup ?? page;
      await targetPage.waitForLoadState('domcontentloaded').catch(() => undefined);
      const extFilled = await fillStandardFormFields({ ...input, page: targetPage });
      const clickedExtSubmit = await clickFirstVisible([
        targetPage.locator('#submit_app'),
        targetPage.locator('button[type="submit"]'),
        targetPage.locator('input[type="submit"]'),
      ]);
      await targetPage.waitForTimeout(1500);
      await targetPage.screenshot({ path: screenshotPath, fullPage: true });
      if (popup) await popup.close().catch(() => undefined);
      return clickedExtSubmit
        ? { status: 'submitted', fieldsFilled: extFilled, screenshotPath }
        : {
            status: 'blocked',
            fieldsFilled: extFilled,
            screenshotPath,
            error: 'Redirected to external company career site — complete final step manually.',
          };
    }

    // Click Naukri Apply button
    const clickedApply = await clickFirstVisible([
      page.locator('#apply-button'),
      page.locator('button.apply-button'),
      page.locator('button:has-text("Apply")'),
      page.locator('a:has-text("Apply")'),
    ]);

    if (!clickedApply) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'failed',
        fieldsFilled: 0,
        screenshotPath,
        error: 'Naukri Apply button not found on posting page',
      };
    }

    await page.waitForTimeout(2000);
    let totalFilled = 0;

    // Handle Naukri chatbot / questionnaire drawer if opened
    for (let step = 0; step < 5; step++) {
      const confirmed = page.locator(
        '#already-applied, .already-applied, button:has-text("Applied"), :text-matches("successfully applied|application submitted", "i")',
      );
      if (
        (await confirmed.count()) > 0 &&
        (await confirmed
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        await page.screenshot({ path: screenshotPath, fullPage: true });
        return { status: 'submitted', fieldsFilled: totalFilled, screenshotPath };
      }

      const drawerVisible = await page
        .locator('.chatbot_Drawer, .apply-questions, [class*="chatbot"]')
        .first()
        .isVisible()
        .catch(() => false);
      if (!drawerVisible) break;

      totalFilled += await fillStandardFormFields(input);
      const progressed = await clickFirstVisible([
        page.locator('.chatbot_Drawer button:has-text("Save")'),
        page.locator('.chatbot_Drawer button:has-text("Submit")'),
        page.locator('.chatbot_Drawer button:has-text("Next")'),
        page.locator('button[type="submit"]'),
      ]);
      if (!progressed) break;
      await page.waitForTimeout(1500);
    }

    await page.waitForTimeout(1000);
    await page.screenshot({ path: screenshotPath, fullPage: true });

    const finalConfirmed = await page
      .locator(
        '#already-applied, .already-applied, button:has-text("Applied"), :text-matches("successfully applied|application submitted", "i")',
      )
      .first()
      .isVisible()
      .catch(() => false);

    if (finalConfirmed) {
      return { status: 'submitted', fieldsFilled: totalFilled, screenshotPath };
    }

    return {
      status: 'blocked',
      fieldsFilled: totalFilled,
      screenshotPath,
      error: 'Naukri did not confirm submission (check screenshot or questionnaire).',
    };
  }
}

export class CuttshortApplier implements AtsApplier {
  readonly id = 'cuttshort';

  matches(url: string): boolean {
    return /cutshort\.io/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    const { page, job, mode, screenshotPath, approvalManager } = input;
    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });

    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page
      .waitForSelector(
        'button:has-text("Apply"), button:has-text("Quick Apply"), button:has-text("Applied")',
        {
          timeout: 8_000,
        },
      )
      .catch(() => undefined);

    const wall = await detectSecurityWall(page);
    if (wall.kind === 'captcha' || wall.kind === 'login') {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      await approvalManager
        ?.notify(`Cutshort application paused for ${job.title} at ${job.company}: ${wall.detail}`)
        .catch(() => undefined);
      return { status: 'blocked', fieldsFilled: 0, screenshotPath, error: wall.detail };
    }

    if (mode === 'dry_run') {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { status: 'filled', fieldsFilled: 0, screenshotPath };
    }

    const clicked = await clickFirstVisible([
      page.locator('button:has-text("Quick Apply")'),
      page.locator('button:has-text("Apply")'),
    ]);
    if (!clicked) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'failed',
        fieldsFilled: 0,
        screenshotPath,
        error: 'Cutshort Apply button not found on posting page',
      };
    }

    await page.waitForTimeout(1500);
    const filled = await fillStandardFormFields(input);
    await clickFirstVisible([
      page.locator('button:has-text("Submit")'),
      page.locator('button:has-text("Confirm")'),
      page.locator('button[type="submit"]'),
    ]);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: screenshotPath, fullPage: true });

    const confirmed = await page
      .locator('button:has-text("Applied"), :text-matches("applied|application sent", "i")')
      .first()
      .isVisible()
      .catch(() => false);

    return confirmed
      ? { status: 'submitted', fieldsFilled: filled, screenshotPath }
      : {
          status: 'blocked',
          fieldsFilled: filled,
          screenshotPath,
          error: 'Cutshort did not show Applied confirmation (check screenshot).',
        };
  }
}

export class LinkedInApplier implements AtsApplier {
  readonly id = 'linkedin';

  matches(url: string): boolean {
    return /linkedin\.com\/jobs/i.test(url);
  }

  async apply(input: ApplierRunInput): Promise<ApplierRunResult> {
    const { page, job, mode, screenshotPath, approvalManager } = input;
    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });

    await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page
      .waitForSelector(
        'button.jobs-apply-button, button:has-text("Easy Apply"), button:has-text("Applied")',
        {
          timeout: 8_000,
        },
      )
      .catch(() => undefined);

    const initialWall = await detectSecurityWall(page);
    const { wall, overrideError } = await resolveLoginWallIfPossible(input, initialWall);
    if (
      wall.kind === 'captcha' ||
      wall.kind === 'login' ||
      wall.kind === 'mfa' ||
      wall.kind === 'passkey' ||
      wall.kind === 'google_approval'
    ) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      const msg = overrideError || wall.detail;
      await approvalManager
        ?.notify(`LinkedIn application paused for ${job.title} at ${job.company}: ${msg}`)
        .catch(() => undefined);
      return { status: 'blocked', fieldsFilled: 0, screenshotPath, error: msg };
    }

    if (mode === 'dry_run') {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { status: 'filled', fieldsFilled: 0, screenshotPath };
    }

    const easyApplyBtn = page.locator(
      'button.jobs-apply-button:has-text("Easy Apply"), button:has-text("Easy Apply")',
    );
    const hasEasyApply =
      (await easyApplyBtn.count()) > 0 &&
      (await easyApplyBtn
        .first()
        .isVisible()
        .catch(() => false));

    if (!hasEasyApply) {
      // Check if an external "Apply" button links to the company's career portal
      const externalApplyBtn = page.locator(
        'button.jobs-apply-button, a.jobs-apply-button, a:has-text("Apply"), button:has-text("Apply")',
      );
      const hasExternalApply =
        (await externalApplyBtn.count()) > 0 &&
        (await externalApplyBtn
          .first()
          .isVisible()
          .catch(() => false));

      if (hasExternalApply) {
        const popupPromise = page
          .context()
          .waitForEvent('page', { timeout: 6_000 })
          .catch(() => null);
        await externalApplyBtn.first().click().catch(() => undefined);
        const popup = await popupPromise;
        const extPage = popup ?? page;
        await extPage.waitForLoadState('domcontentloaded').catch(() => undefined);
        await extPage.waitForTimeout(1_000);
        const extUrl = extPage.url();
        const isSafeExternalUrl =
          Boolean(extUrl) &&
          !/linkedin\.com\/jobs/i.test(extUrl) &&
          /^https:\/\//i.test(extUrl) &&
          !/^https:\/\/(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|169\.254\.|0\.|localhost\b)/i.test(
            extUrl,
          );
        if (isSafeExternalUrl) {
          try {
            const extInput: ApplierRunInput = {
              ...input,
              page: extPage,
              job: { ...job, url: extUrl },
            };
            const delegated =
              new GreenhouseApplier().matches(extUrl)
                ? await new GreenhouseApplier().apply(extInput)
                : new LeverApplier().matches(extUrl)
                  ? await new LeverApplier().apply(extInput)
                  : new WorkdayAssistedApplier().matches(extUrl)
                    ? await new WorkdayAssistedApplier().apply(extInput)
                    : await new GenericFallbackApplier().apply(extInput);
            return delegated;
          } finally {
            if (popup) await popup.close().catch(() => undefined);
          }
        }
        if (popup) await popup.close().catch(() => undefined);
      }

      await page.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'blocked',
        fieldsFilled: 0,
        screenshotPath,
        error: 'Job does not offer LinkedIn Easy Apply and external career URL could not be opened.',
      };
    }

    await easyApplyBtn.first().click();
    await page
      .locator('.jobs-easy-apply-modal, [role="dialog"]')
      .first()
      .waitFor({ state: 'visible', timeout: 4_000 })
      .catch(() => undefined);

    let totalFilled = 0;
    const allMissingQuestions: string[] = [];
    let lastModalSignature = '';

    for (let step = 0; step < 8; step++) {
      const modal = page.locator('.jobs-easy-apply-modal, [role="dialog"]').first();
      const modalVisible = (await modal.count().catch(() => 0)) > 0;
      const surface = modalVisible ? modal : page;

      const fillDetails = await fillFormFieldsDetailed(input, surface);
      totalFilled += fillDetails.filledCount;
      for (const q of fillDetails.missingQuestions) {
        if (!allMissingQuestions.includes(q)) allMissingQuestions.push(q);
      }

      // Fingerprint modal BEFORE clicking Next/Review so we detect immediately if validation stalls us on the same page
      const currentSignature = (
        modalVisible
          ? await modal.innerText().catch(() => '')
          : await page.locator('body').innerText().catch(() => '')
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);

      if (step > 0 && currentSignature === lastModalSignature && allMissingQuestions.length > 0) {
        break;
      }

      const submittedBtn = await clickFirstVisible([
        page.locator('button[aria-label*="Submit application" i]'),
        page.locator('button:has-text("Submit application")'),
      ]);
      if (submittedBtn) {
        await page.waitForTimeout(800);
        await page.screenshot({ path: screenshotPath, fullPage: true });
        return {
          status: 'submitted',
          fieldsFilled: totalFilled,
          screenshotPath,
          ...(allMissingQuestions.length > 0 ? { missingQuestions: allMissingQuestions } : {}),
        };
      }

      const nextClicked = await clickFirstVisible([
        page.locator('button[aria-label*="Review your application" i]'),
        page.locator('button:has-text("Review")'),
        page.locator('button[aria-label*="Continue to next step" i]'),
        page.locator('button:has-text("Next")'),
      ]);
      if (!nextClicked) break;

      await page.waitForTimeout(450);

      // Check immediately if clicking Next/Review triggered validation errors and stayed on the same modal page
      const nextSignature = (
        modalVisible
          ? await modal.innerText().catch(() => '')
          : await page.locator('body').innerText().catch(() => '')
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);

      const hasValidationError = await surface
        .locator(
          '.artdeco-inline-feedback--error, [data-test-form-element-error], :text-matches("Invalid input|This field is required|Please enter a valid", "i")',
        )
        .first()
        .isVisible()
        .catch(() => false);

      if (hasValidationError || nextSignature === currentSignature) {
        if (allMissingQuestions.length === 0) {
          const invalidLabels = await surface
            .locator('.artdeco-inline-feedback--error, [data-test-form-element-error]')
            .evaluateAll((errs) =>
              errs
                .map((e) => {
                  const box = (e as unknown as { closest(s: string): { textContent?: string | null } | null }).closest(
                    'div, fieldset',
                  );
                  return (box?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
                })
                .filter(Boolean),
            )
            .catch(() => [] as string[]);
          for (const lbl of invalidLabels) {
            if (!allMissingQuestions.includes(lbl)) allMissingQuestions.push(lbl);
          }
        }
        break;
      }

      lastModalSignature = currentSignature;
    }

    await page.screenshot({ path: screenshotPath, fullPage: true });
    const qNote =
      allMissingQuestions.length > 0
        ? ` Need your answers for: ${allMissingQuestions.slice(0, 4).join(' | ')}. Save them in Dashboard -> Answer Bank (or reply with the answers) and retry.`
        : ' (check screenshot in Dashboard -> Applications).';
    return {
      status: 'blocked',
      fieldsFilled: totalFilled,
      screenshotPath,
      ...(allMissingQuestions.length > 0 ? { missingQuestions: allMissingQuestions } : {}),
      error: `LinkedIn Easy Apply paused on form step.${qNote}`,
    };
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
