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

export class InstahyreSource implements JobSource {
  readonly id = 'instahyre';
  readonly name = 'Instahyre (Browser Profile)';
  readonly allowedHosts = ['www.instahyre.com', 'instahyre.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.scraper) return [];
    const keyword = encodeURIComponent(options.keywords[0] ?? 'software engineer');
    const url = `https://www.instahyre.com/search-jobs/?q=${keyword}`;
    this.policyGuard.assertAllowedUrl(url, this.allowedHosts);

    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: '.employer-block, .job-card, [ng-repeat*="job"], a[href*="/job-"]',
      fallbackLinkSelector: 'a[href*="/job-"]',
      limit: 15,
      delayMs: randomHumanDelayMs(),
      scrollSteps: 5,
      scrollDelayMs: 900,
      headless: options.visible ? false : undefined,
      onLog: (m) => options.onLog?.('info', `instahyre: ${m}`),
    });

    return cards.map((c, idx) => {
      const cleanUrl = canonicalizeUrl(c.url);
      const cleanTitle = cleanJobFieldText(c.title, 'title');
      const cleanCompany = cleanJobFieldText(c.company, 'company');
      const cleanLoc = cleanJobFieldText(c.location, 'location') || 'India';
      const cleanDesc = cleanJobFieldText(c.snippet, 'snippet');
      const dateInfo = parseSourcePostedDate(c.snippet);
      const validity = validateJobForMessage({
        title: cleanTitle,
        company: cleanCompany,
        url: cleanUrl,
        postedAt: dateInfo.postedAt,
      });
      return {
        source: this.id,
        externalId: `instahyre-${idx}-${cleanUrl.slice(-24)}`,
        url: cleanUrl,
        company: cleanCompany,
        title: cleanTitle,
        location: cleanLoc,
        remote: /remote/i.test(cleanLoc) || /remote/i.test(cleanTitle),
        description: cleanDesc,
        salaryText: null,
        postedAt: dateInfo.postedAt,
        sourcePostedText: dateInfo.sourcePostedText,
        dedupeHash: computeDedupeHash(cleanCompany, cleanTitle, cleanLoc, cleanUrl),
        status: validity.valid ? ('new' as const) : ('incomplete' as const),
      };
    });
  }
}
