import type { BrowserContext, Frame, Page } from 'playwright';
import { type AuditLogger, redactSecrets } from '@jobpilot/core';
import type { CredentialsVaultRepository } from '@jobpilot/db';
import { GOOGLE_ACCOUNT_SITE_KEY, type GoogleSessionPolicy, type SiteLoginResult } from '@jobpilot/shared';
import {
  detectGoogleSecurityChallenge,
  inspectGoogleConsentScopes,
} from './captcha-detector.js';

export interface GoogleSignInWorkerDeps {
  credentialsRepo: CredentialsVaultRepository;
  auditLogger: AuditLogger;
  allowMockGoogleOriginForTests?: boolean;
  sessionPolicy?: () => GoogleSessionPolicy;
  shouldAbort?: () => boolean;
  gmailOtpReader?: (expectedDomain: string) => Promise<string | null>;
}

export interface GoogleOriginVerification {
  allowed: boolean;
  origin: string;
  reason?: string;
}

const GOOGLE_EMAIL_SELECTORS = [
  'input[type="email"]',
  'input[name="identifier"]',
  '#identifierId',
  'input[autocomplete="username"]',
];

const GOOGLE_NEXT_SELECTORS = [
  '#identifierNext button',
  '#passwordNext button',
  'button:has-text("Next")',
  'button:has-text("Continue")',
  'button[type="submit"]',
  'input[type="submit"]',
];

