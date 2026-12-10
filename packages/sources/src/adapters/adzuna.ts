import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface AdzunaResponse {
  results?: Array<{
    id: string;
    title: string;
    description: string;
    redirect_url: string;
    created?: string;
    company?: { display_name?: string };
    location?: { display_name?: string };
    salary_min?: number;
    salary_max?: number;
  }>;
}

export class AdzunaSource implements JobSource {
  readonly id = 'adzuna';
  readonly name = 'Adzuna';
  readonly allowedHosts = ['api.adzuna.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const appId = options.config.adzunaAppId ?? process.env.ADZUNA_APP_ID;
    const appKey = options.config.adzunaAppKey ?? process.env.ADZUNA_APP_KEY;
    if (!appId || !appKey) return [];

    const country = encodeURIComponent(
      options.config.adzunaCountry ?? process.env.ADZUNA_COUNTRY ?? 'us',
    );
    const queries =
      options.config.adzunaQueries && options.config.adzunaQueries.length > 0
        ? options.config.adzunaQueries
        : options.keywords.slice(0, 3);
    if (queries.length === 0) return [];

    const results: NormalizedJob[] = [];
    for (const q of queries) {
      const url = `https://api.adzuna.com/v1/api/jobs/${country}/search/1?app_id=${encodeURIComponent(
        appId,
      )}&app_key=${encodeURIComponent(appKey)}&what=${encodeURIComponent(
        q,
      )}&results_per_page=20&content-type=application/json`;

      const data = await fetchJsonWithRetry<AdzunaResponse>(
        url,
        this.policyGuard,
        this.allowedHosts,
        { fetchImpl: this.fetchImpl },
      );

      for (const item of data.results ?? []) {
        if (!isWithinHours(item.created, options.lookbackHours)) continue;
        const company = item.company?.display_name ?? 'Unknown Company';
        const location = item.location?.display_name ?? 'Unspecified';
        const jobUrl = canonicalizeUrl(item.redirect_url);
        const salaryText =
          item.salary_min || item.salary_max
            ? `${item.salary_min ?? ''} - ${item.salary_max ?? ''}`.trim()
            : null;
        results.push({
          source: this.id,
          externalId: String(item.id),
          url: jobUrl,
          company,
          title: stripHtml(item.title),
          location,
          remote: /remote/i.test(location) || /remote/i.test(item.title),
          description: stripHtml(item.description),
          salaryText,
          postedAt: item.created ?? null,
          dedupeHash: computeDedupeHash(company, item.title, location, jobUrl),
          searchQuery: q,
        });
      }
    }
    return results;
  }
}
