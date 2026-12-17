import type {
  ContactConfidenceLevel,
  ContactMxStatus,
  ContactStatus,
  ContactType,
} from '@jobpilot/shared';

const APPLICATION_INBOX_LOCALS = new Set([
  'jobs',
  'careers',
  'career',
  'hr',
  'recruitment',
  'recruiting',
  'recruit',
  'talent',
  'hiring',
  'apply',
  'applications',
  'people',
  'staffing',
  'internships',
]);

const GENERIC_INFO_LOCALS = new Set([
  'info',
  'contact',
  'hello',
  'hi',
  'team',
  'support',
  'press',
  'media',
  'admin',
  'office',
  'enquiries',
  'inquiries',
  'general',
  'mail',
]);

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
]);

const RECRUITER_CONTEXT_REGEX =
  /\b(recruit(?:er|ing|ment)|talent|hiring\s+manager|people\s+ops|hr\b|human\s+resources|sourcer|send\s+(?:your\s+)?(?:cv|resume)|apply\s+to)\b/i;

export const DEFAULT_ELIGIBLE_CONTACT_TYPES: readonly ContactType[] = [
  'application_inbox',
  'named_recruiter',
];

export function normalizeCompanySlug(companyName: string): string {
  return companyName
    .toLowerCase()
    .replace(
      /\b(inc|llc|ltd|corp|corporation|co|gmbh|pvt|private|limited|technologies|tech|labs|ai|hq)\.?\b/gi,
      '',
    )
    .replace(/[^a-z0-9]/g, '');
}

export function doesDomainMatchCompany(
  emailDomain: string,
  companyName: string,
  knownCompanyDomain?: string | null,
): boolean {
  const dom = emailDomain.trim().toLowerCase();
  if (!dom || FREE_WEBMAIL_DOMAINS.has(dom)) return false;

  if (knownCompanyDomain) {
    const known = knownCompanyDomain
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    if (dom === known || dom.endsWith(`.${known}`)) return true;
  }

  const slug = normalizeCompanySlug(companyName);
  const fullCompact = companyName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const domRoot = dom.split('.')[0]?.replace(/[^a-z0-9]/g, '') ?? '';
  if (!domRoot) return false;
  if (slug.length >= 3 && (domRoot.includes(slug) || slug.includes(domRoot))) return true;
  if (fullCompact.length >= 3 && (domRoot.includes(fullCompact) || fullCompact.includes(domRoot))) {
    return true;
  }
  return false;
}

export function classifyDiscoveredContact(params: {
  email: string;
  companyName: string;
  knownCompanyDomain?: string | null;
  sourcePriority: 'job_posting' | 'company_site' | 'ats_page' | 'manual';
  sourceSnippet: string;
  verifiedMx: ContactMxStatus;
  explicitType?: ContactType;
}): {
  type: ContactType;
  roleBased: boolean;
  domainMatch: boolean;
  confidence: ContactConfidenceLevel;
  confidenceScore: number;
  status: ContactStatus;
  reason: string;
} {
  const normalized = params.email.trim().toLowerCase();
  const [local = '', domain = ''] = normalized.split('@');
  const localNorm = local.split('+')[0] ?? local;
  const domainMatch = doesDomainMatchCompany(domain, params.companyName, params.knownCompanyDomain);
  const isFreeWebmail = FREE_WEBMAIL_DOMAINS.has(domain);

  let type: ContactType;
  let roleBased: boolean;

  if (params.explicitType) {
    type = params.explicitType;
    roleBased = type === 'application_inbox' || type === 'generic_info';
  } else if (APPLICATION_INBOX_LOCALS.has(localNorm)) {
    type = 'application_inbox';
    roleBased = true;
  } else if (GENERIC_INFO_LOCALS.has(localNorm)) {
    type = 'generic_info';
    roleBased = true;
  } else if (
    !isFreeWebmail &&
    (params.sourcePriority === 'job_posting' ||
      params.sourcePriority === 'ats_page' ||
      RECRUITER_CONTEXT_REGEX.test(params.sourceSnippet))
  ) {
    type = 'named_recruiter';
    roleBased = false;
  } else {
    type = 'personal';
    roleBased = false;
  }

  // Score calculation (0..1)
  let score = 0.35;
  if (params.sourcePriority === 'manual') score += 0.35;
  else if (params.sourcePriority === 'job_posting') score += 0.3;
  else if (params.sourcePriority === 'ats_page') score += 0.25;
  else score += 0.2;

  if (domainMatch) score += 0.2;
  if (params.verifiedMx === 'mx_valid') score += 0.15;
  else if (params.verifiedMx === 'invalid') score -= 0.4;

  if (type === 'application_inbox' || type === 'named_recruiter') score += 0.05;
  else if (type === 'generic_info') score -= 0.1;
  else score -= 0.2;

  score = Math.max(0.05, Math.min(0.99, Number(score.toFixed(2))));

  const confidence: ContactConfidenceLevel =
    params.verifiedMx === 'invalid'
      ? 'low'
      : score >= 0.75
        ? 'high'
        : score >= 0.5
          ? 'medium'
          : 'low';

  let status: ContactStatus;
  if (params.verifiedMx === 'invalid') {
    status = 'invalid';
  } else if (type === 'generic_info' || type === 'personal') {
    status = 'unconfirmed';
  } else {
    status = 'active';
  }

  const reasons: string[] = [];
  if (type === 'application_inbox') reasons.push('Role-based hiring/application inbox');
  else if (type === 'named_recruiter') reasons.push('Named recruiter listed with hiring context');
  else if (type === 'generic_info') {
    reasons.push('Generic info/contact inbox (requires explicit confirmation)');
  } else {
    reasons.push('Personal/unaffiliated address (requires explicit confirmation)');
  }

  if (domainMatch) reasons.push(`domain ${domain} matches ${params.companyName}`);
  else reasons.push(`domain ${domain} does not match ${params.companyName} directly`);

  if (params.verifiedMx === 'mx_valid') reasons.push('MX verified');
  else if (params.verifiedMx === 'invalid') reasons.push('MX invalid');
  else reasons.push('MX unverified');

  return {
    type,
    roleBased,
    domainMatch,
    confidence,
    confidenceScore: score,
    status,
    reason: reasons.join('; '),
  };
}

export function isContactTypeEligible(
  type: ContactType,
  eligibleTypes: readonly ContactType[] = DEFAULT_ELIGIBLE_CONTACT_TYPES,
  confirmedSensitiveContact = false,
): boolean {
  if (eligibleTypes.includes(type)) return true;
  if ((type === 'generic_info' || type === 'personal') && confirmedSensitiveContact) {
    return true;
  }
  return false;
}
