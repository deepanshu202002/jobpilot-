import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import type { Job, Profile, ProfileFact, TailoredDocument } from '@jobpilot/shared';
import type { ApprovalManager } from '@jobpilot/channels';
import type { AnswerBankResolver } from '../answer-resolver.js';
import { detectSecurityWall } from '../captcha-detector.js';

export interface ApplierRunInput {
  page: Page;
  job: Job;
  profile: Profile | null;
  facts: readonly ProfileFact[];
  tailoredDocument: TailoredDocument | null;
  mode: 'dry_run' | 'submitted';
  screenshotPath: string;
  answerResolver: AnswerBankResolver;
  approvalManager?: ApprovalManager;
}

export interface ApplierRunResult {
  status: 'filled' | 'submitted' | 'blocked' | 'failed';
  fieldsFilled: number;
  screenshotPath: string;
  error?: string;
}

export interface AtsApplier {
  readonly id: string;
  matches(url: string): boolean;
  apply(input: ApplierRunInput): Promise<ApplierRunResult>;
}

export async function fillStandardFormFields(input: ApplierRunInput): Promise<number> {
  const { page, job, profile, facts, tailoredDocument, answerResolver } = input;
  let filledCount = 0;

  // Fill text/email/tel/url/textarea inputs by inspecting label, placeholder, name, aria-label
  const inputs = page.locator(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea',
  );
  const count = await inputs.count();

  for (let i = 0; i < count; i++) {
    const el = inputs.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;

    const currentVal = await el.inputValue().catch(() => '');
    if (currentVal.trim().length > 0) continue;

    const idAttr = await el.getAttribute('id');
    const nameAttr = await el.getAttribute('name');
    const placeholderAttr = await el.getAttribute('placeholder');
    const ariaAttr = await el.getAttribute('aria-label');

    let labelText = '';
    if (idAttr) {
      labelText = await page
        .locator(`label[for="${idAttr}"]`)
        .first()
        .innerText()
        .catch(() => '');
    }

    const question = [labelText, ariaAttr, placeholderAttr, nameAttr]
      .filter(Boolean)
      .join(' ')
      .trim();

    if (!question) continue;

    const answer = await answerResolver.resolveQuestion({
      question,
      job,
      profile,
      facts,
      askIfMissing: true,
    });

    if (answer) {
      await el.fill(answer);
      filledCount += 1;
    }
  }

  // Upload tailored resume PDF if file input present and PDF exists
  const fileInput = page.locator('input[type="file"]').first();
  if (
    (await fileInput.count()) > 0 &&
    tailoredDocument?.resumePdfPath &&
    fs.existsSync(tailoredDocument.resumePdfPath)
  ) {
    await fileInput.setInputFiles(tailoredDocument.resumePdfPath);
    filledCount += 1;
  }

  return filledCount;
}

export async function runCommonAtsFlow(
  input: ApplierRunInput,
  submitSelectors: readonly string[],
): Promise<ApplierRunResult> {
  const { page, job, mode, screenshotPath, approvalManager } = input;
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });

  await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });

  const wall = await detectSecurityWall(page);
  if (wall.kind === 'captcha' || wall.kind === 'login') {
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await approvalManager?.notify(
      `Application paused for ${job.title} at ${job.company}: ${wall.detail}`,
    );
    return {
      status: 'blocked',
      fieldsFilled: 0,
      screenshotPath,
      error: wall.detail,
    };
  }

  if (wall.kind === 'otp') {
    if (!approvalManager) {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'blocked',
        fieldsFilled: 0,
        screenshotPath,
        error: wall.detail,
      };
    }
    const otp = await approvalManager.askOtp(job, new URL(job.url).hostname);
    const otpInput = page
      .locator('input[name*="otp" i], input[name*="code" i], input[autocomplete="one-time-code"]')
      .first();
    await otpInput.fill(otp);
    // Discard otp reference by not storing or logging it
  }

  const fieldsFilled = await fillStandardFormFields(input);
  await page.screenshot({ path: screenshotPath, fullPage: true });

  if (mode === 'dry_run') {
    return {
      status: 'filled',
      fieldsFilled,
      screenshotPath,
    };
  }

  for (const sel of submitSelectors) {
    const btn = page.locator(sel).first();
    if ((await btn.count()) > 0 && (await btn.isVisible())) {
      await btn.click();
      await page.waitForTimeout(1000);
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'submitted',
        fieldsFilled,
        screenshotPath,
      };
    }
  }

  return {
    status: 'failed',
    fieldsFilled,
    screenshotPath,
    error: 'Submit button not found on page',
  };
}
