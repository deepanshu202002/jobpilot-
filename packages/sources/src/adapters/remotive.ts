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
    const queries = options.keywords.length > 0 ? options.keywords.slice(0, 3) : [''];
    const results: NormalizedJob[] = [];
    const seen = new Set<string>();

    for (const kw of queries) {
      const query = kw ? `?search=${encodeURIComponent(kw)}&limit=30` : '?limit=30';
      const url = `https://remotive.com/api/remote-jobs${query}`;
      const data = await fetchJsonWithRetry<RemotiveResponse>(
        url,
        this.policyGuard,
        this.allowedHosts,
        { fetchImpl: this.fetchImpl },
      );

      for (const item of data.jobs ?? []) {
        if (!isWithinHours(item.publication_date, options.lookbackHours)) continue;
        const location = item.candidate_required_location || 'Remote';
        const jobUrl = canonicalizeUrl(item.url);
        const hash = computeDedupeHash(item.company_name, item.title, location, jobUrl);
        if (seen.has(hash)) continue;
        seen.add(hash);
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
          dedupeHash: hash,
          searchQuery: kw || null,
        });
      }
    }
    return results;
  }
}
