import fs from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright';

export class BrowserManager {
  constructor(private readonly userDataDir: string) {}

  async withPersistentPage<T>(
    options: { headless?: boolean },
    fn: (page: Page, context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const context = await chromium.launchPersistentContext(this.userDataDir, {
      headless: options.headless ?? true,
      viewport: { width: 1280, height: 860 },
    });
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      return await fn(page, context);
    } finally {
      await context.close();
    }
  }

  async openInteractiveLogin(url: string, durationMs = 120_000): Promise<void> {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const context = await chromium.launchPersistentContext(this.userDataDir, {
      headless: false,
      viewport: { width: 1280, height: 860 },
    });
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, durationMs);
        context.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } finally {
      await context.close().catch(() => {});
    }
  }
}
