import { PolicyViolationError } from '@jobpilot/shared';
import { type PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, randomHumanDelayMs } from './browser-types.js';

/**
 * Optional LinkedIn Jobs-only adapter (OFF by default).
 * Strictly restricted to /jobs/* URLs, first results page only, no scrolling, tight cap.
 */
export class LinkedInJobsSource implements JobSource {
  readonly id = 'linkedin';
  readonly name = 'LinkedIn Jobs (Optional, Off by Default)';
  readonly allowedHosts = ['www.linkedin.com', 'linkedin.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly isEnabled: () => boolean,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  assertJobsOnlyUrl(rawUrl: string): URL {
    const parsed = this.policyGuard.assertAllowedUrl(rawUrl, this.allowedHosts);
    if (!parsed.pathname.startsWith('/jobs')) {
      throw new PolicyViolationError(
        `LinkedIn module is strictly restricted to /jobs/* URLs (blocked ${parsed.pathname})`,
      );
    }
    return parsed;
  }

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.isEnabled() || !this.scraper) return [];

    const query = encodeURIComponent(options.keywords[0] ?? 'Software Engineer');
    const url = `https://www.linkedin.com/jobs/search/?keywords=${query}&f_TPR=r86400`;
    this.assertJobsOnlyUrl(url);

    // First page only, no scrolling, tight cap of 10 jobs, human-like delay
    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: '.jobs-search__results-list li, .job-card-container',
      limit: 10,
      delayMs: randomHumanDelayMs(2500, 5000),
    });

    const results: NormalizedJob[] = [];
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i]!;
      const cleanUrl = canonicalizeUrl(c.url);
      this.assertJobsOnlyUrl(cleanUrl);
      results.push({
        source: this.id,
        externalId: `li-${i}-${cleanUrl.slice(-20)}`,
        url: cleanUrl,
        company: c.company || 'LinkedIn Employer',
        title: c.title,
        location: c.location || 'Unspecified',
        remote: /remote/i.test(c.location) || /remote/i.test(c.title),
        description: c.snippet,
        salaryText: null,
        postedAt: new Date().toISOString(),
        dedupeHash: computeDedupeHash(c.company || 'LinkedIn', c.title, c.location, cleanUrl),
      });
    }
    return results;
  }
}
