import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface JobicyApiJob {
  id: number | string;
  url: string;
  jobTitle: string;
  companyName: string;
  jobGeo?: string;
  jobLevel?: string;
  jobExcerpt?: string;
  jobDescription?: string;
  pubDate?: string;
}

export class JobicySource implements JobSource {
  readonly id = 'jobicy';
  readonly name = 'Jobicy';
  readonly allowedHosts = ['jobicy.com', 'www.jobicy.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const tag = options.keywords[0] ? `&tag=${encodeURIComponent(options.keywords[0])}` : '';
    const endpoint = `https://jobicy.com/api/v2/remote-jobs?count=25${tag}`;
    const data = await fetchJsonWithRetry<{ jobs?: JobicyApiJob[] }>(
      endpoint,
      this.policyGuard,
      this.allowedHosts,
      { fetchImpl: this.fetchImpl },
    );

    const out: NormalizedJob[] = [];
    for (const j of data.jobs ?? []) {
      if (!isWithinHours(j.pubDate, options.lookbackHours)) continue;
      const cleanUrl = canonicalizeUrl(j.url);
      const location = j.jobGeo || 'Remote';
      out.push({
        source: this.id,
        externalId: String(j.id),
        url: cleanUrl,
        company: j.companyName || 'Unknown',
        title: j.jobTitle,
        location,
        remote: true,
        description: stripHtml(j.jobDescription || j.jobExcerpt || ''),
        salaryText: null,
        postedAt: j.pubDate ?? null,
        dedupeHash: computeDedupeHash(j.companyName, j.jobTitle, location, cleanUrl),
      });
    }
    return out;
  }
}
