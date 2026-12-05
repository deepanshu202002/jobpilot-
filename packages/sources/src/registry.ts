import type { PolicyGuard } from '@jobpilot/core';
import { AdzunaSource } from './adapters/adzuna.js';
import { AshbySource } from './adapters/ashby.js';
import { GreenhouseSource } from './adapters/greenhouse.js';
import { LeverSource } from './adapters/lever.js';
import { RemotiveSource } from './adapters/remotive.js';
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
  ): Promise<{ jobs: NormalizedJob[]; errors: Array<{ sourceId: string; message: string }> }> {
    const jobs: NormalizedJob[] = [];
    const errors: Array<{ sourceId: string; message: string }> = [];
    const seenHashes = new Set<string>();

    for (const id of enabledIds) {
      const source = this.sources.get(id);
      if (!source) continue;
      try {
        const fetched = await source.fetchRecent(options);
        for (const job of fetched) {
          if (!seenHashes.has(job.dedupeHash)) {
            seenHashes.add(job.dedupeHash);
            jobs.push(job);
          }
        }
      } catch (err) {
        errors.push({
          sourceId: id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { jobs, errors };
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
  return reg;
}
