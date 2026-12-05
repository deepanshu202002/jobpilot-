import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface RemotiveResponse {
  jobs?: Array<{
    id: number;
    url: string;
    title: string;
    company_name: string;
    candidate_required_location?: string;
    salary?: string;
    publication_date?: string;
    description: string;
  }>;
}

export class RemotiveSource implements JobSource {
  readonly id = 'remotive';
  readonly name = 'Remotive';
  readonly allowedHosts = ['remotive.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const query = options.keywords[0]
      ? `?search=${encodeURIComponent(options.keywords[0])}&limit=30`
      : '?limit=30';
    const url = `https://remotive.com/api/remote-jobs${query}`;
    const data = await fetchJsonWithRetry<RemotiveResponse>(
      url,
      this.policyGuard,
      this.allowedHosts,
      { fetchImpl: this.fetchImpl },
    );

    const results: NormalizedJob[] = [];
    for (const item of data.jobs ?? []) {
      if (!isWithinHours(item.publication_date, options.lookbackHours)) continue;
      const location = item.candidate_required_location || 'Remote';
      const jobUrl = canonicalizeUrl(item.url);
      results.push({
        source: this.id,
        externalId: String(item.id),
        url: jobUrl,
        company: item.company_name,
        title: item.title,
        location,
        remote: true,
        description: stripHtml(item.description),
        salaryText: item.salary || null,
        postedAt: item.publication_date ?? null,
        dedupeHash: computeDedupeHash(item.company_name, item.title, location, jobUrl),
      });
    }
    return results;
  }
}
