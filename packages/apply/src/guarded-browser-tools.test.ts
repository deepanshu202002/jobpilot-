import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PolicyGuard } from '@jobpilot/core';
import { PolicyViolationError, UNTRUSTED_DATA_START } from '@jobpilot/shared';
import { BrowserManager } from './browser-manager.js';
import { GuardedBrowserToolbox } from './guarded-browser-tools.js';

describe('Phase 3: Persistent Guarded Browser Tooling (DOM + A11y)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('blocks disallowed non-job paths and localhost when strict guard is enabled', async () => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-browser-guard-'));
    tempDirs.push(profileDir);
    const mgr = new BrowserManager(profileDir);
    const strictGuard = new PolicyGuard({ allowLocalhostForTests: false });
    const toolbox = new GuardedBrowserToolbox({
      browserManager: mgr,
      policyGuard: strictGuard,
      siteId: 'linkedin',
      allowedHosts: ['www.linkedin.com'],
      sleepFn: async () => undefined,
    });

    await expect(toolbox.inspectPage('https://www.linkedin.com/feed/')).rejects.toThrow(
      PolicyViolationError,
    );
    await expect(toolbox.inspectPage('http://127.0.0.1:4310/api/status')).rejects.toThrow(
      PolicyViolationError,
    );
  });

  it('extracts DOM + Accessibility refs, forbids password typing, and flags login security walls', async () => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-browser-e2e-'));
    tempDirs.push(profileDir);
    const mgr = new BrowserManager(profileDir);
    const guard = new PolicyGuard({ allowLocalhostForTests: true });
    const toolbox = new GuardedBrowserToolbox({
      browserManager: mgr,
      policyGuard: guard,
      allowedHosts: ['127.0.0.1'],
      sleepFn: async () => undefined,
    });

    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      if (req.url === '/login') {
        res.end(`
          <html><body>
            <h1>Please Sign In</h1>
            <form>
              <label for="u">Email</label><input id="u" type="email" />
              <label for="p">Password</label><input id="p" type="password" autocomplete="current-password" />
              <button type="submit">Log In</button>
            </form>
          </body></html>
        `);
        return;
      }
      res.end(`
        <html><head><title>Careers at Acme</title></head><body>
          <h1>Open Roles</h1>
          <label for="q">Search Role</label>
          <input id="q" type="text" placeholder="Search title" />
          <a href="/jobs/1">AI Engineer - Bengaluru</a>
          <button id="applyBtn">Apply Now</button>
        </body></html>
      `);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const snap = await toolbox.inspectPage(`http://127.0.0.1:${port}/careers`, {
        headless: true,
      });
      expect(snap.title).toBe('Careers at Acme');
      expect(snap.securityWall.kind).toBe('none');
      expect(snap.textPreviewWrapped).toContain(UNTRUSTED_DATA_START);
      expect(snap.elements.some((e) => e.role === 'textbox' && e.selector === '#q')).toBe(true);
      expect(snap.elements.some((e) => e.role === 'button' && e.name === 'Apply Now')).toBe(true);

      await mgr.withPersistentPage({ headless: true }, async (page) => {
        await page.goto(`http://127.0.0.1:${port}/login`);
        const loginSnap = await toolbox.collectSnapshotFromPage(page);
        expect(loginSnap.securityWall.kind).toBe('login');

        await expect(
          toolbox.typeIntoElement(page, '#p', 'never-secret', loginSnap.elements),
        ).rejects.toThrow(PolicyViolationError);
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 30_000);
});
