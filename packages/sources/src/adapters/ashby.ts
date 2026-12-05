import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface AshbyResponse {
  jobs?: Array<{
    id: string;
    title: string;
    location?: string;
    isRemote?: boolean;
    jobUrl: string;
    publishedAt?: string;
    descriptionPlain?: string;
    descriptionHtml?: string;
  }>;
}

export class AshbySource implements JobSource {
  readonly id = 'ashby';
  readonly name = 'Ashby';
  readonly allowedHosts = ['api.ashbyhq.com', 'jobs.ashbyhq.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const boards = options.config.ashbyBoards;
    if (boards.length === 0) return [];

    const results: NormalizedJob[] = [];
    for (const board of boards) {
      const slug = encodeURIComponent(board.trim());
      const url = `https://api.ashbyhq.com/posting-api/job-board/${slug}`;
      const data = await fetchJsonWithRetry<AshbyResponse>(
        url,
        this.policyGuard,
        this.allowedHosts,
        { fetchImpl: this.fetchImpl },
      );

      for (const item of data.jobs ?? []) {
        if (!isWithinHours(item.publishedAt, options.lookbackHours)) continue;
        const location = item.location ?? 'Unspecified';
        const jobUrl = canonicalizeUrl(item.jobUrl);
        const description = item.descriptionPlain ?? stripHtml(item.descriptionHtml ?? '');
        const company = board.trim();
        results.push({
          source: this.id,
          externalId: item.id,
          url: jobUrl,
          company,
          title: item.title,
          location,
          remote: Boolean(item.isRemote) || /remote/i.test(location),
          description,
          salaryText: null,
          postedAt: item.publishedAt ?? null,
          dedupeHash: computeDedupeHash(company, item.title, location, jobUrl),
        });
      }
    }
    return results;
  }
}
