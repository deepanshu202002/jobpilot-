import {
  type CompanyContextFact,
  type CompanyRecord,
  type Contact,
  type Job,
  type ManualContactInput,
  ValidationError,
} from '@jobpilot/shared';
import type { AuditLogger, PolicyGuard } from '@jobpilot/core';
import type { ContactsRepository, ProfileRepository, SettingsRepository } from '@jobpilot/db';
import {
  DEFAULT_ELIGIBLE_CONTACT_TYPES,
  classifyDiscoveredContact,
  isContactTypeEligible,
} from './classifier.js';
import {
  type ExtractedLiteralContact,
  extractCompanyContextFacts,
  extractLiteralEmailsFromContent,
} from './extractor.js';
import { type FetchLike, GuardedContactFetcher } from './guarded-fetcher.js';
import {
  type MxResolver,
  extractDomain,
  isValidEmailSyntax,
  verifyEmailMx,
} from './mx-verifier.js';

const ATS_HOSTS = new Set([
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'jobs.lever.co',
  'jobs.ashbyhq.com',
]);

const AGGREGATOR_HOSTS = new Set([
  'linkedin.com',
  'www.linkedin.com',
  'naukri.com',
  'www.naukri.com',
  'indeed.com',
  'www.indeed.com',
  'remotive.com',
  'arbeitnow.com',
  'www.arbeitnow.com',
  'himalayas.app',
  'jobicy.com',
  'remoteok.com',
  'wellfound.com',
  'cutshort.io',
  'instahyre.com',
]);

function isAtsUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      ATS_HOSTS.has(host) ||
      host.endsWith('.greenhouse.io') ||
      host.endsWith('.lever.co') ||
      host.endsWith('.ashbyhq.com')
    );
  } catch {
    return false;
  }
}

function isAggregatorUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      AGGREGATOR_HOSTS.has(host) || Array.from(AGGREGATOR_HOSTS).some((h) => host.endsWith(`.${h}`))
    );
  } catch {
    return false;
  }
}

function extractOfficialOriginFromUrls(urls: readonly string[]): string | null {
  for (const raw of urls) {
    try {
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      if (isAtsUrl(raw) || isAggregatorUrl(raw)) continue;
      return u.origin;
    } catch {
      // ignore invalid URLs
    }
  }
  return null;
}

function extractCompanyLinksFromHtml(html: string, companyName: string): string[] {
  const urls: string[] = [];
  const regex = /href\s*=\s*["'](https?:\/\/[^"'#\s>]+)["']/gi;
  const slug = companyName.toLowerCase().replace(/[^a-z0-9]/g, '');
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    const raw = m[1]!;
    if (isAtsUrl(raw) || isAggregatorUrl(raw)) continue;
    try {
      const u = new URL(raw);
      const hostCompact = u.hostname.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (slug.length >= 3 && hostCompact.includes(slug)) {
        urls.push(u.origin);
      }
    } catch {
      // ignore
    }
  }
  return Array.from(new Set(urls));
}

export interface DiscoveryBlockedNotice {
  url: string;
  reason: string;
  message: string;
}

export interface ContactDiscoveryResult {
  company: CompanyRecord;
  contacts: Contact[];
  eligibleContacts: Contact[];
  confirmationRequiredContacts: Contact[];
  companyContext: CompanyContextFact[];
  blockedNotices: DiscoveryBlockedNotice[];
  fromCache: boolean;
  recommendation: 'select_contact' | 'confirm_sensitive' | 'apply_via_portal_or_manual';
  message: string;
}

export class ContactDiscoveryService {
  private readonly fetcher: GuardedContactFetcher;
  private readonly mxResolver?: MxResolver;
  private readonly ttlDays: number;

  constructor(
    private readonly deps: {
      contactsRepo: ContactsRepository;
      profileRepo: ProfileRepository;
      settingsRepo?: SettingsRepository;
      policyGuard: PolicyGuard;
      auditLogger?: AuditLogger;
      fetchFn?: FetchLike;
      mxResolver?: MxResolver;
      ttlDays?: number;
      domainCooldownMs?: number;
    },
  ) {
    this.fetcher = new GuardedContactFetcher(deps.policyGuard, {
      fetchFn: deps.fetchFn,
      domainCooldownMs: deps.domainCooldownMs,
    });
    this.mxResolver = deps.mxResolver;
    this.ttlDays = deps.ttlDays ?? 7;
  }

