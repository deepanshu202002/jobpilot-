import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface GreenhouseApiResponse {
  jobs?: Array<{
    id: number | string;
    title: string;
    absolute_url: string;
    location?: { name?: string };
    content?: string;
    updated_at?: string;
  }>;
}

export class GreenhouseSource implements JobSource {
  readonly id = 'greenhouse';
  readonly name = 'Greenhouse';
  readonly allowedHosts = ['boards-api.greenhouse.io', 'boards.greenhouse.io'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const boards = options.config.greenhouseBoards;
    if (boards.length === 0) return [];

    const results: NormalizedJob[] = [];
    for (const board of boards) {
      const slug = encodeURIComponent(board.trim());
      const url = `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`;
      const data = await fetchJsonWithRetry<GreenhouseApiResponse>(
        url,
        this.policyGuard,
        this.allowedHosts,
        { fetchImpl: this.fetchImpl },
      );

      for (const item of data.jobs ?? []) {
        if (!isWithinHours(item.updated_at, options.lookbackHours)) continue;
        const location = item.location?.name ?? 'Unspecified';
        const jobUrl = canonicalizeUrl(item.absolute_url);
        const description = stripHtml(item.content ?? '');
        const company = board.trim();
        results.push({
          source: this.id,
          externalId: String(item.id),
          url: jobUrl,
          company,
          title: item.title,
          location,
          remote: /remote/i.test(location) || /remote/i.test(item.title),
          description,
          salaryText: null,
          postedAt: item.updated_at ?? null,
          dedupeHash: computeDedupeHash(company, item.title, location, jobUrl),
        });
      }
    }
    return results;
  }
}
