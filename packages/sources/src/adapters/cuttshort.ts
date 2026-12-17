import { type PolicyGuard } from '@jobpilot/core';
import { ListCollector, type SourceRunStats } from '../browser/list-collector.js';
import { canonicalizeUrl, computeDedupeHash, parseRelativePostedAt } from '../normalize.js';
import { CUTTSHORT_CONFIG } from '../sources/cuttshort/config.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, pickRotatedKeyword, randomHumanDelayMs } from './browser-types.js';

export class CuttshortSource implements JobSource {
  readonly id = CUTTSHORT_CONFIG.id;
  readonly name = CUTTSHORT_CONFIG.name;
  readonly allowedHosts = CUTTSHORT_CONFIG.allowedHosts;
  private lastStats: SourceRunStats | null = null;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  getLastRunStats(): SourceRunStats | null {
    return this.lastStats;
  }

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.scraper) return [];
    const specificCity = (options.locations ?? []).find(
      (l) => !/^(remote|anywhere|worldwide|global|any)$/i.test(l.trim()),
    );
    const keyword = pickRotatedKeyword(
      options.keywords,
      'fullstack developer',
      this.id,
      options.settingsRepo,
    );

    if (this.scraper.withBrowserPage) {
      const collector = new ListCollector(this.policyGuard);
      let detailOpens = 0;
      const excluded = (options.excludedTitleKeywords ?? []).map((k) => k.toLowerCase());
      const res = await this.scraper.withBrowserPage(
        { headless: options.visible ? false : true, onLog: (m) => options.onLog?.('info', m) },
        (page) =>
          collector.collect(page, CUTTSHORT_CONFIG, {
            keyword,
            searchQuery: keyword,
            location: specificCity,
            lookbackHours: options.lookbackHours,
            yearsOfExperience: options.yearsOfExperience,
            targetSeniorities: options.targetSeniorities,
            slowModeMultiplier: options.slowModeMultiplier,
            activeHoursStart: options.activeHoursStart,
            activeHoursEnd: options.activeHoursEnd,
            settingsRepo: options.settingsRepo,
            policyGuard: this.policyGuard,
            shouldOpenDetail: (job) => {
              if (detailOpens >= 6) return false;
              const tl = job.title.toLowerCase();
              if (excluded.some((k) => k && tl.includes(k))) return false;
              if (/\b(staff|principal|director|vp|manager|lead|senior|sr\.)\b/i.test(tl))
                return false;
              detailOpens += 1;
              return true;
            },
            onNotifyUser: options.onNotifyUser,
            onLog: options.onLog,
          }),
      );
      this.lastStats = res.stats;
      return res.jobs;
    }

    const url = CUTTSHORT_CONFIG.buildPageUrl({
      keyword,
      location: specificCity,
      lookbackHours: options.lookbackHours,
      pageNum: 1,
    });
    this.policyGuard.assertAllowedJobUrl(url, this.id, this.allowedHosts);

    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: CUTTSHORT_CONFIG.selectors.card,
      fallbackLinkSelector: 'a[href*="/job/"]',
      limit: 20,
      delayMs: randomHumanDelayMs(),
      scrollSteps: 5,
      scrollDelayMs: 900,
      headless: options.visible ? false : undefined,
      onLog: (m) => options.onLog?.('info', `cuttshort: ${m}`),
    });

    const jobs = cards.map((c, idx) => {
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
        postedAt: parseRelativePostedAt(c.snippet),
        dedupeHash: computeDedupeHash(
          c.company || 'Cutshort',
          c.title,
          c.location || 'India',
          cleanUrl,
        ),
      };
    });
    this.lastStats = {
      siteId: this.id,
      pagesVisited: 1,
      scrollGestures: 5,
      cardsSeen: cards.length,
      newJobs: jobs.length,
      duplicates: 0,
      browsingSeconds: 5,
      stopReason: 'exhausted',
    };
    return jobs;
  }
}
