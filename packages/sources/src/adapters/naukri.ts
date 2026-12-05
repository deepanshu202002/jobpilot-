import { type PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, randomHumanDelayMs } from './browser-types.js';

export class NaukriSource implements JobSource {
  readonly id = 'naukri';
  readonly name = 'Naukri (Browser Profile)';
  readonly allowedHosts = ['www.naukri.com', 'naukri.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.scraper) return [];
    const keyword = (options.keywords[0] ?? 'software engineer').toLowerCase().replace(/\s+/g, '-');
    const url = `https://www.naukri.com/${encodeURIComponent(keyword)}-jobs`;
    this.policyGuard.assertAllowedUrl(url, this.allowedHosts);

    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: '.srp-jobtuple-wrapper, article.jobTuple',
      limit: 15,
      delayMs: randomHumanDelayMs(),
    });

    return cards.map((c, idx) => {
      const cleanUrl = canonicalizeUrl(c.url);
      return {
        source: this.id,
        externalId: `naukri-${idx}-${cleanUrl.slice(-24)}`,
        url: cleanUrl,
        company: c.company || 'Naukri Employer',
        title: c.title,
        location: c.location || 'India',
        remote: /remote/i.test(c.location) || /remote/i.test(c.title),
        description: c.snippet,
        salaryText: null,
        postedAt: new Date().toISOString(),
        dedupeHash: computeDedupeHash(
          c.company || 'Naukri',
          c.title,
          c.location || 'India',
          cleanUrl,
        ),
      };
    });
  }
}
