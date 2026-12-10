import type { SiteSelectors } from '../../browser/list-collector.js';

/** Verified against live job-boards.greenhouse.io/anthropic + generic career boards in Step 1. */
export const GENERIC_BOARD_SELECTORS: SiteSelectors = {
  card: 'tr.job-post, .opening, [class*="job-post"]',
  cardFallback: 'a[href*="/jobs/"], a[href*="/job/"], a[href*="/position"]',
  title: 'p.body--medium, a',
  company: '.company, [data-company]',
  companyFallback: 'td:nth-child(2)',
  location: 'p.body--metadata, .location, .loc',
  postedTime: 'time, [class*="date"]',
  link: 'a[href]',
  loadMoreButton:
    'button.pagination__link[aria-label*="Next"], button:has-text("Load more"), button:has-text("Show more")',
};