async function findVisible(target: Page | Frame, selectors: readonly string[]) {
  for (const sel of selectors) {
    const loc = target.locator(sel);
    const count = await loc.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const candidate = loc.nth(i);
      if (await candidate.isVisible().catch(() => false)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Backend-only Google Sign-In Worker. Never exposes credentials or cookies to LLMs or logs,
 * never runs stealth/evasion plugins, never takes screenshots on password/OTP screens,
 * and refuses typing on any URL other than exact `https://accounts.google.com`.
 */
export class GoogleSignInWorker {
  constructor(private readonly deps: GoogleSignInWorkerDeps) {}

  private isGoogleDashboardSignedInUrl(currentUrl: string, portalHost: string): boolean {
    if (portalHost.toLowerCase().replace(/^www\./, '') !== 'accounts.google.com') {
      return false;
    }
    try {
      const parsed = new URL(currentUrl);
      return (
        parsed.protocol === 'https:' &&
        parsed.hostname.toLowerCase() === 'myaccount.google.com'
      );
    } catch {
      return false;
    }
  }

  verifyGoogleOrigin(currentUrl: string, mockGoogleOrigin?: string): GoogleOriginVerification {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return { allowed: false, origin: '', reason: 'Invalid Google sign-in URL' };
    }

    if (
      this.deps.allowMockGoogleOriginForTests &&
      mockGoogleOrigin &&
      parsed.origin === new URL(mockGoogleOrigin).origin
    ) {
      return { allowed: true, origin: parsed.origin };
    }

    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'accounts.google.com') {
      return {
        allowed: false,
        origin: parsed.origin,
        reason: `Refused Google credential entry on unverified origin "${parsed.origin}" (expected exact https://accounts.google.com).`,
      };
    }

    return { allowed: true, origin: parsed.origin };
  }

  async clearGoogleCookiesFromContext(context: BrowserContext, mockGoogleOrigin?: string): Promise<void> {
    const cookies = await context.cookies().catch(() => []);
    const remaining = cookies.filter((c) => {
      const dom = c.domain.toLowerCase().replace(/^\./, '');
      const isGoogle = dom === 'google.com' || dom.endsWith('.google.com');
      const isMockGoogle =
        Boolean(this.deps.allowMockGoogleOriginForTests && mockGoogleOrigin) &&
        c.name.startsWith('G_AUTH');
      return !isGoogle && !isMockGoogle;
    });
    await context.clearCookies().catch(() => undefined);
    if (remaining.length > 0) {
      await context.addCookies(remaining).catch(() => undefined);
    }
  }

  async signInOnGooglePage(
    page: Page,
    context: BrowserContext,
    options: {
      portalHost: string;
      userId: string;
      mockGoogleOrigin?: string;
      frame?: Frame;
    },
  ): Promise<SiteLoginResult> {
    const target: Page | Frame = options.frame ?? page;

    if (this.deps.shouldAbort?.()) {
      return {
        outcome: 'login_failed',
        siteKey: GOOGLE_ACCOUNT_SITE_KEY,
        domain: 'accounts.google.com',
        message: 'Sign-in stopped immediately because kill switch / pause is active.',
      };
    }

    const checkMyAccountSignedIn = async (): Promise<SiteLoginResult | null> => {
      if (!this.isGoogleDashboardSignedInUrl(target.url(), options.portalHost)) {
        return null;
      }
      const hasPasswordField =
        (await target.locator('input[type="password"]').count().catch(() => 0)) > 0;
      if (hasPasswordField) {
        return null;
      }
      this.deps.credentialsRepo.recordLoginOutcome(
        options.userId,
        GOOGLE_ACCOUNT_SITE_KEY,
        'login_successful',
      );
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'google_signin.success',
        target: options.portalHost,
        payload: { redirectedTo: 'myaccount.google.com' },
      });
      return {
        outcome: 'login_successful',
        siteKey: GOOGLE_ACCOUNT_SITE_KEY,
        domain: 'accounts.google.com',
        message: 'Google account is signed in cleanly (verified via Google Account session).',
      };
    };

    const alreadySignedIn = await checkMyAccountSignedIn();
    if (alreadySignedIn) {
      return alreadySignedIn;
    }

    const originCheck = this.verifyGoogleOrigin(target.url(), options.mockGoogleOrigin);
    if (!originCheck.allowed) {
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'google_signin.origin_rejected',
        target: options.portalHost,
        payload: { actualOrigin: originCheck.origin },
      });
      return {
        outcome: 'domain_rejected',
        siteKey: GOOGLE_ACCOUNT_SITE_KEY,
        domain: 'accounts.google.com',
        message: originCheck.reason || 'Google sign-in origin mismatch.',
      };
    }

    const summary = this.deps.credentialsRepo.getSummary(options.userId, GOOGLE_ACCOUNT_SITE_KEY);
    if (!summary) {
      return {
        outcome: 'credentials_missing',
        siteKey: GOOGLE_ACCOUNT_SITE_KEY,
        domain: 'accounts.google.com',
        verificationKind: 'login',
        message:
          'No saved Google account found in Settings -> Google account. Add it or sign in manually in the browser window.',
      };
    }

    const res = await this.deps.credentialsRepo.withDecryptedGoogleAccount(
      options.userId,
      async (cred) => {
        try {
          for (let step = 0; step < 6; step += 1) {
            if (this.deps.shouldAbort?.()) {
              return {
                outcome: 'login_failed',
                siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                domain: 'accounts.google.com',
                message: 'Google sign-in aborted by kill switch.',
              } satisfies SiteLoginResult;
            }

            const currentUrl = target.url();
            const postLoginAccount = await checkMyAccountSignedIn();
            if (postLoginAccount) {
              return postLoginAccount satisfies SiteLoginResult;
            }
            // Exit loop cleanly once Google redirects back to target portal
            try {
              const curHost = new URL(currentUrl).hostname.toLowerCase().replace(/^www\./, '');
              const portalNorm = options.portalHost.toLowerCase().replace(/^www\./, '');
              const isGoogleOrigin = this.verifyGoogleOrigin(currentUrl, options.mockGoogleOrigin).allowed;
              if (!isGoogleOrigin && (curHost === portalNorm || curHost.endsWith(`.${portalNorm}`))) {
                return {
                  outcome: 'login_successful',
                  siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                  domain: options.portalHost,
                  message: `Signed in to ${options.portalHost} via Google.`,
                } satisfies SiteLoginResult;
              }
              if (!isGoogleOrigin) {
                return {
                  outcome: 'domain_rejected',
                  siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                  domain: options.portalHost,
                  message: `Blocked unexpected redirect to "${curHost}" during Google sign-in.`,
                } satisfies SiteLoginResult;
              }
            } catch {
              // ignore unparseable blank transient
            }

            const bodyText = await target.locator('body').innerText().catch(() => '');

            // Check blocking security challenges BEFORE typing anything
            const challenge = detectGoogleSecurityChallenge(bodyText, currentUrl);
            if (challenge.kind === 'browser_blocked') {
              this.deps.credentialsRepo.recordLoginOutcome(
                options.userId,
                GOOGLE_ACCOUNT_SITE_KEY,
                'browser_blocked',
              );
              await this.deps.auditLogger.log({
                actor: 'system',
                action: 'google_signin.browser_blocked',
                target: options.portalHost,
                payload: { step },
              });
              return {
                outcome: 'browser_blocked',
                siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                domain: 'accounts.google.com',
                verificationKind: 'browser_blocked',
                message:
                  'Google blocked automated sign-in ("browser or app may not be secure"). Open the dedicated Chrome takeover window to sign in once.',
              } satisfies SiteLoginResult;
            }

            if (challenge.kind === 'captcha' || challenge.kind === 'passkey' || challenge.kind === 'recovery') {
              this.deps.credentialsRepo.recordLoginOutcome(
                options.userId,
                GOOGLE_ACCOUNT_SITE_KEY,
                'additional_verification_required',
              );
              await this.deps.auditLogger.log({
                actor: 'system',
                action: 'google_signin.takeover_needed',
                target: options.portalHost,
                payload: { kind: challenge.kind },
              });
              return {
                outcome: 'additional_verification_required',
                siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                domain: 'accounts.google.com',
                verificationKind: challenge.kind,
                message: challenge.detail || 'Manual Google verification required.',
              } satisfies SiteLoginResult;
            }

            if (challenge.kind === 'google_approval') {
              this.deps.credentialsRepo.recordLoginOutcome(
                options.userId,
                GOOGLE_ACCOUNT_SITE_KEY,
                'additional_verification_required',
              );
              return {
                outcome: 'additional_verification_required',
                siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                domain: 'accounts.google.com',
                verificationKind: 'google_approval',
                promptNumber: challenge.promptNumber ?? null,
                message: challenge.promptNumber
                  ? `Google is asking you to confirm a sign-in. Tap ${challenge.promptNumber} on your phone.`
                  : 'Google is asking you to approve sign-in on your phone.',
              } satisfies SiteLoginResult;
            }

            if (challenge.kind === 'otp' || challenge.kind === 'mfa') {
              if (challenge.otpChannel === 'email' && this.deps.gmailOtpReader) {
                const emailCode = await this.deps.gmailOtpReader('google.com').catch(() => null);
                if (emailCode) {
                  const otpInput = await findVisible(target, [
                    'input[autocomplete="one-time-code"]',
                    'input[name*="Pin" i]',
                    'input[name*="code" i]',
                    'input[type="tel"]',
                  ]);
                  if (otpInput) {
                    await otpInput.fill(emailCode);
                    const nextBtn = await findVisible(target, GOOGLE_NEXT_SELECTORS);
                    if (nextBtn) {
                      await Promise.all([
                        page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
                        nextBtn.click(),
                      ]);
                    } else {
                      await otpInput.press('Enter');
                    }
                    await page.waitForTimeout(250);
                    continue;
                  }
                }
              }
              return {
                outcome: 'additional_verification_required',
                siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                domain: 'accounts.google.com',
                verificationKind: 'otp',
                message: 'Google sent a code. Reply with it.',
              } satisfies SiteLoginResult;
            }

            // Consent screen scope protection
            const consent = inspectGoogleConsentScopes(bodyText);
            if (consent.isConsentScreen) {
              if (!consent.basicIdentityOnly) {
                this.deps.credentialsRepo.recordLoginOutcome(
                  options.userId,
                  GOOGLE_ACCOUNT_SITE_KEY,
                  'consent_blocked',
                );
                await this.deps.auditLogger.log({
                  actor: 'system',
                  action: 'google_signin.consent_blocked',
                  target: options.portalHost,
                  payload: { blockedScopes: consent.blockedScopes },
                });
                return {
                  outcome: 'consent_blocked',
                  siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                  domain: 'accounts.google.com',
                  verificationKind: 'consent_scope',
                  requestedScopes: consent.blockedScopes,
                  message: `Stopped Google consent screen because "${options.portalHost}" requested extra permissions (${consent.blockedScopes.join('; ')}). Confirm or approve manually.`,
                } satisfies SiteLoginResult;
              }
              const allowBtn = await findVisible(target, [
                'button:has-text("Continue")',
                'button:has-text("Allow")',
                '#submit_approve_access',
              ]);
              if (allowBtn) {
                await Promise.all([
                  page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
                  allowBtn.click(),
                ]);
                await page.waitForTimeout(250);
                continue;
              }
            }

            // Account chooser screen (matches saved Google email across multiple accounts)
            const escapedEmail = cred.username.replace(/"/g, '\\"');
            const accountTile = await findVisible(target, [
              `[data-email="${escapedEmail}" i]`,
              `[data-identifier="${escapedEmail}" i]`,
              `button:has-text("${escapedEmail}")`,
              `div[role="link"]:has-text("${escapedEmail}")`,
              `li:has-text("${escapedEmail}")`,
            ]);
            if (accountTile) {
              await Promise.all([
                page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
                accountTile.click(),
              ]);
              await page.waitForTimeout(250);
              continue;
            }

            // Email input screen
            const emailInput = await findVisible(target, GOOGLE_EMAIL_SELECTORS);
            if (emailInput) {
              await emailInput.fill(cred.username);
              const nextBtn = await findVisible(target, GOOGLE_NEXT_SELECTORS);
              if (nextBtn) {
                await Promise.all([
                  page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
                  nextBtn.click(),
                ]);
              } else {
                await emailInput.press('Enter');
              }
              await page.waitForTimeout(250);
              continue;
            }

            // Password screen — strictly re-verify exact origin BEFORE touching input[type="password"]
            const pwInput = await findVisible(target, ['input[type="password"]']);
            if (pwInput) {
              const strictCheck = this.verifyGoogleOrigin(target.url(), options.mockGoogleOrigin);
              if (!strictCheck.allowed) {
                return {
                  outcome: 'domain_rejected',
                  siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                  domain: 'accounts.google.com',
                  message: strictCheck.reason || 'Origin mismatch on Google password input.',
                } satisfies SiteLoginResult;
              }
              if (!cred.password) {
                return {
                  outcome: 'credentials_missing',
                  siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                  domain: 'accounts.google.com',
                  message: 'No Google password stored in Settings.',
                } satisfies SiteLoginResult;
              }
              await pwInput.fill(cred.password);
              const nextBtn = await findVisible(target, GOOGLE_NEXT_SELECTORS);
              if (nextBtn) {
                await Promise.all([
                  page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => undefined),
                  nextBtn.click(),
                ]);
              } else {
                await pwInput.press('Enter');
              }
              await page.waitForTimeout(300);

              const afterPwText = await target.locator('body').innerText().catch(() => '');
              if (/wrong password|incorrect password|couldn['’]?t sign you in/i.test(afterPwText)) {
                this.deps.credentialsRepo.recordLoginOutcome(
                  options.userId,
                  GOOGLE_ACCOUNT_SITE_KEY,
                  'invalid_credentials',
                );
                return {
                  outcome: 'invalid_credentials',
                  siteKey: GOOGLE_ACCOUNT_SITE_KEY,
                  domain: 'accounts.google.com',
                  message: 'Stored Google password was rejected. Update it in Settings -> Google account.',
                } satisfies SiteLoginResult;
              }
              continue;
            }

            break;
          }

          return {
            outcome: 'login_failed',
            siteKey: GOOGLE_ACCOUNT_SITE_KEY,
            domain: 'accounts.google.com',
            message: 'Google sign-in did not complete within expected steps.',
          } satisfies SiteLoginResult;
        } catch (err) {
          const safeMsg = redactSecrets(err instanceof Error ? err.message : String(err), [
            cred.username,
            cred.password ?? '',
          ]);
          return {
            outcome: 'login_failed',
            siteKey: GOOGLE_ACCOUNT_SITE_KEY,
            domain: 'accounts.google.com',
            message: `Google sign-in error: ${safeMsg}`,
          } satisfies SiteLoginResult;
        }
      },
    );

    if (res.outcome === 'login_successful') {
      this.deps.credentialsRepo.recordLoginOutcome(
        options.userId,
        GOOGLE_ACCOUNT_SITE_KEY,
        'login_successful',
      );
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'google_signin.success',
        target: options.portalHost,
        payload: { policy: this.deps.sessionPolicy?.() ?? 'keep_session' },
      });
      if (this.deps.sessionPolicy?.() === 'sign_out_after_login') {
        await this.clearGoogleCookiesFromContext(context, options.mockGoogleOrigin);
      }
    }

    return res;
  }
}
