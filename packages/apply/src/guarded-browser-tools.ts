import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { type PacingLimits, type PolicyGuard, wrapUntrustedData } from '@jobpilot/core';
import { PolicyViolationError } from '@jobpilot/shared';
import type { BrowserManager } from './browser-manager.js';
import { detectSecurityWall, type SecurityWallCheck } from './captcha-detector.js';

export interface InteractiveElementRef {
  ref: string;
  role: string;
  name: string;
  tag: string;
  type?: string;
  selector: string;
  href?: string;
  disabled?: boolean;
}

export interface BrowserSnapshotResult {
  url: string;
  title: string;
  securityWall: SecurityWallCheck;
  elements: InteractiveElementRef[];
  textPreviewWrapped: string;
}

export interface GuardedBrowserToolboxOptions {
  browserManager: BrowserManager;
  policyGuard: PolicyGuard;
  siteId?: string;
  allowedHosts?: readonly string[];
  pacingOverrides?: Partial<PacingLimits>;
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class GuardedBrowserToolbox {
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly pacing: PacingLimits;

  constructor(private readonly opts: GuardedBrowserToolboxOptions) {
    this.sleepFn = opts.sleepFn ?? defaultSleep;
    this.pacing = opts.policyGuard.enforcePacingLimits(
      opts.siteId ?? 'generic',
      opts.pacingOverrides ?? {},
    );
  }

  private assertUrlAllowed(url: string): URL {
    const parsed = this.opts.siteId
      ? this.opts.policyGuard.assertAllowedJobUrl(url, this.opts.siteId, this.opts.allowedHosts)
      : this.opts.policyGuard.assertAllowedUrl(url, this.opts.allowedHosts);
    const host = parsed.hostname.toLowerCase();
    if (host === 'accounts.google.com' || host.endsWith('.accounts.google.com')) {
      throw new PolicyViolationError(
        'Agent browser reading/clicking tools are disabled on accounts.google.com for security.',
        { hostname: host },
      );
    }
    return parsed;
  }

  async inspectPage(
    url: string,
    options?: {
      headless?: boolean;
      maxElements?: number;
      maxTextChars?: number;
      screenshotPath?: string;
    },
  ): Promise<BrowserSnapshotResult & { screenshotPath?: string }> {
    this.assertUrlAllowed(url);
    return this.opts.browserManager.withPersistentPage(
      { headless: options?.headless ?? true },
      async (page) => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        await this.sleepFn(this.pacing.minThinkTimeMs);
        this.assertUrlAllowed(page.url());
        const snapshot = await this.collectSnapshotFromPage(page, options);
        let savedShot: string | undefined;
        if (options?.screenshotPath) {
          fs.mkdirSync(path.dirname(options.screenshotPath), { recursive: true });
          await page.screenshot({ path: options.screenshotPath, fullPage: false });
          savedShot = options.screenshotPath;
        }
        return { ...snapshot, ...(savedShot ? { screenshotPath: savedShot } : {}) };
      },
    );
  }

