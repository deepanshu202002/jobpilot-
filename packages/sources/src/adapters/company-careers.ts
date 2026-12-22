import { type PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  cleanJobFieldText,
  computeDedupeHash,
  parseSourcePostedDate,
  validateJobForMessage,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, randomHumanDelayMs } from './browser-types.js';

function companyFromUrl(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\.|^careers\.|^jobs\./i, '');
    return host.split('.')[0] || 'Company';
  } catch {
    return 'Company';
  }
}

export class CompanyCareersSource implements JobSource {
  readonly id = 'company-careers';
  readonly name = 'Company Career Pages (Web Scroll)';
  readonly allowedHosts: readonly string[] = [];

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.scraper) return [];
    const careerUrls = options.config.careerUrls ?? [];
    if (careerUrls.length === 0) return [];

    const keywords = options.keywords.map((k) => k.toLowerCase()).filter(Boolean);
    const results: NormalizedJob[] = [];

    for (const rawUrl of careerUrls.slice(0, 10)) {
      const parsed = this.policyGuard.assertAllowedUrl(rawUrl);
      const defaultCompany = companyFromUrl(parsed.toString());

      const cards = await this.scraper.scrapeFirstPage({
        url: parsed.toString(),
        cardSelector:
          'a[href*="/job"], a[href*="/jobs/"], a[href*="/career"], a[href*="/position"], a[href*="/opening"], a[href*="/role"], [class*="job"] a[href], [class*="position"] a[href]',
        limit: 25,
        delayMs: randomHumanDelayMs(1500, 3000),
        scrollSteps: 4,
        scrollDelayMs: 700,
        headless: options.visible ? false : undefined,
      });

      const filtered = cards.filter((c) => {
        if (!c.title || c.title.length < 4 || /^careers?$/i.test(c.title.trim())) return false;
        if (keywords.length === 0) return true;
        const text = `${c.title} ${c.snippet}`.toLowerCase();
        return keywords.some((kw) => text.includes(kw));
      });

      const chosen = (
        filtered.length > 0 ? filtered : cards.filter((c) => c.title.length >= 4)
      ).slice(0, 15);

      for (let idx = 0; idx < chosen.length; idx++) {
        const c = chosen[idx]!;
        const cleanUrl = canonicalizeUrl(c.url);
        const company = cleanJobFieldText(c.company || defaultCompany, 'company');
        const cleanTitle = cleanJobFieldText(c.title, 'title');
        const cleanLoc = cleanJobFieldText(c.location, 'location') || 'See posting';
        const cleanDesc = cleanJobFieldText(c.snippet, 'snippet') || `${cleanTitle} at ${company}`;
        const dateInfo = parseSourcePostedDate(c.snippet);
        const validity = validateJobForMessage({
          title: cleanTitle,
          company,
          url: cleanUrl,
          postedAt: dateInfo.postedAt,
        });
        results.push({
          source: this.id,
          externalId: `career-${idx}-${cleanUrl.slice(-24)}`,
          url: cleanUrl,
          company,
          title: cleanTitle,
          location: cleanLoc,
          remote: /remote/i.test(`${cleanLoc} ${cleanTitle} ${cleanDesc}`),
          description: cleanDesc,
          salaryText: null,
          postedAt: dateInfo.postedAt,
          sourcePostedText: dateInfo.sourcePostedText,
          dedupeHash: computeDedupeHash(company, cleanTitle, cleanLoc, cleanUrl),
          status: validity.valid ? 'new' : 'incomplete',
        });
      }
    }

    return results;
  }
}
