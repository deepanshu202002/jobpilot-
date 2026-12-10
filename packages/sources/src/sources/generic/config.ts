import type { SiteCollectorConfig, SiteSelectors } from '../../browser/list-collector.js';
import { GENERIC_BOARD_SELECTORS } from './selectors.js';

export function createGenericBoardConfig(params: {
  id: string;
  name: string;
  baseUrl: string;
  allowedHosts?: readonly string[];
  selectors?: Partial<SiteSelectors>;
  strategyOrder?: SiteCollectorConfig['strategyOrder'];
  maxPages?: number;
  maxItems?: number;
}): SiteCollectorConfig {
  const parsed = new URL(params.baseUrl);
  return {
    id: params.id,
    name: params.name,
    allowedHosts: params.allowedHosts ?? [parsed.hostname],
    strategyOrder: params.strategyOrder ?? ['window_scroll', 'load_more_button'],
    pageSize: 50,
    maxPages: params.maxPages ?? 2,
    maxItems: params.maxItems ?? 30,
    consecutiveNoGrowthLimit: 2,
    selectors: {
      ...GENERIC_BOARD_SELECTORS,
      ...params.selectors,
    },
    buildPageUrl: ({ pageNum }) => {
      if (pageNum <= 1) return params.baseUrl;
      const u = new URL(params.baseUrl);
      u.searchParams.set('page', String(pageNum));
      return u.toString();
    },
  };
}
