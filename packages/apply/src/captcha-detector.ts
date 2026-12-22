import type { Page } from 'playwright';

export type SecurityWallKind =
  | 'none'
  | 'captcha'
  | 'otp'
  | 'mfa'
  | 'passkey'
  | 'google_approval'
  | 'consent_scope'
  | 'browser_blocked'
  | 'recovery'
  | 'login';

export interface SecurityWallCheck {
  kind: SecurityWallKind;
  detail?: string;
  promptNumber?: string | null;
  hasGoogleOAuthOption?: boolean;
  hasPasswordForm?: boolean;
}

/**
 * Extracts the 1-3 digit Google Prompt verification number (e.g. "Tap 47 on your phone")
 * from page text without exposing any credentials or cookies.
 */
export function extractGooglePromptNumberFromText(bodyText: string): string | null {
  if (!bodyText) return null;
  const patterns: RegExp[] = [
    /tap\s+(?:the\s+number\s+|number\s+|yes,\s+it['’]?s\s+me.*?)?(\d{1,3})\s+on\s+your/i,
    /open\s+(?:the\s+gmail\s+app|your\s+phone)[^.\n]{0,80}?\btap\s+(\d{1,3})\b/i,
    /(?:choose|press|select|tap)\s+(?:the\s+number\s+|number\s+)?(\d{1,3})\b/i,
  ];
  for (const re of patterns) {
    const m = bodyText.match(re);
    if (m?.[1]) return m[1];
  }
  const lines = bodyText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const promptIdx = lines.findIndex((l) =>
    /tap yes on your phone|check your phone|google prompt|open the gmail app|verify it['’]?s you|confirm it['’]?s you|2-step verification/i.test(
      l,
    ),
  );
  if (promptIdx >= 0) {
    const start = Math.max(0, promptIdx - 2);
    const end = Math.min(lines.length - 1, promptIdx + 4);
    for (let i = start; i <= end; i += 1) {
      const m = lines[i]!.match(/^(\d{1,3})$/);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}

export async function extractGooglePromptNumber(
  bodyText: string,
  page?: Page,
): Promise<string | null> {
  if (page) {
    const promptSelectors = [
      '[data-challengetype] samp',
      '[data-challengetype] kbd',
      '[data-challengetype] strong',
      '[data-challenge-id] strong',
      '.x608Vd',
    ];
    for (const sel of promptSelectors) {
      const loc = page.locator(sel);
      const count = await loc.count().catch(() => 0);
      for (let i = 0; i < count; i += 1) {
        const txt = (await loc.nth(i).innerText().catch(() => '')).trim();
        if (/^\d{1,3}$/.test(txt)) {
          return txt;
        }
      }
    }
  }
  return extractGooglePromptNumberFromText(bodyText);
}

export interface GoogleConsentCheck {
  isConsentScreen: boolean;
  basicIdentityOnly: boolean;
  requestedScopes: string[];
  blockedScopes: string[];
}

const BASIC_IDENTITY_SCOPE_RE =
  /\b(name|email\s*address|profile\s*picture|language\s*preference|personal\s*info|openid|profile|basic\s*profile|email)\b/i;

const SENSITIVE_SCOPE_RE =
  /\b(gmail|mail|read,\s*compose|send\s*email|google\s*drive|drive\s*files|calendar|contacts|photos|youtube|sheets|docs|slides|tasks|admin|billing|cloud|permanently\s*delete|manage\s*your)\b/i;

/**
 * Inspects a Google OAuth consent screen's text to verify whether ONLY basic sign-in identity
 * scopes (name, email, profile picture) are requested. Any sensitive scope blocks auto-continue.
 */
export function inspectGoogleConsentScopes(bodyText: string): GoogleConsentCheck {
  const lower = bodyText.toLowerCase();
  const isConsentScreen =
    /wants to access your google account|by continuing, google will share|sign in with google/i.test(
      bodyText,
    ) && /continue|allow|cancel|share your|see and download|read, compose/i.test(lower);

  if (!isConsentScreen) {
    return {
      isConsentScreen: false,
      basicIdentityOnly: false,
      requestedScopes: [],
      blockedScopes: [],
    };
  }

  const lines = bodyText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 4 && l.length < 220);

  const requestedScopes: string[] = [];
  const blockedScopes: string[] = [];

  for (const line of lines) {
    if (SENSITIVE_SCOPE_RE.test(line)) {
      requestedScopes.push(line);
      blockedScopes.push(line);
    } else if (BASIC_IDENTITY_SCOPE_RE.test(line) && !/wants to access your/i.test(line)) {
      requestedScopes.push(line);
    }
  }

  return {
    isConsentScreen: true,
    basicIdentityOnly: blockedScopes.length === 0,
    requestedScopes: Array.from(new Set(requestedScopes)),
    blockedScopes: Array.from(new Set(blockedScopes)),
  };
}

export function detectGoogleSecurityChallenge(
  bodyText: string,
  currentUrl: string,
): SecurityWallCheck & { otpChannel?: 'email' | 'sms_or_app' } {
  if (
    /this browser or app may not be secure|try using a different browser|couldn['’]?t sign you in/i.test(
      bodyText,
    )
  ) {
    return {
      kind: 'browser_blocked',
      detail: 'Google blocked sign-in ("browser or app may not be secure") — opening manual takeover.',
    };
  }

  if (/verify you are human|complete the captcha|i am not a robot/i.test(bodyText)) {
    return { kind: 'captcha', detail: 'Google presented a CAPTCHA check.' };
  }

  if (
    /use your passkey|sign in with a passkey|insert your security key|touch id|verify with webauthn/i.test(
      bodyText,
    )
  ) {
    return { kind: 'passkey', detail: 'Google requested passkey/security key verification.' };
  }

  if (
    /tap\s+(?:the\s+number\s+|yes\s+)?\d{0,3}\s*on your phone|check your phone|google prompt|open the gmail app on your phone/i.test(
      bodyText,
    )
  ) {
    const promptNumber = extractGooglePromptNumberFromText(bodyText);
    return {
      kind: 'google_approval',
      promptNumber,
      detail: promptNumber
        ? `Google is asking you to confirm a sign-in. Tap ${promptNumber} on your phone.`
        : 'Google requested phone prompt approval.',
    };
  }

  if (/recovery email|forgot password|account recovery|confirm it['’]?s you.*another way/i.test(bodyText)) {
    return {
      kind: 'recovery',
      detail: 'Google requested account recovery verification — handing off to human takeover.',
    };
  }

  if (/verification code|6-digit code|2-step verification|enter code|authenticator app|sent.*code/i.test(bodyText)) {
    const isEmail = /sent.*email|check your email|recovery email|gmail/i.test(bodyText);
    return {
      kind: 'otp',
      otpChannel: isEmail ? 'email' : 'sms_or_app',
      detail: isEmail
        ? 'Google sent an email verification code.'
        : 'Google sent a code. Reply with it.',
    };
  }

  if (currentUrl.includes('accounts.google.com') && /verify it['’]?s you/i.test(bodyText)) {
    return {
      kind: 'recovery',
      detail: 'Google displayed "Verify it\'s you" — handing off to human takeover.',
    };
  }

  return { kind: 'none' };
}

export async function detectSecurityWall(page: Page): Promise<SecurityWallCheck> {
  const captchaSelectors = [
    'iframe[src*="recaptcha"]',
    'iframe[src*="hcaptcha"]',
    'iframe[src*="challenges.cloudflare.com"]',
    '.g-recaptcha',
    '.h-captcha',
    '[data-sitekey]',
  ];

  for (const sel of captchaSelectors) {
    const loc = page.locator(sel);
    const count = await loc.count();
    for (let i = 0; i < count; i++) {
      const el = loc.nth(i);
      const visible = await el.isVisible().catch(() => false);
      const box = await el.boundingBox().catch(() => null);
      if (visible && box && box.width > 5 && box.height > 5) {
        return { kind: 'captcha', detail: `Detected visible CAPTCHA/anti-bot widget (${sel})` };
      }
    }
  }

  const bodyText = await page
    .locator('body')
    .innerText()
    .catch(() => '');

  if (/verify you are human|complete the captcha|i am not a robot/i.test(bodyText)) {
    return { kind: 'captcha', detail: 'Detected human-verification challenge text' };
  }

  const currentUrl = page.url().toLowerCase();
  if (
    /tap yes on your phone|check your phone|google prompt|open the gmail app on your phone|2-step verification/i.test(
      bodyText,
    ) ||
    (currentUrl.includes('accounts.google.com') &&
      /verify it['’]?s you|confirm it['’]?s you/i.test(bodyText))
  ) {
    const promptNumber = await extractGooglePromptNumber(bodyText, page);
    return {
      kind: 'google_approval',
      promptNumber,
      detail: promptNumber
        ? `Google requested 2-step prompt approval: tap ${promptNumber} on your phone`
        : 'Google requested 2-step approval on your phone/device',
    };
  }

  if (
    /use your passkey|sign in with a passkey|insert your security key|touch id|verify with webauthn/i.test(
      bodyText,
    )
  ) {
    return {
      kind: 'passkey',
      detail: 'Site requested Passkey / WebAuthn security key verification',
    };
  }

  const otpInput = page.locator(
    'input[name*="otp" i], input[name*="code" i], input[autocomplete="one-time-code"]',
  );
  if (
    (await otpInput.count()) > 0 &&
    /verification code|one-time|2fa|otp|enter.*code/i.test(bodyText)
  ) {
    return { kind: 'otp', detail: 'Site requested a one-time verification code (OTP)' };
  }

  if (
    /two-factor authentication|authenticator app|multi-factor|enter the 6-digit|mfa code/i.test(
      bodyText,
    )
  ) {
    return { kind: 'mfa', detail: 'Site requested multi-factor authentication (MFA)' };
  }

  const passwordCount = await page.locator('input[type="password"]').count();
  const googleSignInCount = await page
    .locator(
      'button:has-text("Google"), a:has-text("Sign in with Google"), a:has-text("Continue with Google"), [data-provider="google"]',
    )
    .count();
  const hasPasswordForm = passwordCount > 0;
  const hasGoogleOAuthOption = googleSignInCount > 0;

  if (hasPasswordForm && /sign in|log in|login|password/i.test(bodyText)) {
    return {
      kind: 'login',
      detail: 'Site requires sign-in',
      hasPasswordForm,
      hasGoogleOAuthOption,
    };
  }

  if (!hasPasswordForm && hasGoogleOAuthOption && /sign in|log in|continue with google/i.test(bodyText)) {
    return {
      kind: 'login',
      detail: 'Site offers Sign in with Google only',
      hasPasswordForm: false,
      hasGoogleOAuthOption: true,
    };
  }

  return { kind: 'none', hasPasswordForm, hasGoogleOAuthOption };
}
