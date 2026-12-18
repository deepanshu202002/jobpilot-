import type { SiteSelectors } from '../../browser/list-collector.js';

/** Verified against live logged-in LinkedIn SDUI UI + legacy /jobs/search DOM in Step 1. */
export const LINKEDIN_SELECTORS: SiteSelectors = {
  card: '[componentkey^="job-card-component-ref-"]',
  cardFallback:
    '.jobs-search__results-list li, .scaffold-layout__list-container li, li[data-occludable-job-id], .job-card-container',
  idAttr: 'componentkey',
  idRegex: 'job-card-component-ref-(\\d+)',
  // Prefer the single visible aria-hidden title span on SDUI cards instead of concatenating
  // the paired visually-hidden accessibility span + badge icons inside <p>.
  title:
    'p:first-of-type span[aria-hidden="true"], .job-card-list__title span[aria-hidden="true"], .job-card-list__title, .job-card-container__link, a[href*="/jobs/view/"], strong',
  titleFallback: 'p:first-of-type',
  company:
    '.artdeco-entity-lockup__subtitle, .job-card-container__primary-description, .base-search-card__subtitle',
  location: '.job-card-container__metadata-wrapper li, .job-search-card__location',
  postedTime: 'time, [class*="posted" i]',
  link: 'a[href*="/jobs/view/"], a.job-card-container__link',
  loadMoreButton: 'button[aria-label="View next page"], button:has-text("Next")',
  detailDescription: '.jobs-description__content, .jobs-box__html-content, [class*="description"]',
};
