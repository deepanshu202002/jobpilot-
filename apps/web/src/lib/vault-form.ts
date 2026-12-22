import type { SiteCredentialInput } from '@jobpilot/shared';

export const VAULT_SITE_PRESETS: Record<string, { label: string; domain: string }> = {
  naukri: { label: 'Naukri', domain: 'naukri.com' },
  linkedin: { label: 'LinkedIn', domain: 'linkedin.com' },
  instahyre: { label: 'Instahyre', domain: 'instahyre.com' },
  cuttshort: { label: 'Cutshort', domain: 'cutshort.io' },
  wellfound: { label: 'Wellfound', domain: 'wellfound.com' },
};

export function validateGoogleAccountForm(input: {
  email: string;
  password: string;
  editingExisting: boolean;
}): string | null {
  const email = input.email.trim();
  if (!email) {
    return 'Enter your Google email address.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Enter a valid Google email address.';
  }
  if (!input.password && !input.editingExisting) {
    return 'Enter your Google password to save it encrypted locally.';
  }
  return null;
}

export function validateAdvancedSiteForm(input: {
  preset: string;
  domain: string;
  loginUrl: string;
  username: string;
  password: string;
  editingExisting: boolean;
}): string | null {
  const domain = input.domain.trim();
  const cleanUrl = input.loginUrl.trim();
  if (!domain && !cleanUrl) {
    return 'Enter a website domain (or optional Login URL) for this portal.';
  }
  if (cleanUrl) {
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return 'Login URL must start with https:// or http://.';
      }
    } catch {
      return 'Login URL must be a valid https:// or http:// URL.';
    }
  }
  if (!input.username.trim()) {
    return 'Enter your email address or username for this portal.';
  }
  if (!input.password && !input.editingExisting) {
    return 'Enter the password for this portal.';
  }
  return null;
}

export function buildAdvancedSiteCredentialPayload(input: {
  preset: string;
  domain: string;
  label: string;
  siteKey: string;
  loginUrl: string;
  username: string;
  password: string;
}): SiteCredentialInput {
  let cleanDomain = input.domain.trim().toLowerCase().replace(/^www\./, '');
  const cleanUrl = input.loginUrl.trim();
  if (!cleanDomain && cleanUrl) {
    cleanDomain = new URL(cleanUrl).hostname.toLowerCase().replace(/^www\./, '');
  }
  const presetMeta = VAULT_SITE_PRESETS[input.preset];
  const derivedKey =
    input.siteKey.trim() ||
    (presetMeta ? input.preset : cleanDomain.replace(/[^a-z0-9]+/g, '-').slice(0, 48));
  const derivedLabel = input.label.trim() || presetMeta?.label || cleanDomain;

  return {
    siteKey: derivedKey,
    label: derivedLabel,
    domain: cleanDomain,
    allowedDomains: [cleanDomain],
    loginUrl: cleanUrl,
    username: input.username.trim(),
    ...(input.password ? { password: input.password } : {}),
    authType: 'password',
  };
}
