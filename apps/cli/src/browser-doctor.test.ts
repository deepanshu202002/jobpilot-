import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runBrowserDoctorChecks } from './browser-doctor.js';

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

describe('jobpilot doctor --browser', () => {
  it('verifies dedicated browser profile guard, lock status, Chrome availability, and per-site login states', async () => {
    const homeDir = makeTempDir('jp-doc-browser-');
    const dedicatedProfile = path.join(homeDir, 'browser-profile');
    fs.mkdirSync(dedicatedProfile, { recursive: true });

    const checks = await runBrowserDoctorChecks({
      browserProfileDir: dedicatedProfile,
      connections: [
        {
          provider: 'naukri',
          connectionType: 'browser_session',
          status: 'connected',
          accountLabel: 'owner@example.com',
          scopes: [],
          pendingAuthUrl: null,
          pendingTaskIds: [],
          lastCheckedAt: null,
          lastError: null,
          expiresAt: null,
          metadata: {},
          updatedAt: new Date().toISOString(),
        },
        {
          provider: 'linkedin',
          connectionType: 'browser_session',
          status: 'not_connected',
          accountLabel: null,
          scopes: [],
          pendingAuthUrl: null,
          pendingTaskIds: [],
          lastCheckedAt: null,
          lastError: null,
          expiresAt: null,
          metadata: {},
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const guardCheck = checks.find((c) => c.name === 'Dedicated browser profile guard');
    expect(guardCheck?.ok).toBe(true);
    const lockCheck = checks.find((c) => c.name === 'Browser profile lock');
    expect(lockCheck?.ok).toBe(true);
    expect(checks.some((c) => c.name.includes('naukri') && c.ok)).toBe(true);
    expect(checks.some((c) => c.name.includes('linkedin'))).toBe(true);

    // Unsafe default Chrome directory fails guard check
    const unsafeChecks = await runBrowserDoctorChecks({
      browserProfileDir: 'C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data',
      connections: [],
    });
    const unsafeGuard = unsafeChecks.find((c) => c.name === 'Dedicated browser profile guard');
    expect(unsafeGuard?.ok).toBe(false);
    expect(unsafeGuard?.fail).toBe(true);
  });
});
