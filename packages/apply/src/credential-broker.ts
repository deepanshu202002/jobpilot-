import crypto from 'node:crypto';
import type { BrowserContext, Frame, Page } from 'playwright';
import {
  type AuditLogger,
  type PolicyGuard,
  redactSecrets,
} from '@jobpilot/core';
import {
  type CredentialsVaultRepository,
  isDomainAllowedForCredential,
} from '@jobpilot/db';
import {
  GOOGLE_ACCOUNT_SITE_KEY,
  PolicyViolationError,
  type SiteLoginResult,
  type TrustProfile,
} from '@jobpilot/shared';
import type { BrowserManager } from './browser-manager.js';
import { detectSecurityWall } from './captcha-detector.js';
import type { GoogleSignInWorker } from './google-signin-worker.js';

export interface WebsiteLoginBrokerDeps {
  credentialsRepo: CredentialsVaultRepository;
  browserManager: BrowserManager;
  policyGuard: PolicyGuard;
  auditLogger: AuditLogger;
  googleWorker?: GoogleSignInWorker;
  gmailOtpReader?: (expectedDomain: string) => Promise<{ code?: string; verificationUrl?: string } | null>;
  shouldAbort?: () => boolean;
  maxDailyAttemptsPerSite?: number;
}

const INVALID_CREDENTIALS_RE =
  /invalid\s+(username|email|password|credentials|login)|incorrect\s+(password|username|email|credentials)|wrong\s+(password|username)|authentication\s+failed|email\s+or\s+password\s+is\s+incorrect/i;

const USERNAME_SELECTORS = [
  'input[type="email"]',
  'input[autocomplete="username"]',
  'input[name*="email" i]',
  'input[name*="user" i]',
  'input[name*="login" i]',
  'input[id*="email" i]',
  'input[id*="user" i]',
  'input[id*="username" i]',
  'input[type="text"]',
];

const SUBMIT_SELECTORS = [
  'button[type="submit"]',
  'input[type="submit"]',
  'button:has-text("Log in")',
  'button:has-text("Login")',
  'button:has-text("Sign in")',
  'button:has-text("Verify")',
  'button:has-text("Submit")',
  'button:has-text("Continue")',
];

const OTP_SELECTORS = [
  'input[autocomplete="one-time-code"]',
  'input[name*="otp" i]',
  'input[name*="totp" i]',
  'input[name*="mfa" i]',
  'input[name*="code" i]',
  'input[name*="pin" i]',
  'input[id*="otp" i]',
  'input[id*="code" i]',
  'input[inputmode="numeric"]',
  'input[type="tel"]',
];

const INVALID_OTP_RE =
  /invalid\s+(?:otp|code|pin|passcode|token)|incorrect\s+(?:otp|code|pin)|expired\s+(?:otp|code)|wrong\s+(?:otp|code)/i;

async function findFirstVisibleInput(page: Page, selectors: readonly string[]) {
  for (const sel of selectors) {
    const loc = page.locator(sel);
    const count = await loc.count();
    for (let i = 0; i < count; i += 1) {
      const candidate = loc.nth(i);
      if (await candidate.isVisible().catch(() => false)) {
        return candidate;
      }
    }
  }
  return null;
}

function isVerificationWall(
  kind: string,
): kind is 'captcha' | 'otp' | 'mfa' | 'passkey' | 'google_approval' {
  return (
    kind === 'captcha' ||
    kind === 'otp' ||
    kind === 'mfa' ||
    kind === 'passkey' ||
    kind === 'google_approval'
  );
}

const LOGGED_IN_DOM_SELECTORS = [
  'a:has-text("Sign out")',
  'button:has-text("Sign out")',
  'a:has-text("Log out")',
  'button:has-text("Log out")',
  'a:has-text("Logout")',
  'button:has-text("Logout")',
  '[data-testid*="user-menu" i]',
  '[aria-label*="Account menu" i]',
  '#already-applied',
];

const GOOGLE_SSO_TRIGGER_SELECTORS = [
  'button:has-text("Sign in with Google")',
  'button:has-text("Continue with Google")',
  'a:has-text("Sign in with Google")',
  'a:has-text("Continue with Google")',
  '[data-provider="google"]',
  '[data-automation-id="GoogleSignInButton"]',
  'a[href*="google_oauth" i]',
  'a[href*="accounts.google.com" i]',
];

const SIGNUP_TRIGGER_SELECTORS = [
  'a:has-text("Create an account")',
  'a:has-text("Create account")',
  'button:has-text("Create account")',
  'a:has-text("Sign up")',
  'button:has-text("Sign up")',
  'button:has-text("Register")',
];

