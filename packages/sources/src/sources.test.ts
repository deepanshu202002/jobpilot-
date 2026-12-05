import { describe, expect, it } from 'vitest';
import { PolicyViolationError } from '@jobpilot/shared';
import { PolicyGuard } from '@jobpilot/core';
import {
  GreenhouseSource,
  LeverSource,
  LinkedInJobsSource,
  canonicalizeUrl,
  computeDedupeHash,
  createDefaultSourceRegistry,
} from './index.js';

describe('@jobpilot/sources', () => {
  it('canonicalizes tracking URLs and computes deterministic dedupe hashes', () => {
    const u1 = canonicalizeUrl('https://boards.greenhouse.io/acme/jobs/123/?utm_source=linkedin');
    const u2 = canonicalizeUrl('https://boards.greenhouse.io/acme/jobs/123');
    expect(u1).toBe(u2);

    const h1 = computeDedupeHash('Acme Inc.', 'AI Engineer', 'Remote', u1);
    const h2 = computeDedupeHash('acme inc', 'AI Engineer', 'remote', u2);
    expect(h1).toBe(h2);
  });

  it('fetches and normalizes Greenhouse and Lever postings', async () => {
    const guard = new PolicyGuard();
    const nowIso = new Date().toISOString();

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('boards-api.greenhouse.io')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 101,
                title: 'Senior AI Engineer',
                absolute_url: 'https://boards.greenhouse.io/acme/jobs/101?utm_source=x',
                location: { name: 'Remote - US' },
                content: '<p>Build <b>LLM</b> agents</p>',
                updated_at: nowIso,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.lever.co')) {
        return new Response(
          JSON.stringify([
            {
              id: 'lev-1',
              text: 'ML Infrastructure Engineer',
              hostedUrl: 'https://jobs.lever.co/beta/lev-1',
              createdAt: Date.now(),
              categories: { location: 'San Francisco' },
              descriptionPlain: 'Scale PyTorch inference',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const gh = new GreenhouseSource(guard, mockFetch);
    const ghJobs = await gh.fetchRecent({
      lookbackHours: 24,
      keywords: ['AI'],
      config: { greenhouseBoards: ['acme'], leverSites: [], ashbyBoards: [] },
    });
    expect(ghJobs).toHaveLength(1);
    expect(ghJobs[0]?.description).toBe('Build LLM agents');
    expect(ghJobs[0]?.remote).toBe(true);

    const lever = new LeverSource(guard, mockFetch);
    const leverJobs = await lever.fetchRecent({
      lookbackHours: 24,
      keywords: [],
      config: { greenhouseBoards: [], leverSites: ['beta'], ashbyBoards: [] },
    });
    expect(leverJobs).toHaveLength(1);
    expect(leverJobs[0]?.company).toBe('beta');

    const reg = createDefaultSourceRegistry(guard, mockFetch);
    const combined = await reg.fetchEnabled(['greenhouse', 'lever'], {
      lookbackHours: 24,
      keywords: [],
      config: { greenhouseBoards: ['acme'], leverSites: ['beta'], ashbyBoards: [] },
    });
    expect(combined.jobs).toHaveLength(2);
    expect(combined.errors).toHaveLength(0);
  });

  it('keeps LinkedIn disabled by default and blocks non-/jobs/* URLs', async () => {
    const guard = new PolicyGuard();
    const li = new LinkedInJobsSource(guard, () => false, {
      scrapeFirstPage: async () => [
        {
          title: 'AI Engineer',
          company: 'Acme',
          location: 'Remote',
          url: 'https://www.linkedin.com/jobs/view/123',
          snippet: 'Build AI',
        },
      ],
    });

    const offJobs = await li.fetchRecent({
      lookbackHours: 24,
      keywords: ['AI'],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });
    expect(offJobs).toHaveLength(0);

    expect(() => li.assertJobsOnlyUrl('https://www.linkedin.com/feed/')).toThrow(
      PolicyViolationError,
    );
    expect(() => li.assertJobsOnlyUrl('https://www.linkedin.com/in/someone')).toThrow(
      PolicyViolationError,
    );
    expect(li.assertJobsOnlyUrl('https://www.linkedin.com/jobs/search/?keywords=AI').pathname).toBe(
      '/jobs/search/',
    );
  });
});
