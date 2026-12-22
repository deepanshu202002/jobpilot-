import { inspectDedicatedBrowserProfile } from '@jobpilot/server';
import type { AccountConnectionRecord } from '@jobpilot/shared';

export interface DoctorCheckItem {
  name: string;
  ok: boolean;
  fail?: boolean;
  detail: string;
}

export async function runBrowserDoctorChecks(input: {
  browserProfileDir: string;
  connections: readonly AccountConnectionRecord[];
}): Promise<DoctorCheckItem[]> {
  const checks: DoctorCheckItem[] = [];
  const report = inspectDedicatedBrowserProfile(input.browserProfileDir);

  checks.push({
    name: 'Dedicated browser profile guard',
    ok: report.guardOk,
    fail: !report.guardOk,
    detail: report.guardOk
      ? `${report.profileDir} (isolated, no Chrome Sync)`
      : report.guardError || 'Refused browser profile directory',
  });

  checks.push({
    name: 'Installed Chrome / browser',
    ok: report.chromeFound,
    detail: report.chromeFound
      ? `${report.chromeChannel ?? 'chrome'}${report.chromeVersion ? ` v${report.chromeVersion}` : ''} (${report.chromeExecutable})`
      : 'No system Chrome/Edge binary found; falling back to Playwright Chromium',
  });

  checks.push({
    name: 'Browser profile lock',
    ok: !report.locked,
    detail: report.locked
      ? report.lockReason || 'Locked by active browser window'
      : 'Unlocked and ready',
  });

  const browserSites = input.connections.filter((c) => c.connectionType === 'browser_session');
  if (browserSites.length === 0) {
    checks.push({
      name: 'Portal login states',
      ok: true,
      detail: 'No portal connections recorded yet',
    });
  } else {
    for (const site of browserSites) {
      checks.push({
        name: `Site login (${site.provider})`,
        ok: site.status === 'connected',
        detail: `${site.status}${site.accountLabel ? ` (${site.accountLabel})` : ''}${site.lastError ? ` — ${site.lastError}` : ''}`,
      });
    }
  }

  return checks;
}
