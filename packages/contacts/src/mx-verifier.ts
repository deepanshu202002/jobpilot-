import { resolveMx } from 'node:dns/promises';
import type { ContactMxStatus } from '@jobpilot/shared';

export type MxResolver = (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;

const EMAIL_SYNTAX_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmailSyntax(raw: string): boolean {
  const clean = normalizeEmail(raw);
  if (clean.length > 254) return false;
  return EMAIL_SYNTAX_REGEX.test(clean);
}

export function extractDomain(email: string): string {
  const parts = normalizeEmail(email).split('@');
  return parts[1] ?? '';
}

export async function verifyEmailMx(
  rawEmail: string,
  resolver: MxResolver = resolveMx,
  timeoutMs = 3_000,
): Promise<{
  email: string;
  verifiedMx: ContactMxStatus;
  mxHosts: string[];
  reason: string;
}> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmailSyntax(email)) {
    return {
      email,
      verifiedMx: 'invalid',
      mxHosts: [],
      reason: 'Invalid email address syntax.',
    };
  }

  const domain = extractDomain(email);
  try {
    const records = await Promise.race([
      resolver(domain),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('DNS MX lookup timed out')), timeoutMs),
      ),
    ]);
    const validHosts = records
      .map((r) => r.exchange?.trim())
      .filter((h): h is string => Boolean(h && h !== '.'));

    if (validHosts.length > 0) {
      return {
        email,
        verifiedMx: 'mx_valid',
        mxHosts: validHosts,
        reason: `Domain ${domain} has valid MX record(s): ${validHosts.slice(0, 2).join(', ')}.`,
      };
    }

    return {
      email,
      verifiedMx: 'invalid',
      mxHosts: [],
      reason: `Domain ${domain} returned no MX mail exchangers.`,
    };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      return {
        email,
        verifiedMx: 'invalid',
        mxHosts: [],
        reason: `DNS lookup found no MX records for ${domain} (${code}).`,
      };
    }
    return {
      email,
      verifiedMx: 'syntax_ok',
      mxHosts: [],
      reason: `Valid syntax; MX lookup inconclusive (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}
