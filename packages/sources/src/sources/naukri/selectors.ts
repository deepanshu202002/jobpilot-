import type { SiteSelectors } from '../../browser/list-collector.js';

/** Verified against live Naukri SRP DOM in Step 1. */
export const NAUKRI_SELECTORS: SiteSelectors = {
  card: '.srp-jobtuple-wrapper',
  cardFallback: '.cust-job-tuple, article.jobTuple',
  idAttr: 'data-job-id',
  title: 'a.title',
  titleFallback: 'h2 a',
  company: 'a.comp-name',
  companyFallback: '.comp-name',
  location: '.locWdth',
  locationFallback: '.loc-wrap span[title], .loc',
  postedTime: '.job-post-day',
  link: 'a.title',
  detailDescription: '.styles_JDC__dang-inner-html__h0K4t, .job-desc, section.job-desc',
};