  private isCompanyBlocked(companyName: string): boolean {
    const blocked = this.deps.profileRepo.getProfile()?.preferences.blockedCompanies ?? [];
    const norm = companyName.trim().toLowerCase();
    return blocked.some((b) => b.trim().toLowerCase() === norm);
  }

  private buildResult(params: {
    company: CompanyRecord;
    contacts: Contact[];
    blockedNotices: DiscoveryBlockedNotice[];
    fromCache: boolean;
  }): ContactDiscoveryResult {
    const prefs = this.deps.profileRepo.getProfile()?.preferences;
    const eligibleTypes =
      prefs?.mailEligibleContactTypes && prefs.mailEligibleContactTypes.length > 0
        ? prefs.mailEligibleContactTypes
        : DEFAULT_ELIGIBLE_CONTACT_TYPES;

    const companyBlocked = this.isCompanyBlocked(params.company.name);
    const activeContacts = params.contacts.map((c) => {
      const sup = this.deps.contactsRepo.isEmailSuppressed(c.email);
      if (sup.suppressed || companyBlocked) {
        return { ...c, status: 'suppressed' as const };
      }
      return c;
    });

    const eligibleContacts = activeContacts.filter(
      (c) =>
        c.status !== 'suppressed' &&
        c.status !== 'invalid' &&
        c.verifiedMx !== 'invalid' &&
        isContactTypeEligible(c.type, eligibleTypes, false),
    );

    const confirmationRequiredContacts = activeContacts.filter(
      (c) =>
        c.status !== 'suppressed' &&
        c.status !== 'invalid' &&
        c.verifiedMx !== 'invalid' &&
        !isContactTypeEligible(c.type, eligibleTypes, false),
    );

    let recommendation: ContactDiscoveryResult['recommendation'];
    let message: string;
    if (companyBlocked) {
      recommendation = 'apply_via_portal_or_manual';
      message = `${params.company.name} is in your blocked companies list. Remove it from Settings to contact them.`;
    } else if (eligibleContacts.length > 0) {
      recommendation = 'select_contact';
      message = `Found ${eligibleContacts.length} eligible hiring contact(s) from official sources.`;
    } else if (confirmationRequiredContacts.length > 0) {
      recommendation = 'confirm_sensitive';
      message =
        'Only generic info or personal contact(s) were found. Confirm explicitly before drafting, or apply through the job portal / add a contact manually.';
    } else {
      recommendation = 'apply_via_portal_or_manual';
      message =
        'No eligible published contact email was found for this role. Apply through the job portal or add a contact manually.';
    }

    return {
      company: params.company,
      contacts: activeContacts,
      eligibleContacts,
      confirmationRequiredContacts,
      companyContext: params.company.contextFacts,
      blockedNotices: params.blockedNotices,
      fromCache: params.fromCache,
      recommendation,
      message,
    };
  }

