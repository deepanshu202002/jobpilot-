import type { Page } from 'playwright';

export type SecurityWallKind = 'none' | 'captcha' | 'otp' | 'login';

export interface SecurityWallCheck {
  kind: SecurityWallKind;
  detail?: string;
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
    const count = await page.locator(sel).count();
    if (count > 0) {
      return { kind: 'captcha', detail: `Detected CAPTCHA/anti-bot widget (${sel})` };
    }
  }

  const bodyText = await page
    .locator('body')
    .innerText()
    .catch(() => '');

  if (/verify you are human|complete the captcha|i am not a robot/i.test(bodyText)) {
    return { kind: 'captcha', detail: 'Detected human-verification challenge text' };
  }

  const otpInput = page.locator(
    'input[name*="otp" i], input[name*="code" i], input[autocomplete="one-time-code"]',
  );
  if ((await otpInput.count()) > 0 && /verification code|one-time|2fa|otp/i.test(bodyText)) {
    return { kind: 'otp', detail: 'Site requested a one-time verification code (OTP)' };
  }

  const passwordInput = page.locator('input[type="password"]');
  if ((await passwordInput.count()) > 0 && /sign in|log in/i.test(bodyText)) {
    return { kind: 'login', detail: 'Site requires manual sign-in in the browser profile' };
  }

  return { kind: 'none' };
}