async function hasReliableLoggedInState(page: Page, context: BrowserContext): Promise<boolean> {
  for (const sel of LOGGED_IN_DOM_SELECTORS) {
    const visible = await page.locator(sel).first().isVisible().catch(() => false);
    if (visible) return true;
  }
  const hasPassword = (await page.locator('input[type="password"]').count()) > 0;
  const hasGoogleTrigger = await findFirstVisibleInput(page, GOOGLE_SSO_TRIGGER_SELECTORS);
  if (!hasPassword && !hasGoogleTrigger) {
    const cookies = await context.cookies(page.url()).catch(() => []);
    if (
      cookies.some(
        (c) =>
          /(?:session|sid|auth|logged_in)/i.test(c.name) &&
          !c.domain.includes('google.com') &&
          Boolean(c.value),
      )
    ) {
      return true;
    }
  }
  return false;
}

function findGisIframe(page: Page, mockGoogleOrigin?: string): Frame | null {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const fUrl = frame.url();
    if (!fUrl || fUrl === 'about:blank') continue;
    if (fUrl.startsWith('https://accounts.google.com/')) return frame;
    if (mockGoogleOrigin && fUrl.startsWith(mockGoogleOrigin)) return frame;
  }
  return null;
}

export class WebsiteLoginBroker {
  private readonly pendingChallengeStates = new Map<
    string,
    { stateJson: string; url: string; expiresAt: number }
  >();
  private readonly inFlightPortals = new Map<string, Promise<SiteLoginResult>>();
  private readonly dailyAttemptCounts = new Map<string, number>();

  constructor(private readonly deps: WebsiteLoginBrokerDeps) {}

  /**
   * Returns sanitized metadata (never secrets) checking whether credentials exist for a site/URL.
   */
  checkCredentials(userId: string, siteOrUrl: string) {
    return this.deps.credentialsRepo.resolveForSite(userId, siteOrUrl);
  }

  async testGoogleAccountSignIn(
    userId: string,
    options?: { headless?: boolean },
  ): Promise<SiteLoginResult> {
    const summary = this.deps.credentialsRepo.getSummary(userId, GOOGLE_ACCOUNT_SITE_KEY);
    if (!summary || !summary.hasPassword) {
      return {
        outcome: 'credentials_missing',
        siteKey: GOOGLE_ACCOUNT_SITE_KEY,
        domain: 'accounts.google.com',
        message: 'No global Google account password saved yet.',
      };
    }
    const headless = options?.headless ?? true;
    if (this.deps.googleWorker) {
      return this.deps.browserManager.withPersistentPage(
        { headless },
        async (page, context) => {
          await page.goto('https://accounts.google.com/', {
            waitUntil: 'domcontentloaded',
            timeout: 25_000,
          });
          return this.deps.googleWorker!.signInOnGooglePage(page, context, {
            portalHost: 'accounts.google.com',
            userId,
          });
        },
      );
    }
    return this.login({
      userId,
      siteOrUrl: GOOGLE_ACCOUNT_SITE_KEY,
      targetUrl: 'https://accounts.google.com/',
      headless,
    });
  }

  loadValidSessionState(userId: string, siteOrUrl: string): {
    siteKey: string;
    storageStateJson: string;
  } | null {
    const summary = this.deps.credentialsRepo.resolveForSite(userId, siteOrUrl);
    if (!summary) return null;
    const state = this.deps.credentialsRepo.loadValidSessionState(userId, summary.siteKey);
    if (!state) return null;
    return { siteKey: summary.siteKey, storageStateJson: state };
  }

  saveSessionStateJson(userId: string, siteKey: string, stateJson: string): { expiresAt: string } {
    return this.deps.credentialsRepo.saveSessionState(userId, siteKey, stateJson);
  }

  async saveSessionStateFromContext(
    userId: string,
    siteKey: string,
    context: BrowserContext,
  ): Promise<{ expiresAt: string }> {
    const state = await context.storageState();
    return this.saveSessionStateJson(userId, siteKey, JSON.stringify(state));
  }

