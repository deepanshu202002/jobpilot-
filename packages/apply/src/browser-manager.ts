import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';

interface InstalledBrowser {
  channel: 'chrome' | 'msedge';
  executablePath: string;
}

function findInstalledBrowser(): InstalledBrowser | null {
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const chromeCandidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean);

  for (const exe of chromeCandidates) {
    if (fs.existsSync(exe)) {
      return { channel: 'chrome', executablePath: exe };
    }
  }

  const edgeCandidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];

  for (const exe of edgeCandidates) {
    if (fs.existsSync(exe)) {
      return { channel: 'msedge', executablePath: exe };
    }
  }

  return null;
}

export class BrowserManager {
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(private readonly userDataDir: string) {}

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockQueue.then(fn, fn);
    this.lockQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async launchContext(
    headless: boolean,
    onLog?: (msg: string) => void,
  ): Promise<BrowserContext> {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const installed = findInstalledBrowser();
    const launchArgs = headless ? undefined : ['--new-window', '--start-maximized'];
    const viewport = headless ? { width: 1280, height: 860 } : null;
    if (installed) {
      onLog?.(
        `Launching ${headless ? 'headless' : 'visible'} ${installed.channel} browser with persistent profile`,
      );
      try {
        return await chromium.launchPersistentContext(this.userDataDir, {
          headless,
          channel: installed.channel,
          viewport,
          args: launchArgs,
          timeout: 20_000,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/singleton|in use|locked|existing browser/i.test(msg)) {
          throw new Error(
            'Browser profile is in use by another Chrome window. Close any open JobPilot Chrome window and try again.',
          );
        }
        onLog?.(
          `System ${installed.channel} launch failed (${msg.slice(0, 120)}); falling back to Playwright Chromium`,
        );
      }
    } else {
      onLog?.(`Launching ${headless ? 'headless' : 'visible'} Playwright Chromium browser`);
    }
    return chromium.launchPersistentContext(this.userDataDir, {
      headless,
      viewport,
      args: launchArgs,
      timeout: 20_000,
    });
  }

  async withPersistentPage<T>(
    options: { headless?: boolean; onLog?: (msg: string) => void },
    fn: (page: Page, context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    return this.runSerialized(async () => {
      const headless = options.headless ?? true;
      const context = await this.launchContext(headless, options.onLog);
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        if (!headless) {
          await page.bringToFront().catch(() => {});
        }
        return await fn(page, context);
      } finally {
        await context.close();
      }
    });
  }

  async openInteractiveLogin(url: string, durationMs = 300_000): Promise<void> {
    return this.runSerialized(async () => {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      const installed = findInstalledBrowser();

      // Launch standard installed Chrome/Edge directly (no Playwright automation harness)
      // so Google OAuth & site logins treat it as a normal desktop browser while sharing userDataDir.
      if (installed) {
        await new Promise<void>((resolve) => {
          const child = spawn(
            installed.executablePath,
            [
              `--user-data-dir=${this.userDataDir}`,
              '--no-first-run',
              '--no-default-browser-check',
              '--new-window',
              url,
            ],
            { stdio: 'ignore' },
          );
          const timer = setTimeout(resolve, durationMs);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          child.once('error', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        return;
      }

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
    });
  }
}
