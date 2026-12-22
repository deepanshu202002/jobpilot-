import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditLogger, PolicyGuard, SecretsVault } from '@jobpilot/core';
import { CredentialsVaultRepository, createSqliteDatabase } from '@jobpilot/db';
import { PolicyViolationError } from '@jobpilot/shared';
import { BrowserManager } from './browser-manager.js';
import { inspectGoogleConsentScopes, detectGoogleSecurityChallenge } from './captcha-detector.js';
import { GuardedBrowserToolbox } from './guarded-browser-tools.js';
import { GoogleSignInWorker } from './google-signin-worker.js';
import { UniversalLoginBroker } from './credential-broker.js';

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

describe('F7 & F8: GoogleSignInWorker, Consent Scope Check, Universal S1-S5 & Browser Blocks', () => {
  it('blocks GuardedBrowserToolbox from reading/clicking/typing on accounts.google.com and Workspace hosts', async () => {
    const tmpHome = makeTempDir('jp-gb-block-');
    const profDir = path.join(tmpHome, 'browser-profile');
    const mgr = new BrowserManager(profDir);
    const guard = new PolicyGuard({ allowLocalhostForTests: true });
    const toolbox = new GuardedBrowserToolbox({ browserManager: mgr, policyGuard: guard });

    await expect(toolbox.inspectPage('https://accounts.google.com/signin')).rejects.toThrow(
      PolicyViolationError,
    );
    await expect(toolbox.inspectPage('https://mail.google.com/mail/u/0/')).rejects.toThrow(
      PolicyViolationError,
    );
    await expect(toolbox.inspectPage('https://drive.google.com/drive/my-drive')).rejects.toThrow(
      PolicyViolationError,
    );
  });

  it('classifies basic-identity consent vs extra Gmail/Drive/Calendar scopes cleanly', () => {
    const basic = inspectGoogleConsentScopes(
      'Sign in with Google\nAcme Careers wants to access your Google Account\nSee your personal info, name, email address, and profile picture.\nContinue Cancel',
    );
    expect(basic.isConsentScreen).toBe(true);
    expect(basic.basicIdentityOnly).toBe(true);
    expect(basic.blockedScopes).toEqual([]);

    const risky = inspectGoogleConsentScopes(
      'Sign in with Google\nCuriousApp wants to access your Google Account\nSee your email address\nRead, compose, send, and permanently delete all your email from Gmail\nSee and download all your Google Drive files\nAllow Cancel',
    );
    expect(risky.isConsentScreen).toBe(true);
    expect(risky.basicIdentityOnly).toBe(false);
    expect(risky.blockedScopes.length).toBeGreaterThanOrEqual(2);
  });

  it('detects Google "browser not secure", number prompt, CAPTCHA, and passkey screens', () => {
    const insecure = detectGoogleSecurityChallenge(
      "Couldn't sign you in\nThis browser or app may not be secure. Try using a different browser.",
      'https://accounts.google.com/v3/signin',
    );
    expect(insecure.kind).toBe('browser_blocked');

    const prompt = detectGoogleSecurityChallenge(
      'Verify it is you\nCheck your phone\nTap 47 on your phone to sign in.',
      'https://accounts.google.com/v3/signin/challenge/dp',
    );
    expect(prompt.kind).toBe('google_approval');
    expect(prompt.promptNumber).toBe('47');

    const passkey = detectGoogleSecurityChallenge(
      'Use your passkey to verify it is you',
      'https://accounts.google.com/v3/signin/challenge/pk',
    );
    expect(passkey.kind).toBe('passkey');
  });

  it('strictly refuses credential entry on myaccount.google.com while recognizing signed-in myaccount landing during Test sign-in', async () => {
    const tmpHome = makeTempDir('jp-myacct-');
    const db = createSqliteDatabase({ dbPath: ':memory:' });
    const vault = new SecretsVault(Buffer.alloc(32, 3));
    const auditLogger = new AuditLogger(async () => undefined);
    const credsRepo = new CredentialsVaultRepository(db.db, vault, (s) =>
      auditLogger.registerSecretForRedaction(s),
    );
    const worker = new GoogleSignInWorker({
      credentialsRepo: credsRepo,
      auditLogger,
    });

    // verifyGoogleOrigin MUST stay strictly locked to https://accounts.google.com
    expect(worker.verifyGoogleOrigin('https://myaccount.google.com/').allowed).toBe(false);
    expect(worker.verifyGoogleOrigin('https://accounts.google.com/v3/signin').allowed).toBe(true);

    credsRepo.saveGoogleAccount('owner', {
      email: 'jobseeker@gmail.com',
      password: 'SecretPass#1',
    });
    const mgr = new BrowserManager(path.join(tmpHome, 'browser-profile'));
    const mockPage = {
      url: () => 'https://myaccount.google.com/?utm_source=sign_in_no_continue',
      locator: () => ({ count: async () => 0 }),
    } as never;

    const testSignInRes = await worker.signInOnGooglePage(mockPage, {} as never, {
      portalHost: 'accounts.google.com',
      userId: 'owner',
    });
    expect(testSignInRes.outcome).toBe('login_successful');

    // During a third-party portal flow, myaccount.google.com is NOT an allowed credential origin
    const portalFlowRes = await worker.signInOnGooglePage(mockPage, {} as never, {
      portalHost: 'boards.greenhouse.io',
      userId: 'owner',
    });
    expect(portalFlowRes.outcome).toBe('domain_rejected');
    expect(mgr.getProfileDir()).toContain('browser-profile');
  });

  it('executes GoogleSignInWorker (chooser, email+pw, origin-lock refusal, basic vs risky consent) and Universal S1-S5 ladder on real Playwright pages', async () => {
    const tmpHome = makeTempDir('jp-gworker-e2e-');
    const profDir = path.join(tmpHome, 'browser-profile');
    const db = createSqliteDatabase({ dbPath: ':memory:' });
    const vault = new SecretsVault(Buffer.alloc(32, 7));
    const audits: Array<{ action: string; payload: Record<string, unknown> }> = [];
    const auditLogger = new AuditLogger(async (entry) => {
      audits.push({ action: entry.action, payload: entry.payload });
    });
    const credsRepo = new CredentialsVaultRepository(db.db, vault, (s) =>
      auditLogger.registerSecretForRedaction(s),
    );
    const mgr = new BrowserManager(profDir);
    const guard = new PolicyGuard({ allowLocalhostForTests: true });

    const secretPw = 'SuperSecretGooglePass#88!';
    credsRepo.saveGoogleAccount('owner', {
      email: 'jobseeker@gmail.com',
      password: secretPw,
    });

    // Spin up two mock HTTP servers: mock Google SSO server and mock unknown portal server
    let googleMode: 'email_pw_basic' | 'chooser' | 'risky_consent' | 'browser_blocked' | 'otp_prompt' =
      'email_pw_basic';
    let portalMode: 'logged_in_s1' | 'google_redirect' | 'google_popup' | 'google_gis' | 'signup_s4' =
      'google_redirect';
    let googleBaseUrl = '';
    let portalBaseUrl = '';

    const googleServer = createServer((req, res) => {
      const url = req.url ?? '/';
      res.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': 'G_AUTH=active_google_cookie; Path=/; Max-Age=3600',
      });
      if (googleMode === 'browser_blocked') {
        res.end(`<html><body><h1>Couldn't sign you in</h1><p>This browser or app may not be secure.</p></body></html>`);
        return;
      }
      if (googleMode === 'otp_prompt') {
        res.end(`<html><body><h1>2-Step Verification</h1><p>Check your phone and tap 47 on your phone.</p></body></html>`);
        return;
      }
      if (googleMode === 'chooser' && !url.includes('consent')) {
        res.end(`
          <html><body>
            <h1>Choose an account</h1>
            <button data-email="other@gmail.com" onclick="document.body.innerHTML='WRONG';">other@gmail.com</button>
            <button data-email="jobseeker@gmail.com" onclick="window.location.href='${portalBaseUrl}/callback?ok=1';">jobseeker@gmail.com</button>
          </body></html>
        `);
        return;
      }
      if (url.startsWith('/pw')) {
        res.end(`
          <html><body>
            <h1>Welcome</h1>
            <form onsubmit="event.preventDefault(); if (this.password.value === '${secretPw}') { window.location.href = '/consent'; } else { document.body.innerHTML = 'Wrong password'; }">
              <input type="password" name="password" />
              <button type="submit">Next</button>
            </form>
          </body></html>
        `);
        return;
      }
      if (url.startsWith('/consent')) {
        const scopesHtml =
          googleMode === 'risky_consent'
            ? '<p>See your email address</p><p>Read, compose, send, and permanently delete all your email from Gmail</p><p>See and download all your Google Drive files</p>'
            : '<p>Share your name, email address, language preference, and profile picture.</p>';
        res.end(`
          <html><body>
            <h1>Sign in with Google</h1>
            <p>Portal wants to access your Google Account</p>
            ${scopesHtml}
            <button type="button" onclick="window.location.href='${portalBaseUrl}/callback?ok=1';">Continue</button>
            <button type="button">Cancel</button>
          </body></html>
        `);
        return;
      }
      res.end(`
        <html><body>
          <h1>Sign in</h1>
          <form onsubmit="event.preventDefault(); window.location.href='/pw';">
            <input type="email" name="identifier" />
            <button type="submit">Next</button>
          </form>
        </body></html>
      `);
    });

    const portalServer = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url.startsWith('/callback')) {
        res.writeHead(200, {
          'content-type': 'text/html',
          'set-cookie': 'PORTAL_SID=portal_logged_in_123; Path=/; Max-Age=3600',
        });
        res.end(`
          <html><body>
            <h1>Unknown Company Careers</h1>
            <button type="button">Sign out</button>
            <p>Welcome jobseeker@gmail.com</p>
          </body></html>
        `);
        return;
      }
      if (portalMode === 'logged_in_s1') {
        res.writeHead(200, {
          'content-type': 'text/html',
          'set-cookie': 'PORTAL_SID=already_active; Path=/; Max-Age=3600',
        });
        res.end(`<html><body><a href="/logout">Sign out</a><h1>Apply Form</h1></body></html>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      if (portalMode === 'google_popup') {
        res.end(`
          <html><body>
            <h1>Company Portal Login</h1>
            <button type="button" onclick="window.open('${googleBaseUrl}/signin', '_blank');">Continue with Google</button>
          </body></html>
        `);
        return;
      }
      if (portalMode === 'google_gis') {
        res.end(`
          <html><body>
            <h1>Company Portal GIS</h1>
            <iframe title="Sign in with Google Button" src="${googleBaseUrl}/signin" width="300" height="60"></iframe>
          </body></html>
        `);
        return;
      }
      if (portalMode === 'signup_s4') {
        res.end(`
          <html><body>
            <h1>Portal Sign In</h1>
            <a href="#signup" onclick="document.getElementById('reg').style.display='block';">Create an account</a>
            <form id="reg" style="display:none" onsubmit="event.preventDefault(); document.body.innerHTML='<h2>Enter Verification Code</h2><input name=otp autocomplete=one-time-code />';">
              <input type="email" name="email" placeholder="Work email" />
              <input type="password" name="password" placeholder="Create password" />
              <button type="submit">Register</button>
            </form>
          </body></html>
        `);
        return;
      }
      res.end(`
        <html><body>
          <h1>Company Portal Login</h1>
          <a href="${googleBaseUrl}/signin">Sign in with Google</a>
        </body></html>
      `);
    });

    await new Promise<void>((r) => googleServer.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => portalServer.listen(0, '127.0.0.1', r));
    const gAddr = googleServer.address() as { port: number };
    const pAddr = portalServer.address() as { port: number };
    googleBaseUrl = `http://127.0.0.1:${gAddr.port}`;
    portalBaseUrl = `http://127.0.0.1:${pAddr.port}`;

    let killed = false;
    let currentPolicy: 'keep_session' | 'sign_out_after_login' = 'keep_session';

    const googleWorker = new GoogleSignInWorker({
      credentialsRepo: credsRepo,
      auditLogger,
      allowMockGoogleOriginForTests: true,
      sessionPolicy: () => currentPolicy,
      shouldAbort: () => killed,
    });

    const broker = new UniversalLoginBroker({
      credentialsRepo: credsRepo,
      browserManager: mgr,
      policyGuard: guard,
      auditLogger,
      googleWorker,
      shouldAbort: () => killed,
    });

    try {
      // 1. Origin lock refuses spoofed Google URL
      const spoofed = googleWorker.verifyGoogleOrigin('https://accounts.google.com.evil.com/v3/signin', googleBaseUrl);
      expect(spoofed.allowed).toBe(false);

      // 2. S1: Existing session on unknown portal
      portalMode = 'logged_in_s1';
      const s1Res = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/1`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(s1Res.outcome).toBe('login_successful');

      // 3. S2 Redirect + Email/PW + Basic Consent
      portalMode = 'google_redirect';
      googleMode = 'email_pw_basic';
      const s2Res = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/2`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(s2Res.outcome).toBe('login_successful');

      // 4. S2 Chooser click (multiple accounts) + sign_out_after_login clears Google cookie ONLY
      currentPolicy = 'sign_out_after_login';
      googleMode = 'chooser';
      const chooserRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/3`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(chooserRes.outcome).toBe('login_successful');

      // Verify G_AUTH cookie was cleared while PORTAL_SID stays in the profile!
      await mgr.withPersistentPage({ headless: true }, async (_page, context) => {
        const cookies = await context.cookies();
        expect(cookies.some((c) => c.name === 'G_AUTH')).toBe(false);
        expect(cookies.some((c) => c.name === 'PORTAL_SID')).toBe(true);
      });

      // 5. Risky Consent scopes blocked cleanly with exact scope list
      currentPolicy = 'keep_session';
      googleMode = 'risky_consent';
      const riskyRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/4`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(riskyRes.outcome).toBe('consent_blocked');
      expect(riskyRes.requestedScopes?.join(' ')).toMatch(/gmail|drive/i);

      // 6. Google "browser not secure" -> stops & signals takeover cleanly
      googleMode = 'browser_blocked';
      const blockedRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/5`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(blockedRes.outcome).toBe('browser_blocked');

      // 7. Google number-match prompt -> returns promptNumber='47' cleanly
      googleMode = 'otp_prompt';
      const promptRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/6`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(promptRes.outcome).toBe('additional_verification_required');
      expect(promptRes.promptNumber).toBe('47');

      // 8. S2 Popup variant
      portalMode = 'google_popup';
      googleMode = 'chooser';
      const popupRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/7`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(popupRes.outcome).toBe('login_successful');

      // 9. S2 GIS Iframe variant
      portalMode = 'google_gis';
      googleMode = 'chooser';
      const gisRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/8`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(gisRes.outcome).toBe('login_successful');

      // 10. S4 Account Creation: blocked for confirmation under guarded, proceeds under balanced + narrow Gmail code
      portalMode = 'signup_s4';
      const s4Guarded = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/10`,
        headless: true,
        trustProfile: 'guarded',
      });
      expect(s4Guarded.outcome).toBe('additional_verification_required');

      const s4Broker = new UniversalLoginBroker({
        credentialsRepo: credsRepo,
        browserManager: mgr,
        policyGuard: guard,
        auditLogger,
        gmailOtpReader: async () => ({ code: '654321' }),
      });
      const s4Created = await s4Broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/10`,
        headless: true,
        trustProfile: 'balanced',
        allowAccountCreation: true,
      });
      expect(s4Created.outcome).toBe('account_created');
      expect(credsRepo.resolveForSite('owner', portalBaseUrl)?.hasPassword).toBe(true);

      // 11. Kill switch stops immediately
      killed = true;
      const killRes = await broker.ensurePortalSession({
        userId: 'owner',
        portalUrl: `${portalBaseUrl}/jobs/9`,
        headless: true,
        mockGoogleOrigin: googleBaseUrl,
      });
      expect(killRes.outcome).toBe('login_failed');
      expect(killRes.message).toMatch(/paused|stopped|kill/i);

      // Zero secret leakage across all audit logs
      expect(JSON.stringify(audits)).not.toContain(secretPw);
      expect(JSON.stringify(audits)).not.toContain('jobseeker@gmail.com');
    } finally {
      googleServer.closeAllConnections();
      portalServer.closeAllConnections();
      await new Promise<void>((r) => googleServer.close(() => r()));
      await new Promise<void>((r) => portalServer.close(() => r()));
      db.close();
    }
  }, 60_000);
});
