import fs from 'node:fs';
import path from 'node:path';
import type { Frame, Locator, Page } from 'playwright';
import type { Job, Profile, ProfileFact, Resume, TailoredDocument } from '@jobpilot/shared';
import type { ApprovalManager } from '@jobpilot/channels';
import type { AnswerBankResolver } from '../answer-resolver.js';
import { detectSecurityWall, type SecurityWallCheck } from '../captcha-detector.js';
import type { WebsiteLoginBroker } from '../credential-broker.js';

export interface ApplierRunInput {
  page: Page;
  job: Job;
  profile: Profile | null;
  facts: readonly ProfileFact[];
  resume?: Resume | null;
  fallbackResumePath?: string | null;
  tailoredDocument: TailoredDocument | null;
  mode: 'dry_run' | 'submitted';
  screenshotPath: string;
  answerResolver: AnswerBankResolver;
  approvalManager?: ApprovalManager;
  credentialBroker?: WebsiteLoginBroker;
  userId?: string;
}

export interface FormFillDetails {
  filledCount: number;
  missingQuestions: string[];
  resumeUploaded: boolean;
}

/**
 * Shared portal login-wall handler used by both NaukriApplier and runCommonAtsFlow.
 * Uses the backend WebsiteLoginBroker when saved credentials exist, never exposing secrets.
 */
