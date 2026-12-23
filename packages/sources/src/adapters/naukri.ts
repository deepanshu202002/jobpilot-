import { type PolicyGuard } from '@jobpilot/core';
import { ListCollector, type SourceRunStats } from '../browser/list-collector.js';
import {
  canonicalizeUrl,
  cleanJobFieldText,
  computeDedupeHash,
  parseSourcePostedDate,
  validateJobForMessage,
} from '../normalize.js';
import { NAUKRI_CONFIG } from '../sources/naukri/config.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';
import { type BrowserJobScraper, pickRotatedKeyword, randomHumanDelayMs } from './browser-types.js';

/**
 * Optional Naukri browser-profile module (OFF by default, opt-in required).
 */
export class NaukriSource implements JobSource {
  readonly id: string;
  readonly name: string;
  readonly allowedHosts = NAUKRI_CONFIG.allowedHosts;
  private lastStats: SourceRunStats | null = null;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly scraper?: BrowserJobScraper,
    private readonly isEnabled: () => boolean = () => false,
    accountSlot?: { id?: string; name?: string },
  ) {
    this.id = accountSlot?.id ?? NAUKRI_CONFIG.id;
    this.name = accountSlot?.name ?? NAUKRI_CONFIG.name;
  }

  getLastRunStats(): SourceRunStats | null {
    return this.lastStats;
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
        error: !this.isEnabled() ? 'Naukri module is disabled (opt-in required)' : undefined,
      };
      return [];
    }

    const specificCity = (options.locations ?? []).find(
      (l) => !/^(remote|anywhere|worldwide|global|any)$/i.test(l.trim()),
    );
    const keyword = pickRotatedKeyword(
      options.keywords,
      'software engineer',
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
          collector.collect(page, NAUKRI_CONFIG, {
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

    // Legacy mock fallback
    const url = NAUKRI_CONFIG.buildPageUrl({
      keyword,
      location: specificCity,
      lookbackHours: options.lookbackHours,
      pageNum: 1,
    });
    this.policyGuard.assertAllowedJobUrl(url, this.id, this.allowedHosts);
    const cards = await this.scraper.scrapeFirstPage({
      url,
      cardSelector: NAUKRI_CONFIG.selectors.card,
      fallbackLinkSelector: 'a[href*="job-listings"]',
      limit: 15,
      delayMs: randomHumanDelayMs(),
      scrollSteps: 4,
      scrollDelayMs: 900,
      headless: options.visible ? false : undefined,
    });

    const jobs = cards.map((c, idx) => {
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
        externalId: `naukri-${idx}-${cleanUrl.slice(-24)}`,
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
    this.lastStats = {
      siteId: this.id,
      pagesVisited: 1,
      scrollGestures: 4,
      cardsSeen: cards.length,
      newJobs: jobs.length,
      duplicates: 0,
      browsingSeconds: 4,
      stopReason: 'exhausted',
    };
    return jobs;
  }
}
