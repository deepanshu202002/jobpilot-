import { type PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash, parseRelativePostedAt } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, randomHumanDelayMs } from './browser-types.js';

export class WellfoundSource implements JobSource {
  readonly id = 'wellfound';
  readonly name = 'Wellfound (Browser Profile)';
  readonly allowedHosts = ['wellfound.com', 'www.wellfound.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.scraper) return [];
    const slug = (options.keywords[0] ?? 'software-engineer').toLowerCase().replace(/\s+/g, '-');
    const url = `https://wellfound.com/role/r/${encodeURIComponent(slug)}`;
    this.policyGuard.assertAllowedUrl(url, this.allowedHosts);

    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: '[data-test="JobSearchResult"], [data-test="StartupResult"], a[href*="/jobs/"]',
      fallbackLinkSelector: 'a[href*="/jobs/"]',
      limit: 15,
      delayMs: randomHumanDelayMs(),
      scrollSteps: 5,
      scrollDelayMs: 900,
      headless: options.visible ? false : undefined,
      onLog: (m) => options.onLog?.('info', `wellfound: ${m}`),
    });

    return cards.map((c, idx) => {
      const cleanUrl = canonicalizeUrl(c.url);
      return {
        source: this.id,
        externalId: `wellfound-${idx}-${cleanUrl.slice(-24)}`,
        url: cleanUrl,
        company: c.company || 'Wellfound Startup',
        title: c.title,
        location: c.location || 'Remote / Hybrid',
        remote: /remote/i.test(c.location) || /remote/i.test(c.title),
        description: c.snippet,
        salaryText: null,
        postedAt: parseRelativePostedAt(c.snippet),
        dedupeHash: computeDedupeHash(
          c.company || 'Wellfound',
          c.title,
          c.location || 'Remote',
          cleanUrl,
        ),
      };
    });
  }
}
