import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BrowserManager,
  BrowserProfileIsolationError,
  assertDedicatedBrowserProfileDir,
  inspectDedicatedBrowserProfile,
  isBrowserProfileLocked,
} from './browser-manager.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('F1: THE ONE BROWSER RULE — Dedicated Browser Profile Isolation Guard', () => {
  it('refuses OS default Chrome, Chromium, and Edge user data directories across Windows, macOS, and Linux', () => {
    const forbiddenDirs = [
      'C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data',
      'C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default',
      'C:\\Users\\alice\\AppData\\Local\\Microsoft\\Edge\\User Data',
      'C:\\Users\\alice\\AppData\\Local\\Chromium\\User Data',
      '/Users/alice/Library/Application Support/Google/Chrome',
      '/Users/alice/Library/Application Support/Google/Chrome/Profile 1',
      '/Users/alice/Library/Application Support/Microsoft Edge',
      '/Users/alice/Library/Application Support/Chromium',
      '/home/alice/.config/google-chrome',
      '/home/alice/.config/chromium',
      '/home/alice/.config/microsoft-edge',
    ];

    for (const dir of forbiddenDirs) {
      expect(() => assertDedicatedBrowserProfileDir(dir)).toThrow(BrowserProfileIsolationError);
    }
    expect(() => new BrowserManager('C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data')).toThrow(
      BrowserProfileIsolationError,
    );
  });

  it('refuses a profile directory signed in to Chrome Sync while allowing web-only Google sessions inside dedicated dir', () => {
    const syncLocalStateDir = makeTempDir('jp-sync-ls-');
    fs.writeFileSync(
      path.join(syncLocalStateDir, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            Default: {
              user_name: 'user@gmail.com',
              gaia_id: '1234567890',
              is_consented_primary_account: true,
            },
          },
        },
      }),
    );
    expect(() => assertDedicatedBrowserProfileDir(syncLocalStateDir)).toThrow(
      BrowserProfileIsolationError,
    );

    const syncPrefsDir = makeTempDir('jp-sync-prefs-');
    fs.mkdirSync(path.join(syncPrefsDir, 'Default'), { recursive: true });
    fs.writeFileSync(
      path.join(syncPrefsDir, 'Default', 'Preferences'),
      JSON.stringify({
        account_info: [{ email: 'user@gmail.com', gaia: '99999' }],
        sync: { requested: true },
        google: { services: { consented_to_sync: true } },
      }),
    );
    expect(() => assertDedicatedBrowserProfileDir(syncPrefsDir)).toThrow(
      BrowserProfileIsolationError,
    );

    // Web-only Google SSO inside dedicated automation profile (keep_session, Chrome Sync OFF) is allowed
    const webOnlySsoDir = path.join(makeTempDir('jp-web-sso-'), 'browser-profile');
    fs.mkdirSync(path.join(webOnlySsoDir, 'Default'), { recursive: true });
    fs.writeFileSync(
      path.join(webOnlySsoDir, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            Default: {
              user_name: 'user@gmail.com',
              gaia_id: '1234567890',
              is_consented_primary_account: false,
            },
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(webOnlySsoDir, 'Default', 'Preferences'),
      JSON.stringify({
        account_info: [{ email: 'user@gmail.com', gaia: '99999' }],
        sync: { requested: false },
      }),
    );
    expect(() => assertDedicatedBrowserProfileDir(webOnlySsoDir)).not.toThrow();
  });

  it('allows a clean dedicated <JOBPILOT_HOME>/browser-profile directory and detects lock state', () => {
    const dedicatedDir = path.join(makeTempDir('jp-home-'), 'browser-profile');
    fs.mkdirSync(dedicatedDir, { recursive: true });

    expect(() => assertDedicatedBrowserProfileDir(dedicatedDir)).not.toThrow();
    expect(() => new BrowserManager(dedicatedDir)).not.toThrow();

    expect(isBrowserProfileLocked(dedicatedDir).locked).toBe(false);
    fs.writeFileSync(path.join(dedicatedDir, 'SingletonLock'), '127.0.0.1-99999');
    expect(isBrowserProfileLocked(dedicatedDir).locked).toBe(true);

    const inspection = inspectDedicatedBrowserProfile(dedicatedDir);
    expect(inspection.guardOk).toBe(true);
    expect(inspection.locked).toBe(true);
    expect(inspection.profileDir).toBe(path.resolve(dedicatedDir));
  });

  it('detects non-expired portal auth cookies (e.g. LinkedIn li_at) from the dedicated browser profile', async () => {
    const dedicatedDir = path.join(makeTempDir('jp-cookie-probe-'), 'browser-profile');
    const mgr = new BrowserManager(dedicatedDir);

    expect((await mgr.hasPortalSessionCookies('linkedin')).hasAuthCookie).toBe(false);

    await mgr.withPersistentPage({ headless: true }, async (_page, context) => {
      await context.addCookies([
        {
          name: 'li_at',
          value: 'AQEDATestSessionCookieValue123456',
          domain: '.linkedin.com',
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 3600,
          httpOnly: true,
          secure: true,
        },
      ]);
    });

    const probe = await mgr.hasPortalSessionCookies('linkedin');
    expect(probe.hasAuthCookie).toBe(true);
    expect(probe.cookieNames).toContain('li_at');
  }, 30_000);

  it('runs withPersistentPage headless in the background by default even outside VITEST env unless JOBPILOT_VISIBLE_BROWSER=1', async () => {
    const dedicatedDir = path.join(makeTempDir('jp-bg-default-'), 'browser-profile');
    const mgr = new BrowserManager(dedicatedDir);
    const prevVitest = process.env.VITEST;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVisible = process.env.JOBPILOT_VISIBLE_BROWSER;
    const logs: string[] = [];

    try {
      delete process.env.VITEST;
      process.env.NODE_ENV = 'production';
      delete process.env.JOBPILOT_VISIBLE_BROWSER;

      const userAgent = await mgr.withPersistentPage(
        { onLog: (msg) => logs.push(msg) },
        async (page) => {
          return page.evaluate(() => navigator.userAgent);
        },
      );
      expect(logs.some((m) => /Launching headless/i.test(m))).toBe(true);
      expect(logs.some((m) => /Launching visible/i.test(m))).toBe(false);
      expect(typeof userAgent).toBe('string');
    } finally {
      if (prevVitest !== undefined) process.env.VITEST = prevVitest;
      else delete process.env.VITEST;
      if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv;
      else delete process.env.NODE_ENV;
      if (prevVisible !== undefined) process.env.JOBPILOT_VISIBLE_BROWSER = prevVisible;
      else delete process.env.JOBPILOT_VISIBLE_BROWSER;
    }
  }, 30_000);
});
