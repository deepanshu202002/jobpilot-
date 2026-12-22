import type { PolicyGuard } from '@jobpilot/core';
import { AdzunaSource } from './adapters/adzuna.js';
import { ArbeitnowSource } from './adapters/arbeitnow.js';
import { AshbySource } from './adapters/ashby.js';
import { GreenhouseSource } from './adapters/greenhouse.js';
import { HimalayasSource } from './adapters/himalayas.js';
import { JobicySource } from './adapters/jobicy.js';
import { LeverSource } from './adapters/lever.js';
import { RemoteOkSource } from './adapters/remoteok.js';
import { RemotiveSource } from './adapters/remotive.js';
import { SelectorDriftError, type SourceRunStats } from './browser/list-collector.js';
import {
  cleanJobFieldText,
  computeDedupeHash,
  computeRoleSignature,
  parseSourcePostedDate,
  validateJobForMessage,
} from './normalize.js';
import type { JobSource, NormalizedJob, SourceFetchOptions } from './types.js';

export class SourceRegistry {
  private readonly sources = new Map<string, JobSource>();

  register(source: JobSource): void {
    this.sources.set(source.id, source);
  }

  list(): Array<{ id: string; name: string; allowedHosts: readonly string[] }> {
    return Array.from(this.sources.values()).map((s) => ({
      id: s.id,
      name: s.name,
      allowedHosts: s.allowedHosts,
    }));
  }

  get(id: string): JobSource | undefined {
    return this.sources.get(id);
  }

  async fetchEnabled(
    enabledIds: readonly string[],
    options: SourceFetchOptions,
  ): Promise<{
    jobs: NormalizedJob[];
    errors: Array<{ sourceId: string; message: string }>;
    counts: Record<string, number>;
    telemetry: Record<string, SourceRunStats>;
  }> {
    const jobs: NormalizedJob[] = [];
    const errors: Array<{ sourceId: string; message: string }> = [];
    const counts: Record<string, number> = {};
    const telemetry: Record<string, SourceRunStats> = {};
    const seenHashes = new Set<string>();
    const seenSignatures = new Set<string>();

    for (const id of enabledIds) {
      const source = this.sources.get(id);
      if (!source) continue;
      const tStart = Date.now();
      try {
        const fetched = await source.fetchRecent(options);
        counts[id] = fetched.length;
        let newCount = 0;
        let dupCount = 0;
        for (const rawJob of fetched) {
          const cleanTitle = cleanJobFieldText(rawJob.title, 'title');
          const cleanCompany = cleanJobFieldText(rawJob.company, 'company');
          const cleanLocation = cleanJobFieldText(rawJob.location, 'location') || 'See posting';
          const cleanDescription = cleanJobFieldText(rawJob.description, 'snippet');
          const dateInfo = rawJob.postedAt
            ? {
                postedAt: rawJob.postedAt,
                sourcePostedText: rawJob.sourcePostedText ?? rawJob.postedAt.slice(0, 10),
              }
            : parseSourcePostedDate(rawJob.sourcePostedText ?? rawJob.description);
          const validity = validateJobForMessage({
            title: cleanTitle,
            company: cleanCompany,
            url: rawJob.url,
            postedAt: dateInfo.postedAt,
          });
          const job: NormalizedJob = {
            ...rawJob,
            title: cleanTitle,
            company: cleanCompany,
            location: cleanLocation,
            description: cleanDescription,
            postedAt: dateInfo.postedAt,
            sourcePostedText: dateInfo.sourcePostedText ?? rawJob.sourcePostedText ?? null,
            dedupeHash: computeDedupeHash(cleanCompany, cleanTitle, cleanLocation, rawJob.url),
            status: rawJob.status === 'incomplete' || !validity.valid ? 'incomplete' : 'new',
          };
          const sig = computeRoleSignature(job.company, job.title);
          if (!seenHashes.has(job.dedupeHash) && !seenSignatures.has(sig)) {
            seenHashes.add(job.dedupeHash);
            seenSignatures.add(sig);
            jobs.push(job);
            newCount += 1;
          } else {
            dupCount += 1;
          }
        }
        const sourceStats = source.getLastRunStats?.();
        telemetry[id] = sourceStats
          ? {
              ...sourceStats,
              newJobs: newCount,
              duplicates: sourceStats.duplicates + dupCount,
            }
          : {
              siteId: id,
              pagesVisited: 1,
              scrollGestures: 0,
              cardsSeen: fetched.length,
              newJobs: newCount,
              duplicates: dupCount,
              browsingSeconds: Math.max(0, Math.round((Date.now() - tStart) / 1000)),
              stopReason: 'exhausted',
            };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        counts[id] = 0;
        errors.push({
          sourceId: id,
          message: msg,
        });
        const sourceStats = source.getLastRunStats?.();
        telemetry[id] = sourceStats ?? {
          siteId: id,
          pagesVisited: 1,
          scrollGestures: 0,
          cardsSeen: 0,
          newJobs: 0,
          duplicates: 0,
          browsingSeconds: Math.max(0, Math.round((Date.now() - tStart) / 1000)),
          stopReason: err instanceof SelectorDriftError ? 'selector_error' : 'backoff',
          error: msg,
        };
      }
    }

    return { jobs, errors, counts, telemetry };
  }
}

export function createDefaultSourceRegistry(
  policyGuard: PolicyGuard,
  fetchImpl?: typeof fetch,
): SourceRegistry {
  const reg = new SourceRegistry();
  reg.register(new GreenhouseSource(policyGuard, fetchImpl));
  reg.register(new LeverSource(policyGuard, fetchImpl));
  reg.register(new AshbySource(policyGuard, fetchImpl));
  reg.register(new AdzunaSource(policyGuard, fetchImpl));
  reg.register(new RemotiveSource(policyGuard, fetchImpl));
  reg.register(new ArbeitnowSource(policyGuard, fetchImpl));
  reg.register(new HimalayasSource(policyGuard, fetchImpl));
  reg.register(new JobicySource(policyGuard, fetchImpl));
  reg.register(new RemoteOkSource(policyGuard, fetchImpl));
  return reg;
}
