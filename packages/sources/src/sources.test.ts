import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PolicyViolationError } from '@jobpilot/shared';
import { PolicyGuard } from '@jobpilot/core';
import {
  ArbeitnowSource,
  AshbySource,
  CompanyCareersSource,
  FounditSource,
  GreenhouseSource,
  HimalayasSource,
  InstahyreSource,
  JobicySource,
  LeverSource,
  LinkedInJobsSource,
  NaukriSource,
  Pacer,
  RemoteOkSource,
  WellfoundSource,
  archiveRawJdHtml,
  buildCuttshortSearchUrl,
  buildDiscoveryQueries,
  buildLinkedInSearchUrl,
  buildNaukriSearchUrl,
  computeJobFingerprint,
  isCardOnlyWithoutJd,
  locationsMatchForDedupe,
  canonicalizeUrl,
  computeDedupeHash,
  createDefaultSourceRegistry,
  createSeededRng,
  parseRelativePostedAt,
} from './index.js';
import { PACING_HARD_FLOORS } from '@jobpilot/core';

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

  it('normalizes jobs from Ashby, Instahyre, and Wellfound adapters', async () => {
    const guard = new PolicyGuard();
    const ashbyFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              id: 'a-1',
              title: 'Applied AI Engineer',
              location: 'Remote',
              isRemote: true,
              jobUrl: 'https://jobs.ashbyhq.com/cohere/a-1',
              descriptionPlain: 'Build LLM apps',
              publishedAt: new Date().toISOString(),
            },
          ],
        }),
        { status: 200 },
      );

    const ashby = new AshbySource(guard, ashbyFetch);
    const ashbyJobs = await ashby.fetchRecent({
      lookbackHours: 24,
      keywords: [],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: ['cohere'] },
    });
    expect(ashbyJobs).toHaveLength(1);
    expect(ashbyJobs[0]?.source).toBe('ashby');

    const instahyre = new InstahyreSource(guard, {
      scrapeFirstPage: async () => [
        {
          title: 'ML Engineer',
          company: 'Acme India',
          location: 'Bengaluru',
          url: 'https://www.instahyre.com/job-123-ml-engineer/',
          snippet: 'Python & PyTorch',
        },
      ],
    });
    const instahyreJobs = await instahyre.fetchRecent({
      lookbackHours: 24,
      keywords: ['ML Engineer'],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });
    expect(instahyreJobs).toHaveLength(1);
    expect(instahyreJobs[0]?.source).toBe('instahyre');

    const wellfound = new WellfoundSource(guard, {
      scrapeFirstPage: async () => [
        {
          title: 'Founding AI Engineer',
          company: 'StartupX',
          location: 'Remote',
          url: 'https://wellfound.com/jobs/999',
          snippet: 'Agents & RAG',
        },
      ],
    });
    const wellfoundJobs = await wellfound.fetchRecent({
      lookbackHours: 24,
      keywords: ['AI Engineer'],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });
    expect(wellfoundJobs).toHaveLength(1);
    expect(wellfoundJobs[0]?.source).toBe('wellfound');

    const careers = new CompanyCareersSource(guard, {
      scrapeFirstPage: async (params) => {
        expect(params.scrollSteps).toBe(4);
        return [
          {
            title: 'AI Research Engineer',
            company: '',
            location: 'Paris / Remote',
            url: 'https://mistral.ai/careers/ai-research-engineer',
            snippet: 'Train and evaluate foundation models',
          },
        ];
      },
    });
    const careerJobs = await careers.fetchRecent({
      lookbackHours: 24,
      keywords: ['AI'],
      config: {
        greenhouseBoards: [],
        leverSites: [],
        ashbyBoards: [],
        careerUrls: ['https://mistral.ai/careers'],
      },
    });
    expect(careerJobs).toHaveLength(1);
    expect(careerJobs[0]?.source).toBe('company-careers');
    expect(careerJobs[0]?.company).toBe('mistral');

    await expect(
      careers.fetchRecent({
        lookbackHours: 24,
        keywords: [],
        config: {
          greenhouseBoards: [],
          leverSites: [],
          ashbyBoards: [],
          careerUrls: ['http://127.0.0.1:8080/careers'],
        },
      }),
    ).rejects.toThrow(PolicyViolationError);
  });

  it('normalizes Arbeitnow, Himalayas, Jobicy, RemoteOK and deduplicates across portals', async () => {
    const guard = new PolicyGuard();
    const sharedTitle = 'Full Stack Engineer';
    const sharedCompany = 'Acme Cloud';

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('arbeitnow')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                slug: 'ab-1',
                company_name: sharedCompany,
                title: sharedTitle,
                description: '<p>TypeScript & React</p>',
                remote: true,
                url: 'https://www.arbeitnow.com/jobs/ab-1',
                location: 'Remote',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('himalayas')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                guid: 'https://himalayas.app/jobs/1',
                title: sharedTitle,
                companyName: sharedCompany,
                description: '<p>Node and React</p>',
                applicationLink: 'https://himalayas.app/jobs/1',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('jobicy')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 77,
                url: 'https://jobicy.com/jobs/77',
                jobTitle: 'DevOps Engineer',
                companyName: 'CloudScale',
                jobGeo: 'Remote',
                jobDescription: '<p>Kubernetes and Terraform</p>',
                pubDate: new Date().toISOString(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          { legal: 'notice' },
          {
            id: 88,
            company: 'AIMinds',
            position: 'AI/ML Engineer',
            description: 'PyTorch and LLMs',
            url: 'https://remoteok.com/remote-jobs/88',
            date: new Date().toISOString(),
          },
        ]),
        { status: 200 },
      );
    };

    const reg = createDefaultSourceRegistry(guard, mockFetch);
    expect(reg.list().some((s) => s.id === 'arbeitnow')).toBe(true);
    expect(reg.list().some((s) => s.id === 'himalayas')).toBe(true);
    expect(reg.list().some((s) => s.id === 'jobicy')).toBe(true);
    expect(reg.list().some((s) => s.id === 'remoteok')).toBe(true);

    const combined = await reg.fetchEnabled(['arbeitnow', 'himalayas', 'jobicy', 'remoteok'], {
      lookbackHours: 48,
      keywords: [],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });

    // Arbeitnow + Himalayas share (Acme Cloud, Full Stack Engineer) -> deduped to 1 + 1 + 1 = 3
    expect(combined.errors).toHaveLength(0);
    expect(combined.jobs).toHaveLength(3);
    expect(new ArbeitnowSource(guard, mockFetch).id).toBe('arbeitnow');
    expect(new HimalayasSource(guard, mockFetch).id).toBe('himalayas');
    expect(new JobicySource(guard, mockFetch).id).toBe('jobicy');
    expect(new RemoteOkSource(guard, mockFetch).id).toBe('remoteok');

    const tenDaysAgo = Date.parse(parseRelativePostedAt('Posted 10 days ago · Bengaluru'));
    const diffDays = (Date.now() - tenDaysAgo) / 86_400_000;
    expect(diffDays).toBeGreaterThan(9.5);
    expect(diffDays).toBeLessThan(10.5);
  });

  it('produces deterministic, bounded, variable delays in seeded Pacer and enforces budgets', () => {
    const guard = new PolicyGuard();
    const fakeStore = new Map<string, unknown>();
    const mockSettingsRepo = {
      get: <T>(k: string) => fakeStore.get(k) as T | undefined,
      set: (k: string, v: unknown) => {
        fakeStore.set(k, v);
      },
    };

    const pacerA = new Pacer({
      siteId: 'cuttshort',
      seed: 42,
      policyGuard: guard,
      settingsRepo: mockSettingsRepo as never,
    });
    const pacerB = new Pacer({
      siteId: 'cuttshort',
      seed: 42,
      policyGuard: guard,
      settingsRepo: mockSettingsRepo as never,
    });

    const seqA = Array.from({ length: 8 }, (_, i) => pacerA.computeScrollPauseMs(i % 4));
    const seqB = Array.from({ length: 8 }, (_, i) => pacerB.computeScrollPauseMs(i % 4));
    expect(seqA).toEqual(seqB); // deterministic for identical seed
    expect(new Set(seqA).size).toBeGreaterThan(2); // shows real variation
    for (const ms of seqA) {
      expect(ms).toBeGreaterThanOrEqual(PACING_HARD_FLOORS.minScrollPauseMs);
    }

    // Slow mode 2x doubles delays cleanly
    const pacer2x = new Pacer({
      siteId: 'cuttshort',
      seed: 42,
      limits: { slowModeMultiplier: 2 },
      policyGuard: guard,
    });
    const shortRead1x = pacerA.computeReadTimeMs(100);
    const shortRead2x = pacer2x.computeReadTimeMs(100);
    const longRead1x = new Pacer({
      siteId: 'cuttshort',
      seed: 42,
      policyGuard: guard,
    }).computeReadTimeMs(4000);
    expect(longRead1x).toBeGreaterThan(shortRead1x);
    expect(shortRead2x).toBeGreaterThan(shortRead1x);

    // Backoff scales exponentially and stops on 3rd consecutive error
    const b1 = pacerA.recordErrorAndBackoff();
    const b2 = pacerA.recordErrorAndBackoff();
    const b3 = pacerA.recordErrorAndBackoff();
    expect(b2.backoffMs).toBeGreaterThan(b1.backoffMs);
    expect(b1.shouldAbort).toBe(false);
    expect(b3.shouldAbort).toBe(true);

    // Active-hours window blocks collection when current hour falls outside
    let fixedNow = new Date('2026-12-08T03:00:00Z').getTime();
    const hourNow = new Date(fixedNow).getHours();
    const outsideStart = (hourNow + 2) % 24;
    const outsideEnd = (hourNow + 4) % 24;
    const blockedHoursPacer = new Pacer({
      siteId: 'naukri',
      seed: 7,
      activeHoursStart: outsideStart,
      activeHoursEnd: outsideEnd,
      nowFn: () => fixedNow,
    });
    expect(blockedHoursPacer.startSession().stopReason).toBe('outside_active_hours');

    // Session max_pages + daily_cap budgets
    const budgetPacer = new Pacer({
      siteId: 'linkedin',
      seed: 9,
      limits: { maxPagesPerSession: 2, dailyMaxPages: 2 },
      settingsRepo: mockSettingsRepo as never,
      nowFn: () => fixedNow,
    });
    expect(budgetPacer.startSession().allowed).toBe(true);
    expect(budgetPacer.recordPageVisit()).toBeNull();
    expect(budgetPacer.recordPageVisit()).toBeNull();
    expect(budgetPacer.recordPageVisit()).toBe('daily_cap');
    budgetPacer.endSession(true);
    // Cooldown triggers immediately after maxPagesPerSession is hit
    expect(budgetPacer.startSession().stopReason).toBe('session_cooldown');
    // Advancing past the cooldown window reveals daily_cap enforcement for the same day
    fixedNow += 35 * 60_000;
    expect(budgetPacer.startSession().stopReason).toBe('daily_cap');

    // RNG sanity
    const rng = createSeededRng(123);
    const vals = [rng(), rng(), rng()];
    expect(vals.every((v) => v >= 0 && v < 1)).toBe(true);
  });

  it('builds verified search URLs, parses Cutshort/relative dates, and keeps Naukri opt-in off', async () => {
    const liUrl = buildLinkedInSearchUrl({
      keyword: 'Full Stack Developer',
      location: 'Bengaluru',
      lookbackHours: 24,
      pageNum: 2,
    });
    expect(liUrl).toContain('f_TPR=r86400');
    expect(liUrl).toContain('start=25');

    const naukriUrl = buildNaukriSearchUrl({
      keyword: 'Backend Engineer',
      location: 'Bengaluru',
      lookbackHours: 168,
      pageNum: 2,
    });
    expect(naukriUrl).toBe('https://www.naukri.com/backend-engineer-jobs-in-bengaluru-2?jobAge=7');

    // Step 1 regression: Cutshort ?q= directory URL failed; must use SEO slug paths
    const cutUrl = buildCuttshortSearchUrl({
      keyword: 'Full Stack Developer',
      location: 'Bengaluru',
      lookbackHours: 24,
      pageNum: 1,
    });
    expect(cutUrl).toBe('https://cutshort.io/jobs/fullstack-developer-jobs-in-bangalore-bengaluru');
    expect(cutUrl).not.toContain('?q=');

    // Date parser handles Few hours ago + Cutshort "Posted 4 Dec 2026"
    const fewHrs = Date.parse(parseRelativePostedAt('Few hours ago'));
    expect(Date.now() - fewHrs).toBeLessThan(6 * 3_600_000);
    const fixedDate = parseRelativePostedAt('Posted 4 Dec 2026');
    expect(fixedDate.startsWith('2026-12-04')).toBe(true);

    // Opt-in enforcement: Naukri disabled by default returns [] with daily_cap telemetry
    const guard = new PolicyGuard();
    const naukriOff = new NaukriSource(guard, undefined, () => false);
    const res = await naukriOff.fetchRecent({
      lookbackHours: 24,
      keywords: ['Developer'],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });
    expect(res).toHaveLength(0);
    expect(naukriOff.getLastRunStats()?.stopReason).toBe('daily_cap');
  });

  it('plans role synonym discovery queries with negative terms and site experience filters', () => {
    const planned = buildDiscoveryQueries({
      targetRoles: ['AI Engineer', 'ML Engineer'],
      yearsOfExperience: 1,
      excludedTitleKeywords: ['Intern', 'Support Engineer'],
    });
    expect(planned.cleanQueries.length).toBeGreaterThanOrEqual(4);
    expect(planned.cleanQueries).toContain('AI Engineer');
    expect(planned.cleanQueries).toContain('GenAI Engineer');
    expect(planned.negativeTerms).toContain('Senior');
    expect(planned.negativeTerms).toContain('Support Engineer');
    expect(planned.booleanQueries[0]).toContain('-Senior');

    const liExpUrl = buildLinkedInSearchUrl({
      keyword: 'AI Engineer',
      location: 'Bengaluru',
      lookbackHours: 168,
      pageNum: 1,
      yearsOfExperience: 1,
      targetSeniorities: ['entry', 'junior'],
    });
    expect(liExpUrl).toContain('linkedin.com/jobs/search-results/');
    expect(liExpUrl).toContain('f_E=2');
    expect(liExpUrl).toContain('f_SAL=f_SA_id_227001%3A276001');

    const liSeniorUrl = buildLinkedInSearchUrl({
      keyword: 'AI Engineer',
      location: 'Bengaluru',
      lookbackHours: 168,
      pageNum: 1,
      yearsOfExperience: 5,
      targetSeniorities: ['senior'],
    });
    expect(liSeniorUrl).toContain('f_SAL=f_SA_id_227001%3A277001');

    const naukriExpUrl = buildNaukriSearchUrl({
      keyword: 'AI Engineer',
      location: 'Bengaluru',
      lookbackHours: 168,
      pageNum: 1,
      yearsOfExperience: 1,
    });
    expect(naukriExpUrl).toContain('experience=1');
    expect(naukriExpUrl).toContain('jobAge=7');

    const naukriInferredUrl = buildNaukriSearchUrl({
      keyword: 'AI Engineer',
      location: 'Bengaluru',
      lookbackHours: 168,
      pageNum: 1,
      yearsOfExperience: null,
      targetSeniorities: ['entry'],
    });
    expect(naukriInferredUrl).toContain('experience=0');
  });

  it('supports FounditSource and dual Naukri account slots', async () => {
    const guard = new PolicyGuard();
    const foundit = new FounditSource(guard, {
      scrapeFirstPage: async () => [
        {
          url: 'https://www.foundit.in/job/ai-engineer-12345',
          title: 'AI Engineer',
          company: 'FounditCo',
          location: 'Bengaluru',
          snippet: '0-2 years experience. Posted 1 day ago',
        },
      ],
    });
    const founditJobs = await foundit.fetchRecent({
      lookbackHours: 24,
      keywords: ['AI Engineer'],
      locations: ['Bengaluru'],
      config: {
        greenhouseBoards: [],
        leverSites: [],
        ashbyBoards: [],
        adzunaQueries: [],
        careerUrls: [],
      },
    });
    expect(founditJobs).toHaveLength(1);
    expect(founditJobs[0]?.source).toBe('foundit');

    const naukri2 = new NaukriSource(guard, undefined, () => false, {
      id: 'naukri_2',
      name: 'Naukri Account 2',
    });
    expect(naukri2.id).toBe('naukri_2');
  });

  it('preserves jobid in canonicalizeUrl, uses unified location-aware fingerprint, archives raw HTML, and flags card-only JDs', () => {
    // Section 3 #6: jobid must NOT be stripped as a tracking param
    const canon = canonicalizeUrl(
      'https://boards.example.com/apply?jobid=9876&utm_source=linkedin',
    );
    expect(canon).toContain('jobid=9876');
    expect(canon).not.toContain('utm_source');

    // Section 3 #7: unified fingerprint includes location and treats missing location as matching
    const fpBlr = computeJobFingerprint(
      'Acme Technologies Pvt Ltd',
      'AI Engineer (Remote)',
      'Bengaluru',
    );
    const fpMum = computeJobFingerprint('Acme', 'AI Engineer', 'Mumbai');
    expect(fpBlr).not.toBe(fpMum);
    expect(locationsMatchForDedupe('Bengaluru', '')).toBe(true);
    expect(locationsMatchForDedupe('Bengaluru', 'Mumbai')).toBe(false);

    // Card-only JD guard & raw HTML archiving
    expect(isCardOnlyWithoutJd('Apply now')).toBe(true);
    expect(
      isCardOnlyWithoutJd('We are hiring an AI Engineer with Python, RAG, and FastAPI experience.'),
    ).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-jd-html-'));
    try {
      const savedPath = archiveRawJdHtml(tmpDir, '<html><body><p>Full JD text</p></body></html>');
      expect(fs.existsSync(savedPath)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