  async discoverForJob(
    job: Job,
    options?: { forceRefresh?: boolean; skipNetwork?: boolean },
  ): Promise<ContactDiscoveryResult> {
    const existingCompany = this.deps.contactsRepo.getCompanyByName(job.company);
    const existingContacts = this.deps.contactsRepo.listContactsForJob(job.id, job.company);
    const nowIso = new Date().toISOString();

    if (
      !options?.forceRefresh &&
      existingCompany &&
      existingCompany.expiresAt > nowIso &&
      existingContacts.length > 0
    ) {
      return this.buildResult({
        company: existingCompany,
        contacts: existingContacts,
        blockedNotices: [],
        fromCache: true,
      });
    }

    const blockedNotices: DiscoveryBlockedNotice[] = [];
    const collectedCandidates: Array<
      ExtractedLiteralContact & { sourcePriority: 'job_posting' | 'company_site' | 'ats_page' }
    > = [];
    const companyFacts: CompanyContextFact[] = [...(existingCompany?.contextFacts ?? [])];

    // Priority 1: Literal emails & mailto links inside the job posting description
    const fromDescription = extractLiteralEmailsFromContent({
      text: job.description,
      html: job.description,
      sourceUrl: job.url,
    });
    for (const c of fromDescription) {
      collectedCandidates.push({ ...c, sourcePriority: 'job_posting' });
    }

    const candidateUrls = [job.url, ...(job.alternateLinks ?? []).map((a) => a.url)];
    let officialOrigin =
      (existingCompany?.domain ? `https://${existingCompany.domain}` : null) ??
      extractOfficialOriginFromUrls(candidateUrls);

    // Check configured careerUrls if any match the company
    const sourcesCfg = this.deps.settingsRepo?.get<{ careerUrls?: string[] }>('sources_config');
    const matchingCareerUrls = (sourcesCfg?.careerUrls ?? []).filter((u) => {
      const slug = job.company.toLowerCase().replace(/[^a-z0-9]/g, '');
      return (
        slug.length >= 3 &&
        u
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .includes(slug)
      );
    });
    if (!officialOrigin && matchingCareerUrls[0]) {
      officialOrigin = extractOfficialOriginFromUrls([matchingCareerUrls[0]]);
    }

    if (!options?.skipNetwork) {
      // Priority 3/1b: Fetch official ATS posting page or direct company posting page if present
      for (const targetUrl of candidateUrls.slice(0, 3)) {
        if (isAggregatorUrl(targetUrl)) continue;
        const page = await this.fetcher.fetchPage(targetUrl);
        if (!page.ok) {
          if (
            page.blockedReason === 'captcha' ||
            page.blockedReason === 'login_wall' ||
            page.blockedReason === 'rate_limit'
          ) {
            blockedNotices.push({
              url: page.url,
              reason: page.blockedReason,
              message: page.message,
            });
          }
          continue;
        }
        const priority = isAtsUrl(page.url) ? 'ats_page' : 'job_posting';
        for (const c of extractLiteralEmailsFromContent({
          html: page.html,
          text: page.text,
          sourceUrl: page.url,
        })) {
          collectedCandidates.push({ ...c, sourcePriority: priority });
        }
        if (!officialOrigin) {
          const linkedOrigins = extractCompanyLinksFromHtml(page.html, job.company);
          if (linkedOrigins[0]) officialOrigin = linkedOrigins[0];
        }
        if (priority === 'job_posting') {
          companyFacts.push(
            ...extractCompanyContextFacts({ text: page.text, sourceUrl: page.url, maxFacts: 3 }),
          );
        }
      }

      // Priority 2: Official company pages (/careers, /jobs, /about, /contact)
      if (officialOrigin) {
        const companyPages = [
          ...matchingCareerUrls,
          `${officialOrigin}/careers`,
          `${officialOrigin}/jobs`,
          `${officialOrigin}/about`,
          `${officialOrigin}/contact`,
        ];
        const uniquePages = Array.from(new Set(companyPages)).slice(0, 5);
        for (const pageUrl of uniquePages) {
          const page = await this.fetcher.fetchPage(pageUrl);
          if (!page.ok) {
            if (
              page.blockedReason === 'captcha' ||
              page.blockedReason === 'login_wall' ||
              page.blockedReason === 'rate_limit'
            ) {
              blockedNotices.push({
                url: page.url,
                reason: page.blockedReason,
                message: page.message,
              });
              // Respect rate limits / anti-bot stops across the rest of that origin
              break;
            }
            continue;
          }

          for (const c of extractLiteralEmailsFromContent({
            html: page.html,
            text: page.text,
            sourceUrl: page.url,
          })) {
            collectedCandidates.push({ ...c, sourcePriority: 'company_site' });
          }
          companyFacts.push(
            ...extractCompanyContextFacts({ text: page.text, sourceUrl: page.url, maxFacts: 3 }),
          );
        }
      }
    }

    // Deduplicate company facts by normalized text
    const dedupedFactsMap = new Map<string, CompanyContextFact>();
    for (const f of companyFacts) {
      const k = f.text.toLowerCase();
      if (!dedupedFactsMap.has(k)) dedupedFactsMap.set(k, f);
    }

    const domainHost = officialOrigin
      ? new URL(officialOrigin).hostname.replace(/^www\./, '')
      : null;
    const companyRecord = this.deps.contactsRepo.upsertCompany({
      name: job.company,
      domain: domainHost ?? existingCompany?.domain ?? null,
      careersUrl:
        matchingCareerUrls[0] ??
        (officialOrigin ? `${officialOrigin}/careers` : (existingCompany?.careersUrl ?? null)),
      contextFacts: Array.from(dedupedFactsMap.values()).slice(0, 12),
      ttlDays: this.ttlDays,
    });

    // Deduplicate extracted literal contacts preserving highest priority source
    const uniqueCandidates = new Map<
      string,
      ExtractedLiteralContact & { sourcePriority: 'job_posting' | 'company_site' | 'ats_page' }
    >();
    for (const c of collectedCandidates) {
      const email = c.email.trim().toLowerCase();
      if (!uniqueCandidates.has(email)) {
        uniqueCandidates.set(email, { ...c, email });
      }
    }

    for (const candidate of uniqueCandidates.values()) {
      const mx = await verifyEmailMx(candidate.email, this.mxResolver);
      const classified = classifyDiscoveredContact({
        email: candidate.email,
        companyName: job.company,
        knownCompanyDomain: companyRecord.domain,
        sourcePriority: candidate.sourcePriority,
        sourceSnippet: candidate.sourceSnippet,
        verifiedMx: mx.verifiedMx,
      });

      const sup = this.deps.contactsRepo.isEmailSuppressed(candidate.email);
      const finalStatus =
        sup.suppressed || this.isCompanyBlocked(job.company) ? 'suppressed' : classified.status;

      this.deps.contactsRepo.upsertContact({
        companyId: companyRecord.id,
        companyName: job.company,
        jobId: job.id,
        email: candidate.email,
        type: classified.type,
        sourceUrl: candidate.sourceUrl,
        sourceSnippet: candidate.sourceSnippet,
        verifiedMx: mx.verifiedMx,
        roleBased: classified.roleBased,
        domainMatch: classified.domainMatch,
        confidence: classified.confidence,
        confidenceScore: classified.confidenceScore,
        reason: `${classified.reason}; ${mx.reason}`,
        status: finalStatus,
        ttlDays: this.ttlDays,
      });
    }

    const storedContacts = this.deps.contactsRepo.listContactsForJob(job.id, job.company);

    await this.deps.auditLogger?.log({
      actor: 'agent',
      action: 'contacts.discover',
      target: job.id,
      payload: {
        company: job.company,
        discoveredCount: storedContacts.length,
        blockedNotices,
      },
    });

    return this.buildResult({
      company: companyRecord,
      contacts: storedContacts,
      blockedNotices,
      fromCache: false,
    });
  }