  async collectSnapshotFromPage(
    page: Page,
    options?: { maxElements?: number; maxTextChars?: number },
  ): Promise<BrowserSnapshotResult> {
    const currentUrl = page.url();
    if (currentUrl && currentUrl !== 'about:blank') {
      this.assertUrlAllowed(currentUrl);
    }

    const title = await page.title().catch(() => '');
    const securityWall = await detectSecurityWall(page);
    const maxElements = Math.max(5, Math.min(80, options?.maxElements ?? 40));
    const maxTextChars = Math.max(200, Math.min(12_000, options?.maxTextChars ?? 4_000));

    const rawElements = await page
      .evaluate((limit: number) => {
        interface BrowserEl {
          tagName: string;
          id: string;
          innerText?: string;
          value?: string;
          href?: string;
          disabled?: boolean;
          getAttribute(name: string): string | null;
          setAttribute(name: string, value: string): void;
          getBoundingClientRect(): { width: number; height: number };
        }
        const doc = (globalThis as unknown as {
          document: { querySelectorAll(s: string): ArrayLike<BrowserEl> };
        }).document;
        const win = globalThis as unknown as {
          getComputedStyle(el: BrowserEl): { display: string; visibility: string };
          CSS?: { escape(v: string): string };
        };
        const esc = (v: string) =>
          win.CSS?.escape ? win.CSS.escape(v) : v.replace(/([^\w-])/g, '\\$1');

        const out: Array<{
          role: string;
          name: string;
          tag: string;
          type?: string;
          selector: string;
          href?: string;
          disabled?: boolean;
        }> = [];
        const nodes = doc.querySelectorAll(
          'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"]',
        );
        for (let i = 0; i < nodes.length && out.length < limit; i += 1) {
          const el = nodes[i]!;
          const style = win.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;

          const tag = el.tagName.toLowerCase();
          const inputType = el.getAttribute('type') ?? undefined;
          const isSecretInput = inputType?.toLowerCase() === 'password';
          const role =
            el.getAttribute('role') ||
            (tag === 'a'
              ? 'link'
              : tag === 'button'
                ? 'button'
                : tag === 'select'
                  ? 'combobox'
                  : tag === 'textarea' || (tag === 'input' && inputType !== 'submit')
                    ? 'textbox'
                    : tag);
          const id = el.id?.trim();
          const nameAttr = el.getAttribute('name')?.trim();
          const ariaLabel = el.getAttribute('aria-label')?.trim();
          const placeholder = el.getAttribute('placeholder')?.trim();
          const text = isSecretInput
            ? ''
            : (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80);

          let selector = '';
          if (id) selector = `#${esc(id)}`;
          else if (nameAttr) selector = `${tag}[name="${esc(nameAttr)}"]`;
          else if (ariaLabel) selector = `${tag}[aria-label="${esc(ariaLabel)}"]`;
          else {
            selector = `[data-jp-ref="e${out.length + 1}"]`;
            el.setAttribute('data-jp-ref', `e${out.length + 1}`);
          }

          out.push({
            role,
            name: (ariaLabel || text || placeholder || nameAttr || tag).slice(0, 80),
            tag,
            ...(inputType ? { type: inputType } : {}),
            selector,
            ...(tag === 'a' && el.href ? { href: el.href } : {}),
            ...(el.disabled ? { disabled: true } : {}),
          });
        }
        return out;
      }, maxElements)
      .catch(() => []);

    const elements: InteractiveElementRef[] = rawElements.map((item, idx) => ({
      ref: `e${idx + 1}`,
      ...item,
    }));

    const bodyText = await page
      .locator('body')
      .innerText()
      .catch(() => '');
    const compactBody = bodyText.replace(/\s+/g, ' ').trim().slice(0, maxTextChars);

    return {
      url: currentUrl,
      title: title.trim(),
      securityWall,
      elements,
      textPreviewWrapped: wrapUntrustedData(
        `browser_page:${currentUrl || 'unknown'}`,
        compactBody || '(empty page)',
      ),
    };
  }

  async clickElement(page: Page, selectorOrRef: string, elements?: InteractiveElementRef[]): Promise<BrowserSnapshotResult> {
    const resolvedSelector = resolveSelector(selectorOrRef, elements);
    await this.sleepFn(this.pacing.minClickThinkMs);
    const wallBefore = await detectSecurityWall(page);
    if (wallBefore.kind !== 'none') {
      throw new PolicyViolationError(
        `Security wall (${wallBefore.kind}) encountered before click: ${wallBefore.detail ?? 'manual takeover needed'}`,
        { securityWall: wallBefore },
      );
    }
    const loc = page.locator(resolvedSelector).first();
    await loc.scrollIntoViewIfNeeded().catch(() => undefined);
    await loc.click({ timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded').catch(() => undefined);
    if (page.url() && page.url() !== 'about:blank') {
      this.assertUrlAllowed(page.url());
    }
    return this.collectSnapshotFromPage(page);
  }

  async typeIntoElement(
    page: Page,
    selectorOrRef: string,
    text: string,
    elements?: InteractiveElementRef[],
  ): Promise<BrowserSnapshotResult> {
    const resolvedSelector = resolveSelector(selectorOrRef, elements);
    const loc = page.locator(resolvedSelector).first();
    const inputType = ((await loc.getAttribute('type').catch(() => '')) ?? '').toLowerCase();
    const nameAttr = ((await loc.getAttribute('name').catch(() => '')) ?? '').toLowerCase();
    const autocomplete = ((await loc.getAttribute('autocomplete').catch(() => '')) ?? '').toLowerCase();
    if (
      inputType === 'password' ||
      nameAttr.includes('password') ||
      autocomplete.includes('current-password') ||
      autocomplete.includes('new-password') ||
      autocomplete === 'one-time-code'
    ) {
      throw new PolicyViolationError(
        'Agent is forbidden from typing passwords or OTP codes; initiate human takeover instead.',
        { selector: resolvedSelector },
      );
    }

    await this.sleepFn(this.pacing.minClickThinkMs);
    await loc.scrollIntoViewIfNeeded().catch(() => undefined);
    await loc.fill(text, { timeout: 10_000 });
    return this.collectSnapshotFromPage(page);
  }
}

function resolveSelector(selectorOrRef: string, elements?: InteractiveElementRef[]): string {
  const trimmed = selectorOrRef.trim();
  if (/^e\d+$/i.test(trimmed) && elements) {
    const found = elements.find((e) => e.ref.toLowerCase() === trimmed.toLowerCase());
    if (found) return found.selector;
  }
  return trimmed;
}
