import { PolicyViolationError } from '@jobpilot/shared';
import { type PolicyGuard } from '@jobpilot/core';
import { ListCollector, type SourceRunStats } from '../browser/list-collector.js';
import {
  canonicalizeUrl,
  cleanJobFieldText,
  computeDedupeHash,
  parseSourcePostedDate,
  validateJobForMessage,
} from '../normalize.js';
import { LINKEDIN_CONFIG } from '../sources/linkedin/config.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, pickRotatedKeyword, randomHumanDelayMs } from './browser-types.js';

/**
 * Optional LinkedIn Jobs-only module (OFF by default).
 * Strictly restricted to /jobs/* URLs via PolicyGuard + Pacer limits.
 */
export class LinkedInJobsSource implements JobSource {
  readonly id = LINKEDIN_CONFIG.id;
  readonly name = LINKEDIN_CONFIG.name;
  readonly allowedHosts = LINKEDIN_CONFIG.allowedHosts;
  private lastStats: SourceRunStats | null = null;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly isEnabled: () => boolean = () => false,
    private readonly scraper?: BrowserJobScraper,
  ) {}

  getLastRunStats(): SourceRunStats | null {
    return this.lastStats;
  }

  assertJobsOnlyUrl(rawUrl: string): URL {
    return this.policyGuard.assertAllowedJobUrl(rawUrl, this.id, this.allowedHosts);
  }

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.isEnabled() || !this.scraper) {
      this.lastStats = {
        siteId: this.id,
        pagesVisited: 0,
        scrollGestures: 0,
        cardsSeen: 0,
        newJobs: 0,
        duplicates: 0,
        browsingSeconds: 0,
        stopReason: 'daily_cap',
        error: !this.isEnabled() ? 'LinkedIn module is disabled (opt-in required)' : undefined,
      };
      return [];
    }

    const specificCity = (options.locations ?? []).find(
      (l) => !/^(remote|anywhere|worldwide|global|any)$/i.test(l.trim()),
    );
    const keyword = pickRotatedKeyword(
      options.keywords,
      'Software Engineer',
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
          collector.collect(page, LINKEDIN_CONFIG, {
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
              if (detailOpens >= 20) return false;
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

    // Legacy mock fallback for injected scrapeFirstPage stubs
    const url = LINKEDIN_CONFIG.buildPageUrl({
      keyword,
      location: specificCity,
      lookbackHours: options.lookbackHours,
      pageNum: 1,
    });
    this.assertJobsOnlyUrl(url);
    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: LINKEDIN_CONFIG.selectors.cardFallback ?? LINKEDIN_CONFIG.selectors.card,
      fallbackLinkSelector: 'a[href*="/jobs/view/"]',
      limit: 10,
      delayMs: randomHumanDelayMs(2500, 5000),
      scrollSteps: 3,
      scrollDelayMs: 800,
      headless: options.visible ? false : undefined,
    });

    const results: NormalizedJob[] = [];
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i]!;
      const cleanUrl = canonicalizeUrl(c.url);
      try {
        this.assertJobsOnlyUrl(cleanUrl);
      } catch (err) {
        if (cards.length === 1 && err instanceof PolicyViolationError) throw err;
        continue;
      }
      const cleanTitle = cleanJobFieldText(c.title, 'title');
      const cleanCompany = cleanJobFieldText(c.company, 'company');
      const cleanLoc = cleanJobFieldText(c.location, 'location') || 'See posting';
      const cleanDesc = cleanJobFieldText(c.snippet, 'snippet');
      const dateInfo = parseSourcePostedDate(c.snippet);
      const validity = validateJobForMessage({
        title: cleanTitle,
        company: cleanCompany,
        url: cleanUrl,
        postedAt: dateInfo.postedAt,
      });
      results.push({
        source: this.id,
        externalId: `li-${i}-${cleanUrl.slice(-20)}`,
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
        status: validity.valid ? 'new' : 'incomplete',
      });
    }
    this.lastStats = {
      siteId: this.id,
      pagesVisited: 1,
      scrollGestures: 3,
      cardsSeen: cards.length,
      newJobs: results.length,
      duplicates: 0,
      browsingSeconds: 3,
      stopReason: 'exhausted',
    };
    return results;
  }
}