export async function resolveLoginWallIfPossible(
  input: ApplierRunInput,
  initialWall: SecurityWallCheck,
): Promise<{ wall: SecurityWallCheck; overrideError?: string }> {
  if (initialWall.kind !== 'login' || !input.credentialBroker) {
    return { wall: initialWall };
  }
  const userId = input.userId ?? 'owner';
  const hasSaved = input.credentialBroker.checkCredentials(userId, input.job.url);
  const loginRes = hasSaved
    ? await input.credentialBroker.loginOnPage(input.page, {
        userId,
        siteOrUrl: input.job.url,
      })
    : await input.credentialBroker.ensurePortalSessionOnPage(input.page, input.page.context(), {
        userId,
        portalUrl: input.job.url,
        trustProfile: input.profile?.preferences?.trustProfile,
      });

  if (loginRes.outcome === 'login_successful' || loginRes.outcome === 'account_created') {
    await input.page
      .goto(input.job.url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      .catch(() => undefined);
    const nextWall = await detectSecurityWall(input.page);
    return { wall: nextWall };
  }
  if (
    loginRes.outcome === 'additional_verification_required' ||
    loginRes.outcome === 'browser_blocked' ||
    loginRes.outcome === 'consent_blocked'
  ) {
    return {
      wall: {
        kind: loginRes.verificationKind ?? 'otp',
        promptNumber: loginRes.promptNumber ?? null,
        detail: loginRes.message,
      },
      overrideError: loginRes.message,
    };
  }
  return {
    wall: initialWall,
    overrideError: loginRes.message,
  };
}

export interface ApplierRunResult {
  status: 'filled' | 'submitted' | 'unconfirmed' | 'blocked' | 'failed';
  fieldsFilled: number;
  screenshotPath: string;
  confirmationRef?: string | null;
  answers?: Record<string, string> | null;
  missingQuestions?: string[];
  error?: string;
}

export interface AtsApplier {
  readonly id: string;
  matches(url: string): boolean;
  apply(input: ApplierRunInput): Promise<ApplierRunResult>;
}

export function pickResumePathForUpload(input: ApplierRunInput): string | null {
  const candidates = [
    input.tailoredDocument?.resumePdfPath,
    input.fallbackResumePath,
    input.resume?.filePath,
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function normalizeNumericHintAnswer(question: string, answer: string): string {
  if (/write\s+\d+|whole\s*number|numeric|digits?\s*only|in\s+lakhs/i.test(question)) {
    const trimmed = answer.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const m = trimmed.match(/\d+(?:\.\d+)?/);
      if (m) return m[0];
    }
  }
  return answer;
}

export async function fillFormFieldsDetailed(
  input: ApplierRunInput,
  targetSurface?: Page | Frame | Locator,
): Promise<FormFillDetails> {
  const { page, job, profile, facts, resume, tailoredDocument, answerResolver, approvalManager } =
    input;
  const surface = targetSurface ?? page;
  let filledCount = 0;
  const missingQuestions: string[] = [];
  let resumeUploaded = false;

  const canAsk = approvalManager
    ? typeof approvalManager.canAskInteractive === 'function'
      ? approvalManager.canAskInteractive()
      : true
    : false;

  // Single-shot DOM snapshot of visible unfilled text/textarea fields
  const inputs = surface.locator(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="image"]):not([type="reset"]), textarea',
  );
  const textFieldsMeta = await inputs
    .evaluateAll((els) =>
      els.map((rawEl, idx) => {
        const el = rawEl as unknown as {
          getAttribute(k: string): string | null;
          value?: string;
          hasAttribute(k: string): boolean;
          closest(sel: string): unknown;
          previousElementSibling: { tagName: string; textContent: string | null } | null;
          ownerDocument: { querySelector(s: string): { textContent: string | null } | null };
          getBoundingClientRect(): { width: number; height: number };
        };
        const rect = el.getBoundingClientRect();
        const visible = rect.width > 0 && rect.height > 0;
        const type = (el.getAttribute('type') || '').toLowerCase();
        const role = (el.getAttribute('role') || '').toLowerCase();
        const inNavChrome = Boolean(
          el.closest('nav, header, footer, [role="navigation"], [role="search"]'),
        );
        const currentVal = (el.value ?? '').trim();
        const idAttr = el.getAttribute('id') || '';
        const nameAttr = el.getAttribute('name') || '';
        const placeholderAttr = el.getAttribute('placeholder') || '';
        const ariaAttr = el.getAttribute('aria-label') || '';
        let labelText = '';
        if (idAttr && el.ownerDocument) {
          const esc = idAttr.replace(/"/g, '\\"');
          labelText = el.ownerDocument.querySelector(`label[for="${esc}"]`)?.textContent || '';
        }
        if (!labelText) {
          const wrap = el.closest('label') as { textContent?: string | null } | null;
          if (wrap) labelText = wrap.textContent || '';
          else if (
            el.previousElementSibling &&
            /LABEL|SPAN|P|DIV/.test(el.previousElementSibling.tagName) &&
            (el.previousElementSibling.textContent || '').length < 200
          ) {
            labelText = el.previousElementSibling.textContent || '';
          }
        }
        const question = [labelText, ariaAttr, placeholderAttr, nameAttr]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
        return {
          idx,
          visible,
          skip:
            !visible ||
            currentVal.length > 0 ||
            type === 'search' ||
            role === 'searchbox' ||
            inNavChrome ||
            !question ||
            /^(search|search jobs|keyword|filter|newsletter|subscribe)\b/i.test(question),
          question,
          required,
        };
      }),
    )
    .catch(
      () =>
        [] as Array<{
          idx: number;
          visible: boolean;
          skip: boolean;
          question: string;
          required: boolean;
        }>,
    );

  // Single-shot DOM snapshot of visible <select> dropdowns
  const selects = surface.locator('select');
  const selectFieldsMeta = await selects
    .evaluateAll((els) =>
      els.map((rawEl, idx) => {
        const el = rawEl as unknown as {
          getAttribute(k: string): string | null;
          value?: string;
          hasAttribute(k: string): boolean;
          closest(sel: string): unknown;
          previousElementSibling: { tagName: string; textContent: string | null } | null;
          ownerDocument: { querySelector(s: string): { textContent: string | null } | null };
          options: ArrayLike<{ value: string; text: string | null }>;
          getBoundingClientRect(): { width: number; height: number };
        };
        const rect = el.getBoundingClientRect();
        const visible = rect.width > 0 && rect.height > 0;
        const inNavChrome = Boolean(
          el.closest('nav, header, footer, [role="navigation"], [role="search"]'),
        );
        const idAttr = el.getAttribute('id') || '';
        const nameAttr = el.getAttribute('name') || '';
        const ariaAttr = el.getAttribute('aria-label') || '';
        let labelText = '';
        if (idAttr && el.ownerDocument) {
          const esc = idAttr.replace(/"/g, '\\"');
          labelText = el.ownerDocument.querySelector(`label[for="${esc}"]`)?.textContent || '';
        }
        if (!labelText) {
          const wrap = el.closest('label') as { textContent?: string | null } | null;
          if (wrap) labelText = wrap.textContent || '';
          else if (
            el.previousElementSibling &&
            /LABEL|SPAN|P|DIV/.test(el.previousElementSibling.tagName) &&
            (el.previousElementSibling.textContent || '').length < 200
          ) {
            labelText = el.previousElementSibling.textContent || '';
          }
        }
        const question = [labelText, ariaAttr, nameAttr]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        const options = Array.from(el.options ?? [])
          .map((o) => ({ value: o.value ?? '', text: (o.text ?? '').trim() }))
          .filter((o) => o.text.length > 0);
        const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
        return {
          idx,
          skip: !visible || inNavChrome || !question,
          question,
          options,
          required,
        };
      }),
    )
    .catch(
      () =>
        [] as Array<{
          idx: number;
          skip: boolean;
          question: string;
          options: Array<{ value: string; text: string }>;
          required: boolean;
        }>,
    );

  // Single-shot DOM snapshot of visible unchecked radio groups (e.g. Yes / No screening questions)
  const radioGroups = surface.locator('fieldset, [role="radiogroup"]');
  const radioGroupsMeta = await radioGroups
    .evaluateAll((els) =>
      els.map((rawGroup, idx) => {
        const g = rawGroup as unknown as {
          querySelector(s: string): { textContent?: string | null } | null;
          querySelectorAll(s: string): ArrayLike<{
            checked?: boolean;
            value?: string;
            id?: string;
            getAttribute(k: string): string | null;
            ownerDocument: { querySelector(s: string): { textContent?: string | null } | null };
          }>;
          getAttribute(k: string): string | null;
          hasAttribute(k: string): boolean;
          getBoundingClientRect(): { width: number; height: number };
        };
        const rect = g.getBoundingClientRect();
        const visible = rect.width > 0 && rect.height > 0;
        const radios = Array.from(g.querySelectorAll('input[type="radio"]'));
        const alreadyChecked = radios.some((r) => Boolean(r.checked));
        const legend =
          g.querySelector('legend')?.textContent ||
          g.querySelector('[data-test-form-element-label]')?.textContent ||
          g.querySelector('.fb-dash-form-element__label')?.textContent ||
          g.getAttribute('aria-label') ||
          '';
        const question = legend.replace(/\s+/g, ' ').trim();
        const options = radios.map((r, rIdx) => {
          let label = '';
          if (r.id && r.ownerDocument) {
            const esc = r.id.replace(/"/g, '\\"');
            label = r.ownerDocument.querySelector(`label[for="${esc}"]`)?.textContent || '';
          }
          return {
            radioIdx: rIdx,
            value: (r.value ?? '').trim(),
            text: label.replace(/\s+/g, ' ').trim() || (r.value ?? '').trim(),
          };
        });
        const required =
          radios.length > 0 && (question.includes('*') || g.hasAttribute('required'));
        return {
          idx,
          skip: !visible || radios.length === 0 || alreadyChecked || !question,
          question,
          options,
          required,
        };
      }),
    )
    .catch(
      () =>
        [] as Array<{
          idx: number;
          skip: boolean;
          question: string;
          options: Array<{ radioIdx: number; value: string; text: string }>;
          required: boolean;
        }>,
    );

  // Batch resolve EVERY visible question in one pass (fast in-memory + 1 batched AI call if configured)
  const batchItems: Array<{
    id: string;
    question: string;
    fieldType: 'text' | 'select' | 'radio';
    options?: string[];
  }> = [];

  for (const tf of textFieldsMeta) {
    if (!tf.skip)
      batchItems.push({ id: `text:${tf.idx}`, question: tf.question, fieldType: 'text' });
  }
  for (const sf of selectFieldsMeta) {
    if (!sf.skip) {
      batchItems.push({
        id: `select:${sf.idx}`,
        question: sf.question,
        fieldType: 'select',
        options: sf.options.map((o) => o.text),
      });
    }
  }
  for (const rg of radioGroupsMeta) {
    if (!rg.skip) {
      batchItems.push({
        id: `radio:${rg.idx}`,
        question: rg.question,
        fieldType: 'radio',
        options: rg.options.map((o) => o.text),
      });
    }
  }

  const resolvedMap = await answerResolver.resolveBatchWithMeta({
    questions: batchItems,
    job,
    profile,
    facts,
    resume,
    askIfMissing: canAsk,
  });

  // Apply resolved values to text inputs
  for (const tf of textFieldsMeta) {
    if (tf.skip) continue;
    const res = resolvedMap[`text:${tf.idx}`];
    if (res?.answer) {
      const formatted = normalizeNumericHintAnswer(tf.question, res.answer);
      await inputs
        .nth(tf.idx)
        .fill(formatted)
        .catch(() => undefined);
      filledCount += 1;
    } else if (tf.required || (res && res.classification !== 'factual')) {
      if (!missingQuestions.includes(tf.question)) {
        missingQuestions.push(tf.question);
      }
    }
  }

  // Apply resolved values to <select> dropdowns
  for (const sf of selectFieldsMeta) {
    if (sf.skip) continue;
    const res = resolvedMap[`select:${sf.idx}`];
    if (res?.answer) {
      const lower = res.answer.toLowerCase();
      const match = sf.options.find(
        (o) =>
          o.value.toLowerCase() === lower ||
          o.text.toLowerCase() === lower ||
          (o.text.length > 0 && o.text.toLowerCase().includes(lower)) ||
          (o.text.length > 0 && lower.includes(o.text.toLowerCase())),
      );
      if (match && match.value) {
        const picked = await selects
          .nth(sf.idx)
          .selectOption(match.value)
          .then(() => true)
          .catch(() => false);
        if (picked) filledCount += 1;
      }
    }
  }

  // Apply resolved values to radio button groups
  for (const rg of radioGroupsMeta) {
    if (rg.skip) continue;
    const res = resolvedMap[`radio:${rg.idx}`];
    if (res?.answer) {
      const lower = res.answer.toLowerCase().trim();
      const match = rg.options.find(
        (o) =>
          o.text.toLowerCase() === lower ||
          o.value.toLowerCase() === lower ||
          (o.text.length > 0 && o.text.toLowerCase().includes(lower)) ||
          (o.text.length > 0 && lower.includes(o.text.toLowerCase())),
      );
      if (match) {
        const radioLoc = radioGroups.nth(rg.idx).locator('input[type="radio"]').nth(match.radioIdx);
        const clicked = await radioLoc
          .check({ force: true })
          .then(() => true)
          .catch(async () => {
            await radioLoc.click({ force: true }).catch(() => undefined);
            return true;
          });
        if (clicked) filledCount += 1;
        continue;
      }
    }
    if (rg.required && !missingQuestions.includes(rg.question)) {
      missingQuestions.push(rg.question);
    }
  }

  // Auto-check required terms/consent checkboxes when label clearly refers to consent/privacy/terms
  const checkboxes = surface.locator('input[type="checkbox"]');
  const cbCount = await checkboxes.count().catch(() => 0);
  for (let i = 0; i < Math.min(cbCount, 8); i++) {
    const cb = checkboxes.nth(i);
    if (!(await cb.isVisible().catch(() => false))) continue;
    if (await cb.isChecked().catch(() => true)) continue;
    const lbl = await cb
      .evaluate((node) => {
        const wrap = node.closest('label');
        return wrap?.textContent || node.getAttribute('aria-label') || '';
      })
      .catch(() => '');
    if (/\b(agree|consent|privacy|terms|confirm|acknowledge)\b/i.test(lbl)) {
      await cb.check({ force: true }).catch(() => undefined);
      filledCount += 1;
    }
  }

  // Upload tailored resume PDF or uploaded Dashboard primary resume to file inputs
  const resumePath = pickResumePathForUpload(input);
  const coverLetterPath =
    tailoredDocument?.coverLetterPdfPath && fs.existsSync(tailoredDocument.coverLetterPdfPath)
      ? tailoredDocument.coverLetterPdfPath
      : null;

  const fileInputs = surface.locator('input[type="file"]');
  const fileCount = await fileInputs.count().catch(() => 0);
  for (let i = 0; i < fileCount; i++) {
    const fi = fileInputs.nth(i);
    const meta = await fi
      .evaluate((rawEl) => {
        const el = rawEl as unknown as {
          getAttribute(k: string): string | null;
          files?: ArrayLike<unknown>;
          ownerDocument: { querySelector(s: string): { textContent?: string | null } | null };
        };
        const accept = (el.getAttribute('accept') || '').toLowerCase();
        const idAttr = el.getAttribute('id') || '';
        const nameAttr = el.getAttribute('name') || '';
        const ariaAttr = el.getAttribute('aria-label') || '';
        let labelText = '';
        if (idAttr && el.ownerDocument) {
          const esc = idAttr.replace(/"/g, '\\"');
          labelText = el.ownerDocument.querySelector(`label[for="${esc}"]`)?.textContent || '';
        }
        return {
          accept,
          label: [labelText, ariaAttr, nameAttr].join(' ').toLowerCase(),
          hasFiles: (el.files?.length ?? 0) > 0,
        };
      })
      .catch(() => ({ accept: '', label: '', hasFiles: false }));

    const isPhotoOnly =
      (/image\//i.test(meta.accept) && !/pdf|doc/i.test(meta.accept)) ||
      (/\b(photo|avatar|headshot|picture|profile\s*image|logo)\b/i.test(meta.label) &&
        !/resume|cv|cover/i.test(meta.label));
    if (isPhotoOnly || meta.hasFiles) continue;

    if (/\bcover\b/i.test(meta.label)) {
      if (coverLetterPath) {
        await fi.setInputFiles(coverLetterPath).catch(() => undefined);
        filledCount += 1;
      }
      continue;
    }

    if (resumePath && !resumeUploaded) {
      await fi.setInputFiles(resumePath).catch(() => undefined);
      resumeUploaded = true;
      filledCount += 1;
    }
  }

  return { filledCount, missingQuestions, resumeUploaded };
}

export async function fillStandardFormFields(input: ApplierRunInput): Promise<number> {
  const details = await fillFormFieldsDetailed(input);
  return details.filledCount;
}

async function pickActiveFormSurface(page: Page): Promise<Page | Frame> {
  const mainInputs = await page
    .locator(
      'form input:not([type="hidden"]), form textarea, input[type="file"], input[name*="email" i], input[name*="name" i]',
    )
    .count()
    .catch(() => 0);
  if (mainInputs > 0) return page;

  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const fInputs = await frame
      .locator('form input:not([type="hidden"]), input[type="file"], textarea')
      .count()
      .catch(() => 0);
    if (fInputs > 0) return frame;
  }
  return page;
}

async function tryOpenApplyFormOnPage(page: Page): Promise<Page> {
  const surface = await pickActiveFormSurface(page);
  const existingControls = await surface
    .locator(
      'input[type="file"], form input[type="email"], form input[name*="name" i], form textarea',
    )
    .count()
    .catch(() => 0);
  if (existingControls > 0) return page;

  const applyTriggers = [
    page.locator('button:has-text("Apply Now")'),
    page.locator('a:has-text("Apply Now")'),
    page.locator('button:has-text("Apply for this job")'),
    page.locator('a:has-text("Apply for this job")'),
    page.locator('button:has-text("Apply with Resume")'),
    page.locator('button:has-text("Start Application")'),
    page.locator('button:has-text("Apply")'),
    page.locator('a[href*="apply" i]'),
  ];

  for (const loc of applyTriggers) {
    const count = await loc.count().catch(() => 0);
    if (count === 0) continue;
    const first = loc.first();
    if (!(await first.isVisible().catch(() => false))) continue;

    const popupPromise = page
      .context()
      .waitForEvent('page', { timeout: 3_000 })
      .catch(() => null);
    await first.click().catch(() => undefined);
    const popup = await popupPromise;
    const activePage = popup ?? page;
    await activePage.waitForLoadState('domcontentloaded').catch(() => undefined);
    await activePage.waitForTimeout(350);
    return activePage;
  }
  return page;
}

export async function runCommonAtsFlow(
  input: ApplierRunInput,
  submitSelectors: readonly string[],
): Promise<ApplierRunResult> {
  const { page, job, mode, screenshotPath, approvalManager } = input;
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });

  await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  await page.waitForTimeout(300);

  let activePage = page;
  let initialWall = await detectSecurityWall(activePage);
  let { wall, overrideError } = await resolveLoginWallIfPossible(input, initialWall);

  if (wall.kind === 'none') {
    const nextPage = await tryOpenApplyFormOnPage(activePage);
    if (nextPage !== activePage) {
      activePage = nextPage;
      initialWall = await detectSecurityWall(activePage);
      ({ wall, overrideError } = await resolveLoginWallIfPossible(
        { ...input, page: activePage },
        initialWall,
      ));
    }
  }

  if (
    wall.kind === 'captcha' ||
    wall.kind === 'login' ||
    wall.kind === 'mfa' ||
    wall.kind === 'passkey' ||
    wall.kind === 'google_approval'
  ) {
    await activePage.screenshot({ path: screenshotPath, fullPage: true });
    const msg = overrideError || wall.detail;
    await approvalManager
      ?.notify(`Application paused for ${job.title} at ${job.company}: ${msg}`)
      .catch(() => undefined);
    return {
      status: 'blocked',
      fieldsFilled: 0,
      screenshotPath,
      error: msg,
    };
  }

  if (wall.kind === 'otp') {
    if (
      !approvalManager ||
      (typeof approvalManager.canAskInteractive === 'function' &&
        !approvalManager.canAskInteractive())
    ) {
      await activePage.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'blocked',
        fieldsFilled: 0,
        screenshotPath,
        error: wall.detail || 'OTP verification required on portal.',
      };
    }
    const otp = await approvalManager
      .askOtp(job, new URL(activePage.url() || job.url).hostname)
      .catch(() => '');
    if (!otp) {
      await activePage.screenshot({ path: screenshotPath, fullPage: true });
      return {
        status: 'blocked',
        fieldsFilled: 0,
        screenshotPath,
        error: 'Timed out or channel unavailable waiting for OTP.',
      };
    }
    const otpInput = activePage
      .locator('input[name*="otp" i], input[name*="code" i], input[autocomplete="one-time-code"]')
      .first();
    await otpInput.fill(otp);
    // Discard otp reference by not storing or logging it
  }

  const formSurface = await pickActiveFormSurface(activePage);
  const { filledCount: fieldsFilled, missingQuestions } = await fillFormFieldsDetailed(
    { ...input, page: activePage },
    formSurface,
  );
  await activePage.screenshot({ path: screenshotPath, fullPage: true });

  if (mode === 'dry_run') {
    return {
      status: 'filled',
      fieldsFilled,
      screenshotPath,
      ...(missingQuestions.length > 0 ? { missingQuestions } : {}),
    };
  }

  const fallbackSubmitSelectors = [
    ...submitSelectors,
    'button:has-text("Submit Application")',
    'button:has-text("Submit application")',
    'button:has-text("Submit")',
    'button:has-text("Send Application")',
  ];

  const targetsToTry: Array<Page | Frame> =
    formSurface === activePage ? [activePage] : [formSurface, activePage];

  for (const target of targetsToTry) {
    for (const sel of fallbackSubmitSelectors) {
      const btn = target.locator(sel).first();
      if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click().catch(() => undefined);
        await activePage.waitForTimeout(600);
        await activePage.screenshot({ path: screenshotPath, fullPage: true });

        if (missingQuestions.length > 0) {
          const invalidCount = await target
            .locator(':invalid')
            .count()
            .catch(() => 0);
          if (invalidCount > 0) {
            const qList = missingQuestions.slice(0, 3).join('; ');
            return {
              status: 'blocked',
              fieldsFilled,
              screenshotPath,
              missingQuestions,
              error: `Portal asked for required answers (${qList}). Add them in Dashboard -> Answer Bank and click Retry.`,
            };
          }
        }

        return {
          status: 'submitted',
          fieldsFilled,
          screenshotPath,
          ...(missingQuestions.length > 0 ? { missingQuestions } : {}),
        };
      }
    }
  }

  if (missingQuestions.length > 0) {
    const qList = missingQuestions.slice(0, 3).join('; ');
    return {
      status: 'blocked',
      fieldsFilled,
      screenshotPath,
      missingQuestions,
      error: `Missing answers for: ${qList}. Save them in Dashboard -> Answer Bank and retry.`,
    };
  }

  return {
    status: 'failed',
    fieldsFilled,
    screenshotPath,
    error:
      'Submit button not found on portal page (check screenshot in Dashboard -> Applications).',
  };
}
