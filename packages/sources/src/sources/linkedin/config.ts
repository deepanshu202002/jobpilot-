import type { PageUrlContext, SiteCollectorConfig } from '../../browser/list-collector.js';
import { LINKEDIN_SELECTORS } from './selectors.js';

const LINKEDIN_EXP_CODES: Record<string, string> = {
  intern: '1',
  entry: '2',
  junior: '3',
  mid: '4',
  senior: '4',
  lead: '4',
  manager: '5',
  director: '5',
  executive: '6',
};

// Verified live LinkedIn SDUI Experience-level facet IDs on /jobs/search-results/
const LINKEDIN_SDUI_SAL_IDS: Record<string, string> = {
  intern: 'f_SA_id_227001:276001',
  entry: 'f_SA_id_227001:276001',
  junior: 'f_SA_id_227001:276001',
  mid: 'f_SA_id_227001:277001',
  senior: 'f_SA_id_227001:277001',
  lead: 'f_SA_id_227001:277001',
};

export function buildLinkedInSearchUrl(ctx: PageUrlContext): string {
  const city =
    ctx.location && !/^(remote|anywhere|worldwide|global|any)$/i.test(ctx.location.trim())
      ? ctx.location.trim()
      : '';
  const rawKeyword = ctx.keyword || 'Software Engineer';
  const keywordWithCity =
    city && !rawKeyword.toLowerCase().includes(city.toLowerCase())
      ? `${rawKeyword} ${city}`
      : rawKeyword;
  const query = encodeURIComponent(keywordWithCity);
  const tpr =
    ctx.lookbackHours <= 24
      ? '&f_TPR=r86400'
      : ctx.lookbackHours <= 168
        ? '&f_TPR=r604800'
        : ctx.lookbackHours <= 744
          ? '&f_TPR=r2592000'
          : '';
  const codes = new Set<string>();
  const salIds = new Set<string>();
  for (const s of ctx.targetSeniorities ?? []) {
    const key = s.toLowerCase();
    const c = LINKEDIN_EXP_CODES[key];
    if (c) codes.add(c);
    const sal = LINKEDIN_SDUI_SAL_IDS[key];
    if (sal) salIds.add(sal);
  }
  if (codes.size === 0 && ctx.yearsOfExperience !== null && ctx.yearsOfExperience !== undefined) {
    if (ctx.yearsOfExperience <= 2) {
      codes.add('2');
      codes.add('3');
      salIds.add('f_SA_id_227001:276001');
    } else if (ctx.yearsOfExperience <= 6) {
      codes.add('4');
      salIds.add('f_SA_id_227001:277001');
    } else {
      codes.add('4');
      codes.add('5');
      salIds.add('f_SA_id_227001:277001');
    }
  }
  const fE = codes.size > 0 ? `&f_E=${Array.from(codes).join(',')}` : '';
  const firstSal = Array.from(salIds)[0];
  const fSal = firstSal ? `&f_SAL=${encodeURIComponent(firstSal)}` : '';
  const start = ctx.pageNum > 1 ? `&start=${(ctx.pageNum - 1) * 25}` : '';
  return `https://www.linkedin.com/jobs/search-results/?keywords=${query}${tpr}${fSal}${fE}${start}`;
}

export const LINKEDIN_CONFIG: SiteCollectorConfig = {
  id: 'linkedin',
  name: 'LinkedIn Jobs (Optional, Off by Default)',
  allowedHosts: ['www.linkedin.com', 'linkedin.com'],
  strategyOrder: ['inner_scroll', 'load_more_button', 'url_pagination'],
  pageSize: 25,
  maxPages: 2,
  maxItems: 35,
  consecutiveNoGrowthLimit: 3,
  optInRequired: true,
  pacing: {
    minThinkTimeMs: 2_000,
    maxThinkTimeMs: 4_500,
    minScrollPauseMs: 1_800,
    maxScrollPauseMs: 4_200,
    maxSessionDurationMs: 12 * 60_000,
    maxPagesPerSession: 2,
    maxScrollGesturesPerPage: 8,
    dailyMaxPages: 10,
    dailyMaxJobViews: 25,
    dailyMaxBrowsingMinutes: 30,
  },
  selectors: LINKEDIN_SELECTORS,
  buildPageUrl: buildLinkedInSearchUrl,
  buildJobUrlFromId: (id) => `https://www.linkedin.com/jobs/view/${id}/`,
};
