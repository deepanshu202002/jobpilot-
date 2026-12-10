import type { SiteSelectors } from '../../browser/list-collector.js';

/** Verified against live Cutshort role listings in Step 1. */
export const CUTTSHORT_SELECTORS: SiteSelectors = {
  card: 'div:has(> div > h2 a[href*="/job/"])',
  cardFallback: '[data-job-id], .job-card',
  scrollContainer: '#unauthPageScrollableContainer',
  title: 'h2 a[href*="/job/"]',
  titleFallback: 'a[href*="/job/"]',
  company: 'a[href*="/company/"], [class*="company"]',
  location: '[class*="locat" i], [class*="city" i]',
  postedTime: '[class*="posted" i]',
  link: 'h2 a[href*="/job/"]',
  loadMoreButton: 'a[href*="page="]:has-text("Next"), button:has-text("Load more")',
};
