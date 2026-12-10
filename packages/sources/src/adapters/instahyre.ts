import { type PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash, parseRelativePostedAt } from '../normalize.js';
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
      return {
        source: this.id,
        externalId: `instahyre-${idx}-${cleanUrl.slice(-24)}`,
        url: cleanUrl,
        company: c.company || 'Instahyre Employer',
        title: c.title,
        location: c.location || 'India',
        remote: /remote/i.test(c.location) || /remote/i.test(c.title),
        description: c.snippet,
        salaryText: null,
        postedAt: parseRelativePostedAt(c.snippet),
        dedupeHash: computeDedupeHash(
          c.company || 'Instahyre',
          c.title,
          c.location || 'India',
          cleanUrl,
        ),
      };
    });
  }
}
