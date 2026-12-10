import type { PolicyGuard } from '@jobpilot/core';
import {
  canonicalizeUrl,
  computeDedupeHash,
  fetchJsonWithRetry,
  isWithinHours,
  stripHtml,
} from '../normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from '../types.js';

interface RemoteOkApiJob {
  id?: string | number;
  slug?: string;
  date?: string;
  company?: string;
  position?: string;
  tags?: string[];
  description?: string;
  location?: string;
  salary_min?: number;
  salary_max?: number;
  apply_url?: string;
  url?: string;
}

export class RemoteOkSource implements JobSource {
  readonly id = 'remoteok';
  readonly name = 'RemoteOK';
  readonly allowedHosts = ['remoteok.com', 'www.remoteok.com'] as const;

  constructor(
    private readonly policyGuard: PolicyGuard,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]> {
    const endpoint = 'https://remoteok.com/api';
    const data = await fetchJsonWithRetry<RemoteOkApiJob[]>(
      endpoint,
      this.policyGuard,
      this.allowedHosts,
      { fetchImpl: this.fetchImpl },
    );

    const keywords = options.keywords.map((k) => k.toLowerCase()).filter(Boolean);
    const out: NormalizedJob[] = [];

    for (const j of Array.isArray(data) ? data : []) {
      if (!j.position || !j.company) continue;
      if (!isWithinHours(j.date, options.lookbackHours)) continue;

      const cleanDesc = stripHtml(j.description ?? '');
      const text = `${j.position} ${(j.tags ?? []).join(' ')} ${cleanDesc}`.toLowerCase();
      if (keywords.length > 0 && !keywords.some((kw) => text.includes(kw))) {
        continue;
      }

      const rawUrl =
        j.apply_url || j.url || (j.slug ? `https://remoteok.com/remote-jobs/${j.slug}` : '');
      if (!rawUrl.startsWith('http')) continue;
      const cleanUrl = canonicalizeUrl(rawUrl);
      const location = j.location || 'Remote';
      const salaryText =
        j.salary_min || j.salary_max ? `$${j.salary_min ?? ''}-$${j.salary_max ?? ''}` : null;

      out.push({
        source: this.id,
        externalId: String(j.id ?? cleanUrl),
        url: cleanUrl,
        company: j.company,
        title: j.position,
        location,
        remote: true,
        description: cleanDesc,
        salaryText,
        postedAt: j.date ?? null,
        dedupeHash: computeDedupeHash(j.company, j.position, location, cleanUrl),
      });
      if (out.length >= 25) break;
    }

    return out;
  }
}
