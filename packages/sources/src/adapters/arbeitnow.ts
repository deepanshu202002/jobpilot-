import type { PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash, fetchJsonWithRetry, stripHtml } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface ArbeitnowApiJob {
  slug: string;
  company_name: string;
  title: string;
  description: string;
  remote: boolean;
  url: string;
  tags?: string[];
  location: string;
  created_at?: number;
}

export class ArbeitnowSource implements JobSource {
  readonly id = 'arbeitnow';
  readonly name = 'Arbeitnow';
  readonly allowedHosts = ['www.arbeitnow.com', 'arbeitnow.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const endpoint = 'https://www.arbeitnow.com/api/job-board-api';
    const data = await fetchJsonWithRetry<{ data?: ArbeitnowApiJob[] }>(
      endpoint,
      this.policyGuard,
      this.allowedHosts,
      { fetchImpl: this.fetchImpl },
    );

    const keywords = options.keywords.map((k) => k.toLowerCase()).filter(Boolean);
    const cutoffMs = Date.now() - options.lookbackHours * 3600 * 1000;
    const out: NormalizedJob[] = [];

    for (const j of data.data ?? []) {
      const createdMs = typeof j.created_at === 'number' ? j.created_at * 1000 : null;
      if (createdMs && createdMs < cutoffMs) continue;

      const text =
        `${j.title} ${(j.tags ?? []).join(' ')} ${stripHtml(j.description)}`.toLowerCase();
      if (keywords.length > 0 && !keywords.some((kw) => text.includes(kw))) {
        continue;
      }

      const cleanUrl = canonicalizeUrl(j.url);
      const location = j.location || (j.remote ? 'Remote' : 'Unspecified');
      out.push({
        source: this.id,
        externalId: j.slug || cleanUrl,
        url: cleanUrl,
        company: j.company_name || 'Unknown',
        title: j.title,
        location,
        remote: Boolean(j.remote) || /remote/i.test(location),
        description: stripHtml(j.description),
        salaryText: null,
        postedAt: createdMs ? new Date(createdMs).toISOString() : null,
        dedupeHash: computeDedupeHash(j.company_name, j.title, location, cleanUrl),
      });
      if (out.length >= 25) break;
    }

    return out;
  }
}
