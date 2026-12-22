import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';

export class BrowserProfileIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserProfileIsolationError';
  }
}

export interface BrowserLockStatus {
  locked: boolean;
  reason?: string;
}

export interface DedicatedBrowserInspection {
  profileDir: string;
  guardOk: boolean;
  guardError?: string;
  chromeFound: boolean;
  chromeChannel?: 'chrome' | 'msedge';
  chromeExecutable?: string;
  chromeVersion?: string;
  locked: boolean;
  lockReason?: string;
}

const FORBIDDEN_DEFAULT_DIR_PATTERNS: RegExp[] = [
  /\/appdata\/local\/google\/chrome(?:\s+beta|\s+sxs)?\/user data(?:\/|$)/i,
  /\/appdata\/local\/microsoft\/edge\/user data(?:\/|$)/i,
  /\/appdata\/local\/chromium\/user data(?:\/|$)/i,
  /\/library\/application support\/google\/chrome(?:\s+beta)?(?:\/|$)/i,
  /\/library\/application support\/microsoft edge(?:\/|$)/i,
  /\/library\/application support\/chromium(?:\/|$)/i,
  /\/\.config\/google-chrome(?:\/|$)/i,
  /\/\.config\/chromium(?:\/|$)/i,
  /\/\.config\/microsoft-edge(?:\/|$)/i,
];

function toComparablePath(p: string): string {
  const unified = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'linux' ? unified : unified.toLowerCase();
}

export function getForbiddenBrowserUserDataDirs(
  env: NodeJS.ProcessEnv = process.env,
  homedir: string = os.homedir(),
): string[] {
  const localAppData = env.LOCALAPPDATA || path.join(homedir, 'AppData', 'Local');
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homedir, '.config');
  return [
    // Windows default Chrome / Edge / Chromium
    path.join(localAppData, 'Google', 'Chrome', 'User Data'),
    path.join(localAppData, 'Google', 'Chrome Beta', 'User Data'),
    path.join(localAppData, 'Google', 'Chrome SxS', 'User Data'),
    path.join(localAppData, 'Microsoft', 'Edge', 'User Data'),
    path.join(localAppData, 'Chromium', 'User Data'),
    // macOS default Chrome / Edge / Chromium
    path.join(homedir, 'Library', 'Application Support', 'Google', 'Chrome'),
    path.join(homedir, 'Library', 'Application Support', 'Google', 'Chrome Beta'),
    path.join(homedir, 'Library', 'Application Support', 'Microsoft Edge'),
    path.join(homedir, 'Library', 'Application Support', 'Chromium'),
    // Linux default Chrome / Edge / Chromium
    path.join(xdgConfig, 'google-chrome'),
    path.join(xdgConfig, 'chromium'),
    path.join(xdgConfig, 'microsoft-edge'),
  ];
}

