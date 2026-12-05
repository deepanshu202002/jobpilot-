import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number;
  categories?: {
    location?: string;
    commitment?: string;
  };
  descriptionPlain?: string;
  description?: string;
  workplaceType?: string;
}

export class LeverSource implements JobSource {
  readonly id = 'lever';
  readonly name = 'Lever';
  readonly allowedHosts = ['api.lever.co', 'jobs.lever.co'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const sites = options.config.leverSites;
    if (sites.length === 0) return [];

    const results: NormalizedJob[] = [];
    for (const site of sites) {
      const slug = encodeURIComponent(site.trim());
      const url = `https://api.lever.co/v0/postings/${slug}?mode=json`;
      const postings = await fetchJsonWithRetry<LeverPosting[]>(
        url,
        this.policyGuard,
        this.allowedHosts,
        { fetchImpl: this.fetchImpl },
      );

      for (const item of postings ?? []) {
        const postedIso = item.createdAt ? new Date(item.createdAt).toISOString() : null;
        if (!isWithinHours(postedIso, options.lookbackHours)) continue;
        const location = item.categories?.location ?? 'Unspecified';
        const jobUrl = canonicalizeUrl(item.hostedUrl);
        const description = item.descriptionPlain ?? stripHtml(item.description ?? '');
        const company = site.trim();
        results.push({
          source: this.id,
          externalId: item.id,
          url: jobUrl,
          company,
          title: item.text,
          location,
          remote:
            item.workplaceType === 'remote' ||
            /remote/i.test(location) ||
            /remote/i.test(item.text),
          description,
          salaryText: null,
          postedAt: postedIso,
          dedupeHash: computeDedupeHash(company, item.text, location, jobUrl),
        });
      }
    }
    return results;
  }
}
