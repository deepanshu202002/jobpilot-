import { type PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, randomHumanDelayMs } from './browser-types.js';

export class CuttshortSource implements JobSource {
  readonly id = 'cuttshort';
  readonly name = 'Cutshort (Browser Profile)';
  readonly allowedHosts = ['cutshort.io', 'www.cutshort.io'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.scraper) return [];
    const keyword = encodeURIComponent(options.keywords[0] ?? 'engineer');
    const url = `https://cutshort.io/jobs?q=${keyword}`;
    this.policyGuard.assertAllowedUrl(url, this.allowedHosts);

    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: '[data-job-id], .job-card',
      limit: 15,
      delayMs: randomHumanDelayMs(),
    });

    return cards.map((c, idx) => {
      const cleanUrl = canonicalizeUrl(c.url);
      return {
        source: this.id,
        externalId: `cuttshort-${idx}-${cleanUrl.slice(-24)}`,
        url: cleanUrl,
        company: c.company || 'Cutshort Employer',
        title: c.title,
        location: c.location || 'India',
        remote: /remote/i.test(c.location) || /remote/i.test(c.title),
        description: c.snippet,
        salaryText: null,
        postedAt: new Date().toISOString(),
        dedupeHash: computeDedupeHash(
          c.company || 'Cutshort',
          c.title,
          c.location || 'India',
          cleanUrl,
        ),
      };
    });
  }
}
