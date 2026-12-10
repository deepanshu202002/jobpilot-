import type { PolicyGuard } from '@jobpilot/core';
import { canonicalizeUrl, computeDedupeHash, fetchJsonWithRetry, stripHtml } from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface HimalayasApiJob {
  guid?: string;
  title: string;
  excerpt?: string;
  companyName: string;
  minSalary?: number | null;
  maxSalary?: number | null;
  currency?: string | null;
  salaryPeriod?: string | null;
  locationRestrictions?: string[];
  categories?: string[];
  description?: string;
  pubDate?: number | string;
  applicationLink?: string;
}

export class HimalayasSource implements JobSource {
  readonly id = 'himalayas';
  readonly name = 'Himalayas';
  readonly allowedHosts = ['himalayas.app', 'www.himalayas.app'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const endpoint = 'https://himalayas.app/jobs/api?limit=30';
    const data = await fetchJsonWithRetry<{ jobs?: HimalayasApiJob[] }>(
      endpoint,
      this.policyGuard,
      this.allowedHosts,
      { fetchImpl: this.fetchImpl },
    );

    const keywords = options.keywords.map((k) => k.toLowerCase()).filter(Boolean);
    const out: NormalizedJob[] = [];

    for (const j of data.jobs ?? []) {
      const url = j.applicationLink || j.guid || '';
      if (!url.startsWith('http')) continue;

      const cleanDesc = stripHtml(j.description || j.excerpt || '');
      const text = `${j.title} ${(j.categories ?? []).join(' ')} ${cleanDesc}`.toLowerCase();
      if (keywords.length > 0 && !keywords.some((kw) => text.includes(kw))) {
        continue;
      }

      const cleanUrl = canonicalizeUrl(url);
      const location =
        j.locationRestrictions && j.locationRestrictions.length > 0
          ? j.locationRestrictions.join(', ')
          : 'Remote';
      const salaryText =
        j.minSalary || j.maxSalary
          ? `${j.currency ?? 'USD'} ${j.minSalary ?? ''}-${j.maxSalary ?? ''} ${j.salaryPeriod ?? ''}`.trim()
          : null;
      const postedIso =
        typeof j.pubDate === 'number'
          ? new Date(j.pubDate * 1000).toISOString()
          : typeof j.pubDate === 'string'
            ? j.pubDate
            : null;

      out.push({
        source: this.id,
        externalId: j.guid || cleanUrl,
        url: cleanUrl,
        company: j.companyName || 'Unknown',
        title: j.title,
        location,
        remote: true,
        description: cleanDesc,
        salaryText,
        postedAt: postedIso,
        dedupeHash: computeDedupeHash(j.companyName, j.title, location, cleanUrl),
      });
      if (out.length >= 25) break;
    }

    return out;
  }
}