function assertNoChromeSyncProfile(resolvedDir: string): void {
  if (!fs.existsSync(resolvedDir)) return;

  const localStatePath = path.join(resolvedDir, 'Local State');
  if (fs.existsSync(localStatePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(localStatePath, 'utf8')) as {
        profile?: {
          info_cache?: Record<
            string,
            { user_name?: string; gaia_id?: string; is_consented_primary_account?: boolean }
          >;
        };
      };
      const cache = parsed.profile?.info_cache ?? {};
      for (const [profileName, info] of Object.entries(cache)) {
        // NOTE: Web sign-in to Google (Sign in with Google / keep_session) populates gaia_id &
        // user_name in Local State even with --disable-sync; only block actual Chrome Sync consent.
        if (info?.is_consented_primary_account === true) {
          throw new BrowserProfileIsolationError(
            `Dedicated browser profile "${resolvedDir}" contains Chrome-Sync signed-in profile "${profileName}". Refusing to run on a synced Chrome profile.`,
          );
        }
      }
    } catch (err) {
      if (err instanceof BrowserProfileIsolationError) throw err;
    }
  }

  let subdirs: string[] = [];
  try {
    subdirs = fs
      .readdirSync(resolvedDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (d.name === 'Default' || /^Profile \d+$/i.test(d.name)))
      .map((d) => path.join(resolvedDir, d.name));
  } catch {
    subdirs = [];
  }

  for (const sub of subdirs) {
    const prefsPath = path.join(sub, 'Preferences');
    if (!fs.existsSync(prefsPath)) continue;
    try {
      const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as {
        google?: { services?: { consented_to_sync?: boolean } };
        sync?: {
          requested?: boolean;
          keep_everything_synced?: boolean;
          has_setup_completed?: boolean;
        };
      };
      if (
        prefs.sync?.requested === true ||
        prefs.sync?.keep_everything_synced === true ||
        prefs.sync?.has_setup_completed === true ||
        prefs.google?.services?.consented_to_sync === true
      ) {
        throw new BrowserProfileIsolationError(
          `Dedicated browser profile "${resolvedDir}" has Chrome Sync enabled in "${path.basename(sub)}". Use an unsynced automation directory.`,
        );
      }
    } catch (err) {
      if (err instanceof BrowserProfileIsolationError) throw err;
    }
  }
}

/**
 * Enforces THE ONE BROWSER RULE: JobPilot refuses to start if `userDataDir` points to
 * or inside any OS default Chrome/Edge/Chromium directory, or contains a Chrome-Sync
 * signed-in profile.
 */
export function assertDedicatedBrowserProfileDir(userDataDir: string): string {
  const trimmed = userDataDir.trim();
  if (!trimmed) {
    throw new BrowserProfileIsolationError('Dedicated browser profile directory cannot be empty.');
  }

  const slashNorm = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  for (const pattern of FORBIDDEN_DEFAULT_DIR_PATTERNS) {
    if (pattern.test(slashNorm)) {
      throw new BrowserProfileIsolationError(
        `Refusing default browser user data directory "${trimmed}". JobPilot must use its own isolated profile directory (e.g. ~/.jobpilot/browser-profile).`,
      );
    }
  }

  const resolved = path.resolve(trimmed);
  let realOrResolved = resolved;
  if (fs.existsSync(resolved)) {
    try {
      realOrResolved = fs.realpathSync(resolved);
    } catch {
      realOrResolved = resolved;
    }
  }
  const compTarget = toComparablePath(realOrResolved);

  for (const forbidden of getForbiddenBrowserUserDataDirs()) {
    const compForbidden = toComparablePath(path.resolve(forbidden));
    if (compTarget === compForbidden || compTarget.startsWith(`${compForbidden}/`)) {
      throw new BrowserProfileIsolationError(
        `Refusing default browser directory "${trimmed}" (conflicts with "${forbidden}").`,
      );
    }
  }

  assertNoChromeSyncProfile(resolved);
  return resolved;
}

export function isBrowserProfileLocked(userDataDir: string): BrowserLockStatus {
  const resolved = path.resolve(userDataDir);
  if (!fs.existsSync(resolved)) return { locked: false };

  for (const marker of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    const p = path.join(resolved, marker);
    if (fs.existsSync(p)) {
      return {
        locked: true,
        reason: `Browser profile lock present (${marker}) in "${resolved}". Close any open JobPilot browser window and try again.`,
      };
    }
  }

  const winLock = path.join(resolved, 'lockfile');
  if (fs.existsSync(winLock)) {
    try {
      const fd = fs.openSync(winLock, 'r+');
      fs.closeSync(fd);
    } catch {
      return {
        locked: true,
        reason: `Chrome lockfile in "${resolved}" is currently held by a running browser process. Close the JobPilot Chrome window and try again.`,
      };
    }
  }

  return { locked: false };
}