  /**
   * Opens an isolated Playwright browser context (with encrypted storageState hydration)
   * and performs a zero-exposure login via the backend credential broker.
   * Never returns usernames, passwords, or raw cookies to callers/LLMs.
   */
  async login(input: {
    userId: string;
    siteOrUrl: string;
    targetUrl?: string;
    headless?: boolean;
  }): Promise<SiteLoginResult> {
    const summary = this.deps.credentialsRepo.resolveForSite(input.userId, input.siteOrUrl);
    if (!summary) {
      return {
        outcome: 'credentials_missing',
        siteKey: input.siteOrUrl.toLowerCase(),
        domain: '',
        message: `No saved credentials found for "${input.siteOrUrl}". Please add them securely in Dashboard -> Settings -> Website Login Vault.`,
      };
    }

    if (summary.authType === 'google_oauth') {
      return {
        outcome: 'google_oauth_required',
        siteKey: summary.siteKey,
        domain: summary.domain,
        verificationKind: 'login',
        message: `${summary.label} is configured for Sign in with Google. Connecting Gmail/Composio does not automatically sign into third-party websites—open the interactive browser takeover window to complete Google sign-in.`,
      };
    }

    const desiredUrl = input.targetUrl ?? summary.loginUrl;
    const allowedHosts = [summary.domain, ...summary.allowedDomains];

    try {
      this.deps.policyGuard.assertAllowedUrl(desiredUrl, allowedHosts);
    } catch (err) {
      const msg =
        err instanceof PolicyViolationError
          ? err.message
          : 'Target URL failed domain allowlist validation';
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'credential_login.domain_rejected',
        target: summary.siteKey,
        payload: { userId: input.userId, domain: summary.domain, reason: msg },
      });
      return {
        outcome: 'domain_rejected',
        siteKey: summary.siteKey,
        domain: summary.domain,
        message: msg,
      };
    }

    const cachedState = this.deps.credentialsRepo.loadValidSessionState(
      input.userId,
      summary.siteKey,
    );

    let capturedStateJson: string | null = null;
    let finalChallengeUrl = desiredUrl;
    const result = await this.deps.browserManager.withIsolatedSessionPage(
      {
        headless: input.headless ?? true,
        storageStateJson: cachedState,
        onSaveStorageState: (stateJson) => {
          capturedStateJson = stateJson;
        },
      },
      async (page) => {
        let blockedRedirectUrl: string | null = null;
        page.on('response', (resp) => {
          const status = resp.status();
          if (status >= 300 && status < 400 && resp.request().isNavigationRequest()) {
            const loc = resp.headers()['location'];
            if (loc) {
              try {
                const resolved = new URL(loc, resp.url()).toString();
                if (!isDomainAllowedForCredential(resolved, summary.domain, summary.allowedDomains)) {
                  blockedRedirectUrl = resolved;
                }
              } catch {
                blockedRedirectUrl = loc;
              }
            }
          }
        });
        await page.route('**/*', (route) => {
          const req = route.request();
          if (req.isNavigationRequest()) {
            const reqUrl = req.url();
            if (
              reqUrl !== 'about:blank' &&
              !isDomainAllowedForCredential(reqUrl, summary.domain, summary.allowedDomains)
            ) {
              blockedRedirectUrl = reqUrl;
              void route.abort('blockedbyclient');
              return;
            }
          }
          void route.continue();
        });

        try {
          await page.goto(desiredUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        } catch (err) {
          if (blockedRedirectUrl) {
            this.deps.credentialsRepo.recordLoginOutcome(
              input.userId,
              summary.siteKey,
              'domain_rejected',
            );
            await this.deps.auditLogger.log({
              actor: 'system',
              action: 'credential_login.redirect_blocked',
              target: summary.siteKey,
              payload: {
                userId: input.userId,
                blockedUrl: blockedRedirectUrl,
                expectedDomain: summary.domain,
              },
            });
            return {
              outcome: 'domain_rejected' as const,
              siteKey: summary.siteKey,
              domain: summary.domain,
              message: `Blocked navigation redirect to unallowlisted domain (${blockedRedirectUrl}); expected "${summary.domain}".`,
            };
          }
          const msg = err instanceof Error ? err.message : String(err);
          this.deps.credentialsRepo.recordLoginOutcome(input.userId, summary.siteKey, 'login_failed');
          return {
            outcome: 'login_failed' as const,
            siteKey: summary.siteKey,
            domain: summary.domain,
            message: `Failed to load login page for ${summary.label}: ${msg}`,
          };
        }

        if (blockedRedirectUrl) {
          this.deps.credentialsRepo.recordLoginOutcome(
            input.userId,
            summary.siteKey,
            'domain_rejected',
          );
          return {
            outcome: 'domain_rejected' as const,
            siteKey: summary.siteKey,
            domain: summary.domain,
            message: `Blocked redirect to unallowlisted domain (${blockedRedirectUrl}); expected "${summary.domain}".`,
          };
        }

        const loginResult = await this.loginOnPage(page, {
          userId: input.userId,
          siteOrUrl: summary.id,
        });
        const resolvedUrl = page.url();
        if (resolvedUrl && resolvedUrl !== 'about:blank') {
          finalChallengeUrl = resolvedUrl;
        }
        return loginResult;
      },
    );

    if (result.outcome === 'login_successful' && capturedStateJson) {
      this.pendingChallengeStates.delete(`${input.userId}:${summary.siteKey}`);
      const { expiresAt } = this.deps.credentialsRepo.saveSessionState(
        input.userId,
        summary.siteKey,
        capturedStateJson,
      );
      result.sessionExpiresAt = expiresAt;
    } else if (result.outcome === 'additional_verification_required' && capturedStateJson) {
      this.pendingChallengeStates.set(`${input.userId}:${summary.siteKey}`, {
        stateJson: capturedStateJson,
        url: finalChallengeUrl,
        expiresAt: Date.now() + 15 * 60_000,
      });
    } else if (result.outcome === 'invalid_credentials') {
      this.pendingChallengeStates.delete(`${input.userId}:${summary.siteKey}`);
      this.deps.credentialsRepo.clearSessionState(input.userId, summary.siteKey);
    }

    return result;
  }

  /**
   * Injects a single-use verification/OTP code directly into the portal's verification input
   * on the verified domain. The OTP code is NEVER logged, persisted, or echoed back.
   */
  async submitVerificationCode(input: {
    userId: string;
    siteOrUrl: string;
    targetUrl?: string;
    headless?: boolean;
    otpCode: string;
  }): Promise<SiteLoginResult> {
    const cleanCode = input.otpCode.trim();
    if (!/^[a-z0-9]{4,10}$/i.test(cleanCode)) {
      return {
        outcome: 'login_failed',
        siteKey: input.siteOrUrl,
        domain: '',
        message: 'Verification code format is invalid (expected 4-10 alphanumeric characters).',
      };
    }

    const summary = this.deps.credentialsRepo.resolveForSite(input.userId, input.siteOrUrl);
    if (!summary) {
      return {
        outcome: 'credentials_missing',
        siteKey: input.siteOrUrl,
        domain: '',
        message: `No saved credentials found for "${input.siteOrUrl}".`,
      };
    }

    const challengeKey = `${input.userId}:${summary.siteKey}`;
    const pending = this.pendingChallengeStates.get(challengeKey);
    const desiredUrl =
      (pending && pending.expiresAt > Date.now() ? pending.url : undefined) ??
      input.targetUrl ??
      summary.loginUrl;
    const allowedHosts = [summary.domain, ...summary.allowedDomains];

    try {
      this.deps.policyGuard.assertAllowedUrl(desiredUrl, allowedHosts);
    } catch (err) {
      const msg =
        err instanceof PolicyViolationError
          ? err.message
          : 'Target URL failed domain allowlist validation';
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'credential_login.otp_domain_rejected',
        target: summary.siteKey,
        payload: { userId: input.userId, domain: summary.domain },
      });
      return {
        outcome: 'domain_rejected',
        siteKey: summary.siteKey,
        domain: summary.domain,
        message: msg,
      };
    }

    const storageStateJson =
      (pending && pending.expiresAt > Date.now() ? pending.stateJson : null) ??
      this.deps.credentialsRepo.loadValidSessionState(input.userId, summary.siteKey);

    let capturedStateJson: string | null = null;
    const result = await this.deps.browserManager.withIsolatedSessionPage(
      {
        headless: input.headless ?? true,
        storageStateJson,
        onSaveStorageState: (stateJson) => {
          capturedStateJson = stateJson;
        },
      },
      async (page): Promise<SiteLoginResult> => {
        try {
          await page.goto(desiredUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
          const currentUrl = page.url();
          if (
            !currentUrl ||
            currentUrl === 'about:blank' ||
            !isDomainAllowedForCredential(currentUrl, summary.domain, summary.allowedDomains)
          ) {
            return {
              outcome: 'domain_rejected',
              siteKey: summary.siteKey,
              domain: summary.domain,
              message: `Refused verification code injection because browser origin did not match "${summary.domain}".`,
            };
          }

          const otpInput = await findFirstVisibleInput(page, OTP_SELECTORS);
          if (!otpInput) {
            const wall = await detectSecurityWall(page);
            if (isVerificationWall(wall.kind)) {
              return {
                outcome: 'additional_verification_required' as const,
                siteKey: summary.siteKey,
                domain: summary.domain,
                verificationKind: wall.kind,
                promptNumber: wall.promptNumber ?? null,
                message:
                  wall.promptNumber && wall.kind === 'google_approval'
                    ? `Google asked to verify sign-in for ${summary.label}: tap ${wall.promptNumber} on your phone.`
                    : `No OTP input field found; ${summary.label} is awaiting ${wall.kind.toUpperCase()} verification.`,
              };
            }
            return {
              outcome: 'login_failed' as const,
              siteKey: summary.siteKey,
              domain: summary.domain,
              message: `Could not locate the verification code field on ${summary.label}.`,
            };
          }

          await otpInput.fill(cleanCode);
          const submitBtn = await findFirstVisibleInput(page, SUBMIT_SELECTORS);
          if (submitBtn) {
            await Promise.all([
              page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined),
              submitBtn.click(),
            ]);
          } else {
            await otpInput.press('Enter');
            await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
          }

          await page.waitForTimeout(350);
          const bodyAfter = await page.locator('body').innerText().catch(() => '');
          if (INVALID_OTP_RE.test(bodyAfter) || INVALID_CREDENTIALS_RE.test(bodyAfter)) {
            this.deps.credentialsRepo.recordLoginOutcome(
              input.userId,
              summary.siteKey,
              'additional_verification_required',
            );
            await this.deps.auditLogger.log({
              actor: 'system',
              action: 'credential_login.otp_rejected',
              target: summary.siteKey,
              payload: { userId: input.userId },
            });
            return {
              outcome: 'additional_verification_required' as const,
              siteKey: summary.siteKey,
              domain: summary.domain,
              verificationKind: 'otp' as const,
              message: `Verification code was invalid or expired for ${summary.label}. Reply with a new code or 'RETRY LOGIN'.`,
            };
          }

          const wallAfter = await detectSecurityWall(page);
          if (isVerificationWall(wallAfter.kind)) {
            return {
              outcome: 'additional_verification_required' as const,
              siteKey: summary.siteKey,
              domain: summary.domain,
              verificationKind: wallAfter.kind,
              promptNumber: wallAfter.promptNumber ?? null,
              message:
                wallAfter.promptNumber && wallAfter.kind === 'google_approval'
                  ? `Google asked to verify sign-in for ${summary.label}: tap ${wallAfter.promptNumber} on your phone.`
                  : `Additional verification (${wallAfter.kind.toUpperCase()}) still required on ${summary.label}.`,
            };
          }

          this.deps.credentialsRepo.recordLoginOutcome(
            input.userId,
            summary.siteKey,
            'login_successful',
          );
          await this.deps.auditLogger.log({
            actor: 'system',
            action: 'credential_login.otp_verified',
            target: summary.siteKey,
            payload: { userId: input.userId },
          });
          return {
            outcome: 'login_successful' as const,
            siteKey: summary.siteKey,
            domain: summary.domain,
            message: `Verification accepted. Signed in to ${summary.label}.`,
          };
        } catch (err) {
          const safeMsg = redactSecrets(
            err instanceof Error ? err.message : String(err),
            [cleanCode],
          );
          await this.deps.auditLogger.log({
            actor: 'system',
            action: 'credential_login.otp_error',
            target: summary.siteKey,
            payload: { userId: input.userId, error: safeMsg },
          });
          return {
            outcome: 'login_failed' as const,
            siteKey: summary.siteKey,
            domain: summary.domain,
            message: `Verification failed for ${summary.label}: ${safeMsg}`,
          };
        }
      },
    );

    if (result.outcome === 'login_successful' && capturedStateJson) {
      this.pendingChallengeStates.delete(challengeKey);
      const { expiresAt } = this.deps.credentialsRepo.saveSessionState(
        input.userId,
        summary.siteKey,
        capturedStateJson,
      );
      result.sessionExpiresAt = expiresAt;
    }

    return result;
  }

  /**
   * Executes login directly on an already-open Playwright Page (used both by login() and
   * automatically mid-application when ApplicationRunner encounters a portal login wall).
   */
  async loginOnPage(
    page: Page,
    input: { userId: string; siteOrUrl: string },
  ): Promise<SiteLoginResult> {
    return this.deps.credentialsRepo.withDecryptedCredential(
      input.userId,
      input.siteOrUrl,
      async (cred) => {
        // Double-check actual resolved origin after redirects BEFORE touching any inputs.
        const currentUrl = page.url();
        if (
          !currentUrl ||
          currentUrl === 'about:blank' ||
          !isDomainAllowedForCredential(currentUrl, cred.domain, cred.allowedDomains)
        ) {
          this.deps.credentialsRepo.recordLoginOutcome(input.userId, cred.siteKey, 'domain_rejected');
          await this.deps.auditLogger.log({
            actor: 'system',
            action: 'credential_login.origin_rejected',
            target: cred.siteKey,
            payload: { userId: input.userId, actualUrl: currentUrl, expectedDomain: cred.domain },
          });
          return {
            outcome: 'domain_rejected',
            siteKey: cred.siteKey,
            domain: cred.domain,
            message: `Refused credential injection because browser origin (${currentUrl || 'unknown'}) does not match allowed domain "${cred.domain}".`,
          };
        }

        const wallBefore = await detectSecurityWall(page);
        if (isVerificationWall(wallBefore.kind)) {
          this.deps.credentialsRepo.recordLoginOutcome(
            input.userId,
            cred.siteKey,
            'additional_verification_required',
          );
          await this.deps.auditLogger.log({
            actor: 'system',
            action: 'credential_login.verification_required',
            target: cred.siteKey,
            payload: { userId: input.userId, kind: wallBefore.kind },
          });
          return {
            outcome: 'additional_verification_required',
            siteKey: cred.siteKey,
            domain: cred.domain,
            verificationKind: wallBefore.kind,
            promptNumber: wallBefore.promptNumber ?? null,
            message:
              wallBefore.kind === 'google_approval' && wallBefore.promptNumber
                ? `Google asked to verify sign-in for ${cred.label}: tap ${wallBefore.promptNumber} on your phone.`
                : `${cred.label} requires ${wallBefore.kind.toUpperCase()} verification (${wallBefore.detail ?? 'manual check'}). Please complete verification in the browser takeover window.`,
          };
        }

        if (wallBefore.kind === 'login' && !wallBefore.hasPasswordForm && wallBefore.hasGoogleOAuthOption) {
          this.deps.credentialsRepo.recordLoginOutcome(
            input.userId,
            cred.siteKey,
            'google_oauth_required',
          );
          return {
            outcome: 'google_oauth_required',
            siteKey: cred.siteKey,
            domain: cred.domain,
            verificationKind: 'login',
            message: `${cred.label} only presents Sign in with Google on this page. Gmail OAuth/Composio does not automatically sign into third-party websites—complete Google sign-in via browser takeover.`,
          };
        }

        const passwordInput = await findFirstVisibleInput(page, ['input[type="password"]']);
        if (!passwordInput) {
          // If no password prompt or verification challenge is on screen, session is already active.
          if (wallBefore.kind === 'none') {
            this.deps.credentialsRepo.recordLoginOutcome(
              input.userId,
              cred.siteKey,
              'login_successful',
            );
            await this.deps.auditLogger.log({
              actor: 'system',
              action: 'credential_login.session_reused',
              target: cred.siteKey,
              payload: { userId: input.userId },
            });
            return {
              outcome: 'login_successful',
              siteKey: cred.siteKey,
              domain: cred.domain,
              message: `Already signed in to ${cred.label}.`,
            };
          }
          this.deps.credentialsRepo.recordLoginOutcome(input.userId, cred.siteKey, 'login_failed');
          return {
            outcome: 'login_failed',
            siteKey: cred.siteKey,
            domain: cred.domain,
            message: `Could not locate password login form on ${cred.label}.`,
          };
        }

        if (!cred.password) {
          return {
            outcome: 'credentials_missing',
            siteKey: cred.siteKey,
            domain: cred.domain,
            message: `No password stored for ${cred.label}. Please add it in Settings -> Website Login Vault.`,
          };
        }

        try {
          const usernameInput = await findFirstVisibleInput(page, USERNAME_SELECTORS);
          if (!usernameInput) {
            this.deps.credentialsRepo.recordLoginOutcome(input.userId, cred.siteKey, 'login_failed');
            return {
              outcome: 'login_failed',
              siteKey: cred.siteKey,
              domain: cred.domain,
              message: `Could not locate username/email input on ${cred.label}.`,
            };
          }

          await usernameInput.fill(cred.username);
          await passwordInput.fill(cred.password);

          const submitBtn = await findFirstVisibleInput(page, SUBMIT_SELECTORS);
          if (submitBtn) {
            await Promise.all([
              page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined),
              submitBtn.click(),
            ]);
          } else {
            await passwordInput.press('Enter');
            await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
          }

          // Wait briefly for SPA error banner / verification redirect / post-login DOM change
          await page.waitForTimeout(350);

          const bodyAfter = await page
            .locator('body')
            .innerText()
            .catch(() => '');
          if (INVALID_CREDENTIALS_RE.test(bodyAfter)) {
            this.deps.credentialsRepo.recordLoginOutcome(
              input.userId,
              cred.siteKey,
              'invalid_credentials',
            );
            await this.deps.auditLogger.log({
              actor: 'system',
              action: 'credential_login.invalid_credentials',
              target: cred.siteKey,
              payload: { userId: input.userId },
            });
            return {
              outcome: 'invalid_credentials',
              siteKey: cred.siteKey,
              domain: cred.domain,
              message: `Invalid credentials for ${cred.label}. Update your username or password in Settings -> Website Login Vault.`,
            };
          }

          const wallAfter = await detectSecurityWall(page);
          if (isVerificationWall(wallAfter.kind)) {
            this.deps.credentialsRepo.recordLoginOutcome(
              input.userId,
              cred.siteKey,
              'additional_verification_required',
            );
            await this.deps.auditLogger.log({
              actor: 'system',
              action: 'credential_login.verification_required',
              target: cred.siteKey,
              payload: { userId: input.userId, kind: wallAfter.kind },
            });
            return {
              outcome: 'additional_verification_required',
              siteKey: cred.siteKey,
              domain: cred.domain,
              verificationKind: wallAfter.kind,
              promptNumber: wallAfter.promptNumber ?? null,
              message:
                wallAfter.kind === 'google_approval' && wallAfter.promptNumber
                  ? `Google asked to verify sign-in for ${cred.label}: tap ${wallAfter.promptNumber} on your phone.`
                  : `Additional verification (${wallAfter.kind.toUpperCase()}) required on ${cred.label}. Pausing so you can verify manually.`,
            };
          }

          const passwordStillVisible = (await page.locator('input[type="password"]').count()) > 0 &&
            (await page
              .locator('input[type="password"]')
              .first()
              .isVisible()
              .catch(() => false));
          if (passwordStillVisible) {
            this.deps.credentialsRepo.recordLoginOutcome(input.userId, cred.siteKey, 'login_failed');
            await this.deps.auditLogger.log({
              actor: 'system',
              action: 'credential_login.failed',
              target: cred.siteKey,
              payload: { userId: input.userId, reason: 'Password form still present after submit' },
            });
            return {
              outcome: 'login_failed',
              siteKey: cred.siteKey,
              domain: cred.domain,
              message: `Login to ${cred.label} did not complete (login form remained on page).`,
            };
          }

          this.deps.credentialsRepo.recordLoginOutcome(
            input.userId,
            cred.siteKey,
            'login_successful',
          );
          await this.deps.auditLogger.log({
            actor: 'system',
            action: 'credential_login.success',
            target: cred.siteKey,
            payload: { userId: input.userId },
          });
          return {
            outcome: 'login_successful',
            siteKey: cred.siteKey,
            domain: cred.domain,
            message: `Login successful for ${cred.label}.`,
          };
        } catch (err) {
          const safeMsg = redactSecrets(
            err instanceof Error ? err.message : String(err),
            [cred.username, cred.password ?? ''],
          );
          this.deps.credentialsRepo.recordLoginOutcome(input.userId, cred.siteKey, 'login_failed');
          await this.deps.auditLogger.log({
            actor: 'system',
            action: 'credential_login.error',
            target: cred.siteKey,
            payload: { userId: input.userId, error: safeMsg },
          });
          return {
            outcome: 'login_failed',
            siteKey: cred.siteKey,
            domain: cred.domain,
            message: `Login failed for ${cred.label}: ${safeMsg}`,
          };
        }
      },
    );
  }

  /**
   * Generic 5-step Universal Login Strategy Ladder (S1 -> S5) working on ANY company
   * career portal or job apply URL with zero per-site configuration required.
   */
  async ensurePortalSession(input: {
    userId: string;
    portalUrl: string;
    headless?: boolean;
    mockGoogleOrigin?: string;
    trustProfile?: TrustProfile;
    allowAccountCreation?: boolean;
  }): Promise<SiteLoginResult> {
    let portalHost = '';
    try {
      this.deps.policyGuard.assertAllowedPortalOrAtsUrl(input.portalUrl, input.portalUrl);
      portalHost = new URL(input.portalUrl).hostname.toLowerCase().replace(/^www\./, '');
    } catch (err) {
      return {
        outcome: 'domain_rejected',
        siteKey: portalHost || 'unknown',
        domain: portalHost || 'unknown',
        message: err instanceof Error ? err.message : 'Portal URL failed allowlist validation.',
      };
    }

    if (this.deps.shouldAbort?.()) {
      return {
        outcome: 'login_failed',
        siteKey: portalHost,
        domain: portalHost,
        message: 'Login paused/stopped because kill switch is active.',
      };
    }

    const existing = this.inFlightPortals.get(portalHost);
    if (existing) return existing;

    const dayKey = `${portalHost}:${new Date().toISOString().slice(0, 10)}`;
    const maxDaily = this.deps.maxDailyAttemptsPerSite ?? 25;
    const usedToday = this.dailyAttemptCounts.get(dayKey) ?? 0;
    if (usedToday >= maxDaily) {
      return {
        outcome: 'login_failed',
        siteKey: portalHost,
        domain: portalHost,
        message: `Daily login attempt limit (${maxDaily}) reached for ${portalHost}.`,
      };
    }
    this.dailyAttemptCounts.set(dayKey, usedToday + 1);

    const run = this.deps.browserManager
      .withPersistentPage(
        { headless: input.headless },
        async (page, context) => {
          await page.goto(input.portalUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
          return this.ensurePortalSessionOnPage(page, context, input);
        },
      )
      .finally(() => {
        this.inFlightPortals.delete(portalHost);
      });

    this.inFlightPortals.set(portalHost, run);
    return run;
  }

  async ensurePortalSessionOnPage(
    page: Page,
    context: BrowserContext,
    input: {
      userId: string;
      portalUrl: string;
      mockGoogleOrigin?: string;
      trustProfile?: TrustProfile;
      allowAccountCreation?: boolean;
    },
  ): Promise<SiteLoginResult> {
    const portalHost = new URL(input.portalUrl).hostname.toLowerCase().replace(/^www\./, '');

    if (this.deps.shouldAbort?.()) {
      return {
        outcome: 'login_failed',
        siteKey: portalHost,
        domain: portalHost,
        message: 'Login aborted immediately because kill switch is active.',
      };
    }

    await this.deps.auditLogger.log({
      actor: 'system',
      action: 'login_ladder.start',
      target: portalHost,
      payload: { userId: input.userId },
    });

    const bodyStart = await page.locator('body').innerText().catch(() => '');
    if (/account\s+locked|temporarily\s+blocked|too\s+many\s+failed\s+attempts|suspended/i.test(bodyStart)) {
      return {
        outcome: 'additional_verification_required',
        siteKey: portalHost,
        domain: portalHost,
        verificationKind: 'login',
        message: `Portal "${portalHost}" shows a lockout or restriction notice — stopping for manual check.`,
      };
    }

    // S1: Existing session check (reliable DOM markers / auth cookies, not URL alone)
    if (await hasReliableLoggedInState(page, context)) {
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'login_ladder.s1_reused',
        target: portalHost,
      });
      return {
        outcome: 'login_successful',
        siteKey: portalHost,
        domain: portalHost,
        message: `Already signed in on ${portalHost}.`,
      };
    }

    // S2: Sign in with Google (redirect, popup, or GIS iframe)
    if (this.deps.googleWorker) {
      const gisFrame = findGisIframe(page, input.mockGoogleOrigin);
      if (gisFrame) {
        const res = await this.deps.googleWorker.signInOnGooglePage(page, context, {
          portalHost,
          userId: input.userId,
          mockGoogleOrigin: input.mockGoogleOrigin,
          frame: gisFrame,
        });
        return res;
      }

      const googleBtn = await findFirstVisibleInput(page, GOOGLE_SSO_TRIGGER_SELECTORS);
      if (googleBtn) {
        const popupPromise = context.waitForEvent('page', { timeout: 2_500 }).catch(() => null);
        await Promise.all([
          page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
          googleBtn.click(),
        ]);
        const popupPage = await popupPromise;
        const activeGooglePage = popupPage ?? page;
        if (popupPage) {
          await popupPage.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined);
        }
        const s2Res = await this.deps.googleWorker.signInOnGooglePage(activeGooglePage, context, {
          portalHost,
          userId: input.userId,
          mockGoogleOrigin: input.mockGoogleOrigin,
        });
        if (popupPage && !popupPage.isClosed()) {
          await popupPage.close().catch(() => undefined);
        }
        return s2Res;
      }
    }

    // S3: Saved site login in "Other site logins (advanced)"
    const saved = this.checkCredentials(input.userId, input.portalUrl);
    if (saved && saved.siteKey !== GOOGLE_ACCOUNT_SITE_KEY) {
      return this.loginOnPage(page, { userId: input.userId, siteOrUrl: saved.id });
    }

    // S4: Account creation when portal offers registration and trust profile / approval permits
    const signupBtn = await findFirstVisibleInput(page, SIGNUP_TRIGGER_SELECTORS);
    if (signupBtn && this.deps.credentialsRepo.getGoogleAccountSummary(input.userId)?.saved) {
      const autoSignupAllowed =
        input.allowAccountCreation ||
        (input.trustProfile && input.trustProfile !== 'guarded');
      if (!autoSignupAllowed) {
        return {
          outcome: 'additional_verification_required',
          siteKey: portalHost,
          domain: portalHost,
          verificationKind: 'login',
          message: `Portal "${portalHost}" requires account creation under Guarded mode. Approve creating a portal login or sign in manually.`,
        };
      }

      await signupBtn.click().catch(() => undefined);
      await page.waitForTimeout(200);
      const pwInput = await findFirstVisibleInput(page, ['input[type="password"]']);
      const emailInput = await findFirstVisibleInput(page, USERNAME_SELECTORS);
      if (pwInput && emailInput) {
        const createdPw = `Jp!${crypto.randomBytes(12).toString('base64url')}9`;
        const ownerEmail = await this.deps.credentialsRepo.withDecryptedGoogleAccount(
          input.userId,
          async (g) => g.username,
        );
        await emailInput.fill(ownerEmail);
        await pwInput.fill(createdPw);
        const submitBtn = await findFirstVisibleInput(page, SUBMIT_SELECTORS);
        if (submitBtn) {
          await Promise.all([
            page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
            submitBtn.click(),
          ]);
        }
        await page.waitForTimeout(300);

        const wallAfterSignup = await detectSecurityWall(page);
        if (wallAfterSignup.kind === 'otp' && this.deps.gmailOtpReader) {
          const emailVerif = await this.deps.gmailOtpReader(portalHost).catch(() => null);
          if (emailVerif?.code) {
            const otpField = await findFirstVisibleInput(page, OTP_SELECTORS);
            if (otpField) {
              await otpField.fill(emailVerif.code);
              const sub2 = await findFirstVisibleInput(page, SUBMIT_SELECTORS);
              if (sub2) await sub2.click();
              await page.waitForTimeout(300);
            }
          }
        }

        this.deps.credentialsRepo.saveCredential(input.userId, {
          siteKey: portalHost.replace(/[^a-z0-9]+/g, '-').slice(0, 48),
          label: portalHost,
          domain: portalHost,
          allowedDomains: [portalHost],
          loginUrl: page.url() || input.portalUrl,
          username: ownerEmail,
          password: createdPw,
          authType: 'password',
        });
        await this.deps.auditLogger.log({
          actor: 'system',
          action: 'login_ladder.s4_account_created',
          target: portalHost,
        });
        return {
          outcome: 'account_created',
          siteKey: portalHost,
          domain: portalHost,
          message: `Created portal account on ${portalHost} and saved encrypted credentials.`,
        };
      }
    }

    // S5: Fall back cleanly to human takeover
    const wall = await detectSecurityWall(page);
    return {
      outcome: 'additional_verification_required',
      siteKey: portalHost,
      domain: portalHost,
      verificationKind: wall.kind === 'none' ? 'login' : wall.kind,
      promptNumber: wall.promptNumber ?? null,
      message: `Manual sign-in required on ${portalHost}. Opening JobPilot dedicated browser window for takeover.`,
    };
  }
}

export const UniversalLoginBroker = WebsiteLoginBroker;
