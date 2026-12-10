import type { PageUrlContext, SiteCollectorConfig } from '../../browser/list-collector.js';
import { NAUKRI_SELECTORS } from './selectors.js';

export function buildNaukriSearchUrl(ctx: PageUrlContext): string {
  const kwSlug = (ctx.keyword || 'software engineer')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const citySlug =
    ctx.location && !/^(remote|anywhere|worldwide|global|any)$/i.test(ctx.location.trim())
      ? ctx.location
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
      : '';

  const maxDays = Math.max(1, Math.round(ctx.lookbackHours / 24));
  const params: string[] = [];
  if (maxDays <= 30) {
    params.push(`jobAge=${Math.min(30, maxDays)}`);
  }
  if (ctx.yearsOfExperience !== null && ctx.yearsOfExperience !== undefined) {
    params.push(`experience=${Math.max(0, Math.min(30, Math.round(ctx.yearsOfExperience)))}`);
  } else if ((ctx.targetSeniorities ?? []).length > 0) {
    const s = ctx.targetSeniorities!.map((x) => x.toLowerCase());
    const inferred =
      s.includes('intern') || s.includes('entry')
        ? 0
        : s.includes('junior')
          ? 1
          : s.includes('mid')
            ? 3
            : 5;
    params.push(`experience=${inferred}`);
  }
  const queryStr = params.length > 0 ? `?${params.join('&')}` : '';
  const pageSuffix = ctx.pageNum > 1 ? `-${ctx.pageNum}` : '';
  const basePath = citySlug
    ? `${encodeURIComponent(kwSlug)}-jobs-in-${encodeURIComponent(citySlug)}${pageSuffix}`
    : `${encodeURIComponent(kwSlug)}-jobs${pageSuffix}`;
  return `https://www.naukri.com/${basePath}${queryStr}`;
}

export const NAUKRI_CONFIG: SiteCollectorConfig = {
  id: 'naukri',
  name: 'Naukri (Optional, Off by Default)',
  allowedHosts: ['www.naukri.com', 'naukri.com'],
  strategyOrder: ['url_pagination', 'window_scroll'],
  pageSize: 20,
  maxPages: 2,
  maxItems: 30,
  consecutiveNoGrowthLimit: 2,
  optInRequired: true,
  pacing: {
    minThinkTimeMs: 1_500,
    maxThinkTimeMs: 3_800,
    minScrollPauseMs: 1_200,
    maxScrollPauseMs: 3_000,
    maxSessionDurationMs: 15 * 60_000,
    maxPagesPerSession: 3,
    maxScrollGesturesPerPage: 4,
    dailyMaxPages: 15,
    dailyMaxJobViews: 40,
    dailyMaxBrowsingMinutes: 40,
  },
  selectors: NAUKRI_SELECTORS,
  buildPageUrl: buildNaukriSearchUrl,
};