function readChromeVersion(executablePath: string): string | undefined {
  try {
    const dir = path.dirname(executablePath);
    const entries = fs.readdirSync(dir);
    const versionDir = entries.find((e) => /^\d+\.\d+\.\d+\.\d+$/.test(e));
    if (versionDir) return versionDir;
  } catch {
    // ignore
  }
  if (process.platform !== 'win32') {
    try {
      const out = execFileSync(executablePath, ['--version'], {
        timeout: 2000,
        encoding: 'utf8',
      });
      return out.trim() || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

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

export function inspectDedicatedBrowserProfile(userDataDir: string): DedicatedBrowserInspection {
  let guardOk = true;
  let guardError: string | undefined;
  let profileDir = userDataDir;
  try {
    profileDir = assertDedicatedBrowserProfileDir(userDataDir);
  } catch (err) {
    guardOk = false;
    guardError = err instanceof Error ? err.message : String(err);
  }

  const installed = findInstalledBrowser();
  const lockStatus = guardOk ? isBrowserProfileLocked(profileDir) : { locked: false };

  return {
    profileDir,
    guardOk,
    guardError,
    chromeFound: Boolean(installed),
    chromeChannel: installed?.channel,
    chromeExecutable: installed?.executablePath,
    chromeVersion: installed ? readChromeVersion(installed.executablePath) : undefined,
    locked: lockStatus.locked,
    lockReason: lockStatus.reason,
  };
}

export class BrowserManager {
  private lockQueue: Promise<void> = Promise.resolve();
  private portalCookieCache: {
    at: number;
    results: Record<string, { hasAuthCookie: boolean; cookieNames: string[] }>;
  } | null = null;

  constructor(private readonly userDataDir: string) {
    assertDedicatedBrowserProfileDir(this.userDataDir);
  }

  getProfileDir(): string {
    return this.userDataDir;
  }

  hasPersistedProfileData(): boolean {
    return (
      fs.existsSync(path.join(this.userDataDir, 'Default')) ||
      fs.existsSync(path.join(this.userDataDir, 'Local State'))
    );
  }

  async hasPortalSessionCookies(provider: string): Promise<{
    hasAuthCookie: boolean;
    cookieNames: string[];
    locked?: boolean;
  }> {
    if (!this.hasPersistedProfileData()) {
      return { hasAuthCookie: false, cookieNames: [] };
    }
    if (isBrowserProfileLocked(this.userDataDir).locked) {
      return { hasAuthCookie: false, cookieNames: [], locked: true };
    }

    const specs: Record<string, { urls: string[]; pattern: RegExp }> = {
      linkedin: {
        urls: ['https://www.linkedin.com'],
        pattern: /^li_at$/i,
      },
      naukri: {
        urls: ['https://www.naukri.com'],
        pattern: /^(?:nauk_at|mynaukri|_t)$/i,
      },
      cuttshort: {
        urls: ['https://cutshort.io'],
        pattern: /^(?:connect\.sid|sessionid|token|cs_session)$/i,
      },
      cutshort: {
        urls: ['https://cutshort.io'],
        pattern: /^(?:connect\.sid|sessionid|token|cs_session)$/i,
      },
      instahyre: {
        urls: ['https://www.instahyre.com'],
        pattern: /^(?:sessionid|auth_token|token)$/i,
      },
      wellfound: {
        urls: ['https://wellfound.com'],
        pattern: /^(?:_wellfound_session|remember_user_token)$/i,
      },
    };
    const spec = specs[provider.toLowerCase()];
    if (!spec) {
      return { hasAuthCookie: false, cookieNames: [] };
    }

    const cacheKey = provider.toLowerCase();
    if (this.portalCookieCache && Date.now() - this.portalCookieCache.at < 30_000) {
      const hit = this.portalCookieCache.results[cacheKey];
      if (hit) return hit;
    }

    return this.runSerialized(async () => {
      if (this.portalCookieCache && Date.now() - this.portalCookieCache.at < 30_000) {
        const hit = this.portalCookieCache.results[cacheKey];
        if (hit) return hit;
      }
      let context: BrowserContext | null = null;
      try {
        context = await this.launchContext(true);
        const allUrls = Array.from(new Set(Object.values(specs).flatMap((s) => s.urls)));
        const cookies = await context.cookies(allUrls).catch(() => []);
        const nowMs = Date.now();
        const nextResults: Record<string, { hasAuthCookie: boolean; cookieNames: string[] }> = {};
        for (const [k, s] of Object.entries(specs)) {
          const hosts = s.urls.map((u) => new URL(u).hostname.replace(/^www\./, ''));
          const active = cookies.filter((c) => {
            const cDom = c.domain.toLowerCase().replace(/^\./, '');
            const hostMatch = hosts.some((h) => cDom === h || cDom.endsWith(`.${h}`));
            return (
              hostMatch &&
              s.pattern.test(c.name) &&
              c.value.trim().length > 4 &&
              (c.expires === -1 || c.expires * 1000 > nowMs)
            );
          });
          nextResults[k] = {
            hasAuthCookie: active.length > 0,
            cookieNames: active.map((c) => c.name),
          };
        }
        this.portalCookieCache = { at: Date.now(), results: nextResults };
        return nextResults[cacheKey] ?? { hasAuthCookie: false, cookieNames: [] };
      } catch {
        return { hasAuthCookie: false, cookieNames: [] };
      } finally {
        if (context) {
          await context.close().catch(() => {});
        }
      }
    });
  }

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
    assertDedicatedBrowserProfileDir(this.userDataDir);
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const installed = findInstalledBrowser();
    const launchArgs = [
      '--disable-sync',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-crash-restore-bubble',
      '--disable-session-crashed-bubble',
      ...(headless ? [] : ['--new-window', '--start-maximized']),
    ];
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
      const headless =
        options.headless ?? (process.env.JOBPILOT_VISIBLE_BROWSER === '1' ? false : true);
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

  /**
   * Launches an isolated ephemeral BrowserContext (optionally hydrated from an encrypted
   * Playwright storageState JSON string) with zero shared userDataDir state. Safe for
   * concurrent multi-user sessions and strictly cleans up browser state on completion.
   */
  async withIsolatedSessionPage<T>(
    options: {
      headless?: boolean;
      storageStateJson?: string | null;
      onSaveStorageState?: (stateJson: string) => void | Promise<void>;
      onLog?: (msg: string) => void;
    },
    fn: (page: Page, context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    const headless = options.headless ?? true;
    const installed = findInstalledBrowser();
    let browser;
    if (installed) {
      try {
        browser = await chromium.launch({
          headless,
          channel: installed.channel,
          timeout: 20_000,
        });
      } catch {
        browser = await chromium.launch({ headless, timeout: 20_000 });
      }
    } else {
      browser = await chromium.launch({ headless, timeout: 20_000 });
    }
    options.onLog?.(
      `Launched isolated ${headless ? 'headless' : 'visible'} browser context (no shared profile)`,
    );

    let parsedState: Parameters<typeof browser.newContext>[0] extends infer C
      ? C extends { storageState?: infer S }
        ? S
        : undefined
      : undefined;
    if (options.storageStateJson) {
      try {
        parsedState = JSON.parse(options.storageStateJson) as typeof parsedState;
      } catch {
        parsedState = undefined;
      }
    }

    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      ...(parsedState ? { storageState: parsedState } : {}),
    });
    try {
      const page = await context.newPage();
      if (!headless) {
        await page.bringToFront().catch(() => {});
      }
      const result = await fn(page, context);
      if (options.onSaveStorageState) {
        const state = await context.storageState();
        await options.onSaveStorageState(JSON.stringify(state));
      }
      return result;
    } finally {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }

  async openInteractiveLogin(url: string, durationMs = 300_000): Promise<void> {
    return this.runSerialized(async () => {
      assertDedicatedBrowserProfileDir(this.userDataDir);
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
              '--disable-sync',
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
