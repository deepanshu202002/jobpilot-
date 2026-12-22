import fs from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { resetPasscode } from './auth.js';
import { createApp } from './app.js';
import { createServerContext } from './context.js';

describe('@jobpilot/web UI E2E', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('logs in through the React UI, visits Setup Wizard, Jobs, Approvals, and Settings', async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const webDistDir = path.resolve(__dirname, '../../web/dist');
    if (!fs.existsSync(path.join(webDistDir, 'index.html'))) {
      throw new Error('apps/web/dist must be built before running UI E2E test');
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-ui-e2e-'));
    const config = loadConfig({ homeOverride: tmpDir });
    const ctx = await createServerContext(config, {
      disableKeytar: true,
      disableFileLogs: true,
    });
    const passcode = resetPasscode(ctx.repos.settings, ctx.repos.sessions);
    const { app } = createApp(ctx, { webDistDir });

    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const browser = await chromium.launch({ headless: true });

    cleanups.push(async () => {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      ctx.scheduler.stopAll();
      ctx.dbHandle.close();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
    });

    const pageErrors: string[] = [];
    const page = await browser.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.getByLabel('Dashboard Passcode').fill(passcode);
    await page.getByRole('button', { name: /Unlock Dashboard/i }).click();

    await page.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 10_000 });
    expect(await page.getByText('DRY-RUN MODE (SAFE)').isVisible()).toBe(true);

    // Navigate to Setup Wizard
    await page.getByText('Finish Setup Wizard').click();
    await page.getByRole('heading', { name: 'Setup Wizard' }).waitFor();

    // Navigate to Jobs, Approvals, Settings
    await page.getByRole('link', { name: 'Jobs' }).click();
    await page.getByRole('heading', { name: /Discovered Jobs/i }).waitFor();

    await page.getByRole('link', { name: 'Approvals' }).click();
    await page.getByRole('heading', { name: /Approvals Queue/i }).waitFor();

    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('heading', { name: 'Settings' }).waitFor();

    // Verify inline provider Edit flow updates model ID on the card
    await page.getByRole('button', { name: 'Edit' }).first().click();
    await page.getByLabel('Model ID (Ollama (Local))').fill('llama3.2:3b');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await page
      .getByText(/llama3\.2:3b/)
      .first()
      .waitFor({ timeout: 5_000 });

    // Verify F7 Google Account Vault UI (simple Email + Password, no URL field) + collapsed Other site logins
    await page.getByText('Google account (used for Sign in with Google)').waitFor({ timeout: 5_000 });
    const googleForm = page.locator('form').filter({ hasText: 'Save Encrypted Login' });
    await googleForm.getByPlaceholder('you@gmail.com').fill('e2e.seeker@gmail.com');
    await googleForm.getByPlaceholder('Stored encrypted via AES-256-GCM').fill('E2eSecretPass#1');
    await googleForm.getByRole('button', { name: 'Save Encrypted Login' }).click();
    await page.getByRole('button', { name: 'Test sign-in' }).waitFor({ timeout: 5_000 });
    await page.getByText(/Saved \(/).waitFor({ timeout: 5_000 });
    await page.getByText('Other site logins (advanced)').waitFor({ timeout: 5_000 });

    // Verify F9 "What I've Learned & Pending Suggestions" card on Profile page
    await page.getByRole('link', { name: 'Profile' }).click();
    await page.getByText("What I've Learned & Pending Suggestions").waitFor({ timeout: 5_000 });

    expect(pageErrors).toEqual([]);
  }, 60_000);
});