  async addManualContact(input: ManualContactInput): Promise<Contact> {
    const email = input.email.trim().toLowerCase();
    if (!isValidEmailSyntax(email)) {
      throw new ValidationError('Invalid email address');
    }

    const sup = this.deps.contactsRepo.isEmailSuppressed(email);
    if (sup.suppressed) {
      throw new ValidationError(
        `Cannot add suppressed address/domain (${sup.entry?.emailOrDomain}: ${sup.entry?.reason}).`,
      );
    }

    const mx = await verifyEmailMx(email, this.mxResolver);
    const company = this.deps.contactsRepo.upsertCompany({
      name: input.companyName,
      domain: extractDomain(email) || null,
      ttlDays: this.ttlDays,
    });

    const classified = classifyDiscoveredContact({
      email,
      companyName: input.companyName,
      knownCompanyDomain: company.domain,
      sourcePriority: 'manual',
      sourceSnippet: input.notes?.trim() || 'Manually added by user',
      verifiedMx: mx.verifiedMx,
      explicitType: input.type,
    });

    const saved = this.deps.contactsRepo.upsertContact({
      companyId: company.id,
      companyName: input.companyName,
      jobId: input.jobId ?? null,
      email,
      name: input.name?.trim() || null,
      roleTitle: input.roleTitle?.trim() || null,
      type: classified.type,
      sourceUrl: 'manual://user-entered',
      sourceSnippet: input.notes?.trim() || 'Added manually by user',
      verifiedMx: mx.verifiedMx,
      roleBased: classified.roleBased,
      domainMatch: classified.domainMatch,
      confidence: classified.confidence,
      confidenceScore: classified.confidenceScore,
      reason: `Manually added by user; ${classified.reason}; ${mx.reason}`,
      status: mx.verifiedMx === 'invalid' ? 'invalid' : 'active',
      ttlDays: this.ttlDays,
    });

    await this.deps.auditLogger?.log({
      actor: 'user',
      action: 'contacts.manual_add',
      target: saved.id,
      payload: { email, companyName: input.companyName, type: saved.type },
    });

    return saved;
  }
}
