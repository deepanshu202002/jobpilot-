import type { PageUrlContext, SiteCollectorConfig } from '../../browser/list-collector.js';
import { CUTTSHORT_SELECTORS } from './selectors.js';

const ROLE_SLUG_MAP: Array<{ pattern: RegExp; slug: string }> = [
  { pattern: /full\s*stack/i, slug: 'fullstack-developer-jobs' },
  { pattern: /back\s*end|node|java|python|golang/i, slug: 'backend-developer-jobs' },
  { pattern: /front\s*end|react|angular|vue/i, slug: 'frontend-developer-jobs' },
  { pattern: /devops|sre|cloud|infra|kubernetes/i, slug: 'devops-jobs' },
  { pattern: /data\s*scien|ml|machine\s*learning|ai\b/i, slug: 'datascience-jobs' },
  { pattern: /product\s*manager|apm/i, slug: 'product-manager-jobs' },
  { pattern: /android/i, slug: 'android-developer-jobs' },
  { pattern: /ios|swift/i, slug: 'ios-developer-jobs' },
  { pattern: /software|sde|developer|engineer/i, slug: 'backend-developer-jobs' },
];

const CITY_SLUG_MAP: Record<string, string> = {
  bengaluru: 'bangalore-bengaluru',
  bangalore: 'bangalore-bengaluru',
  'delhi ncr': 'delhi-ncr-gurgaon-noida',
  delhi: 'delhi-ncr-gurgaon-noida',
  gurugram: 'delhi-ncr-gurgaon-noida',
  gurgaon: 'delhi-ncr-gurgaon-noida',
  noida: 'delhi-ncr-gurgaon-noida',
  hyderabad: 'hyderabad',
  pune: 'pune',
  mumbai: 'mumbai',
  chennai: 'chennai',
  kolkata: 'kolkata',
  ahmedabad: 'ahmedabad',
};

export function buildCuttshortSearchUrl(ctx: PageUrlContext): string {
  const matchedRole =
    ROLE_SLUG_MAP.find((r) => r.pattern.test(ctx.keyword))?.slug ?? 'fullstack-developer-jobs';
  const normLoc = ctx.location?.trim().toLowerCase() ?? '';
  const citySlug = CITY_SLUG_MAP[normLoc];
  const pathPart = citySlug ? `${matchedRole}-in-${citySlug}` : matchedRole;
  const pageQuery = ctx.pageNum > 1 ? `?page=${ctx.pageNum}` : '';
  return `https://cutshort.io/jobs/${pathPart}${pageQuery}`;
}

export const CUTTSHORT_CONFIG: SiteCollectorConfig = {
  id: 'cuttshort',
  name: 'Cutshort (Browser Profile)',
  allowedHosts: ['cutshort.io', 'www.cutshort.io'],
  strategyOrder: ['inner_scroll', 'url_pagination'],
  pageSize: 50,
  maxPages: 2,
  maxItems: 40,
  consecutiveNoGrowthLimit: 3,
  pacing: {
    minThinkTimeMs: 1_500,
    maxThinkTimeMs: 3_500,
    minScrollPauseMs: 1_100,
    maxScrollPauseMs: 2_800,
    maxSessionDurationMs: 15 * 60_000,
    maxPagesPerSession: 2,
    maxScrollGesturesPerPage: 8,
  },
  selectors: CUTTSHORT_SELECTORS,
  buildPageUrl: buildCuttshortSearchUrl,
};
