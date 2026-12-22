import type { GmailClient, GmailMessage } from './gmail-client.js';

export interface VerificationCodeLookupOptions {
  activeTakeoverId: string;
  isTakeoverActive: (takeoverId: string) => boolean;
  expectedDomain: string;
  expectedSenderPattern?: RegExp;
  maxAgeMinutes?: number;
  maxMessages?: number;
}

export type VerificationCodeLookupResult =
  | {
      found: true;
      code?: string;
      verificationUrl?: string;
      senderDomain: string;
      receivedAt: string;
    }
  | {
      found: false;
      reason:
        | 'no_active_takeover'
        | 'gmail_not_configured'
        | 'invalid_domain'
        | 'no_matching_email';
    };

function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
}

function extractSenderEmailDomain(fromAddr: string): string | null {
  const bracketMatch = fromAddr.match(/<[^<>\s@]+@([a-z0-9.-]+)>/i);
  const directMatch = fromAddr.match(/([a-z0-9.-]+)\b/i);
  const emailMatch = fromAddr.match(/[a-z0-9._%+-]+@([a-z0-9.-]+)/i);
  const domain = bracketMatch?.[1] ?? emailMatch?.[1] ?? (fromAddr.includes('@') ? directMatch?.[1] : null);
  return domain ? normalizeDomain(domain) : null;
}

function domainMatchesExpected(senderDomain: string, expectedDomain: string): boolean {
  const cleanSender = normalizeDomain(senderDomain);
  const cleanExpected = normalizeDomain(expectedDomain);
  if (!cleanSender || !cleanExpected || !cleanExpected.includes('.')) return false;
  return cleanSender === cleanExpected || cleanSender.endsWith(`.${cleanExpected}`);
}

function extractOtpFromEmailText(subject: string, textBody: string): string | undefined {
  const combined = `${subject}\n${textBody}`;
  const explicitMatch = combined.match(
    /(?:otp|verification\s*code|one[-\s]*time\s*(?:password|code|pin)|security\s*code|login\s*code|passcode)\s*(?:is|:|-|#|to\s+verify)?\s*[:#-]?\s*(\d{4,8})\b/i,
  );
  if (explicitMatch?.[1]) return explicitMatch[1];
  const standaloneSix = combined.match(/^\s*(\d{4,8})\s*$/m);
  if (standaloneSix?.[1]) return standaloneSix[1];
  return undefined;
}

function extractVerificationUrlFromEmail(
  textBody: string,
  expectedDomain: string,
): string | undefined {
  const urls = textBody.match(/https?:\/\/[^\s<>)"']+/gi) ?? [];
  for (const rawUrl of urls) {
    try {
      const parsed = new URL(rawUrl);
      if (domainMatchesExpected(parsed.hostname, expectedDomain)) {
        if (/verify|confirm|auth|login|otp|token|magic/i.test(rawUrl)) {
          return rawUrl;
        }
      }
    } catch {
      // ignore invalid url
    }
  }
  return undefined;
}

/**
 * Narrow Gmail verification reader active ONLY during an open login/takeover flow.
 * Never returns email bodies, headers, subjects, or unrelated messages to callers or LLMs.
 */
export async function readVerificationCodeFromGmail(
  gmailClient: Pick<GmailClient, 'isConfigured' | 'fetchRecentMessages'>,
  opts: VerificationCodeLookupOptions,
): Promise<VerificationCodeLookupResult> {
  if (!opts.activeTakeoverId || !opts.isTakeoverActive(opts.activeTakeoverId)) {
    return { found: false, reason: 'no_active_takeover' };
  }

  const expectedDomain = normalizeDomain(opts.expectedDomain);
  if (!expectedDomain || !expectedDomain.includes('.')) {
    return { found: false, reason: 'invalid_domain' };
  }

  if (!gmailClient.isConfigured()) {
    return { found: false, reason: 'gmail_not_configured' };
  }

  const maxAgeMs = Math.max(1, opts.maxAgeMinutes ?? 10) * 60_000;
  const maxMessages = Math.max(1, Math.min(20, opts.maxMessages ?? 10));
  const nowMs = Date.now();

  let messages: GmailMessage[];
  try {
    messages = await gmailClient.fetchRecentMessages(maxMessages);
  } catch {
    return { found: false, reason: 'no_matching_email' };
  }

  const sorted = [...messages].sort(
    (a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt),
  );

  for (const msg of sorted) {
    const receivedMs = Date.parse(msg.receivedAt);
    if (!Number.isFinite(receivedMs) || nowMs - receivedMs > maxAgeMs) {
      continue;
    }

    const senderDomain = extractSenderEmailDomain(msg.fromAddr);
    if (!senderDomain || !domainMatchesExpected(senderDomain, expectedDomain)) {
      continue;
    }

    if (opts.expectedSenderPattern && !opts.expectedSenderPattern.test(msg.fromAddr)) {
      continue;
    }

    const bodyText = msg.textBody || msg.htmlBody.replace(/<[^>]+>/g, ' ');
    const code = extractOtpFromEmailText(msg.subject, bodyText);
    const verificationUrl = extractVerificationUrlFromEmail(bodyText, expectedDomain);
    if (code || verificationUrl) {
      return {
        found: true,
        ...(code ? { code } : {}),
        ...(verificationUrl ? { verificationUrl } : {}),
        senderDomain,
        receivedAt: msg.receivedAt,
      };
    }
  }

  return { found: false, reason: 'no_matching_email' };
}
