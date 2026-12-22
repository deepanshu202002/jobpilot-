import { describe, expect, it } from 'vitest';
import {
  SourceRegistry,
  cleanJobFieldText,
  collapseDuplicatedHalf,
  computeDedupeHash,
  formatFriendlyPostedDate,
  parsePostedDateWithText,
  validateJobForMessage,
} from './index.js';

describe('Phase 1: Job Normalization, Validation, and Friendly Posted Dates', () => {
  it('cleans polluted and duplicated job titles from exact observed examples without breaking valid words', () => {
    expect(cleanJobFieldText('(Verified job)AWS Cloud Engineer', 'title')).toBe(
      'AWS Cloud Engineer',
    );
    expect(cleanJobFieldText('Applied Scientist IIApplied Scientist II', 'title')).toBe(
      'Applied Scientist II',
    );
    expect(
      cleanJobFieldText('Full Stack Web Developer – React / Node.js (Verified job)', 'title'),
    ).toBe('Full Stack Web Developer – React / Node.js');
    expect(
      cleanJobFieldText('Senior ML Engineer with verification - Promoted · Easy Apply', 'title'),
    ).toBe('Senior ML Engineer');
    expect(cleanJobFieldText('Backend Engineer\u200B(Verified job)\u0007', 'title')).toBe(
      'Backend Engineer',
    );
    expect(cleanJobFieldText('Platform Engineer - Actively recruiting', 'title')).toBe(
      'Platform Engineer',
    );
    expect(cleanJobFieldText('Product Analyst · Be an early applicant', 'title')).toBe(
      'Product Analyst',
    );

    // Must preserve genuine compound/technical words and words like "Applied" in "Applied Scientist"
    expect(cleanJobFieldText('PostgreSQL & TypeScript DevOps Engineer', 'title')).toBe(
      'PostgreSQL & TypeScript DevOps Engineer',
    );
    expect(collapseDuplicatedHalf('SwiggySwiggy')).toBe('Swiggy');
    expect(cleanJobFieldText('Bengaluru, Bengaluru, India', 'location')).toBe('Bengaluru, India');
  });

  it('computes identical dedupe_hash for clean vs badge-polluted titles', () => {
    const clean = computeDedupeHash(
      'Lakshya Software',
      'AWS Cloud Engineer',
      'Remote',
      'https://www.linkedin.com/jobs/view/4494872751/?trackingId=abc',
    );
    const polluted = computeDedupeHash(
      'Lakshya Software',
      '(Verified job)AWS Cloud Engineer',
      'Remote, Remote',
      'https://www.linkedin.com/jobs/view/4494872751',
    );
    expect(clean).toBe(polluted);
  });

  it('parses source_posted_text strictly and formats timezone-aware friendly dates', () => {
    const nowMs = Date.parse('2026-12-18T00:30:00+05:30'); // 2026-12-17T19:00:00Z in UTC!

    const todayIst = parsePostedDateWithText('Posted today', nowMs);
    expect(todayIst.postedAt).toBeTruthy();
    expect(todayIst.sourcePostedText).toBe('Posted today');
    expect(
      formatFriendlyPostedDate(todayIst.postedAt, todayIst.sourcePostedText, 'Asia/Kolkata', nowMs),
    ).toBe('posted today');
    // Notice calendar-day awareness across UTC vs Asia/Kolkata
    const utcMorningPosted = '2026-12-17T19:15:00.000Z'; // Dec 18 00:45 IST -> today in IST, Dec 17 in UTC
    expect(
      formatFriendlyPostedDate(
        utcMorningPosted,
        null,
        'Asia/Kolkata',
        Date.parse('2026-12-18T12:00:00+05:30'),
      ),
    ).toBe('posted today');

    const twoDays = parsePostedDateWithText('2 days ago', nowMs);
    expect(twoDays.sourcePostedText).toBe('2 days ago');
    expect(
      formatFriendlyPostedDate(twoDays.postedAt, twoDays.sourcePostedText, 'Asia/Kolkata', nowMs),
    ).toBe('posted 2 days ago');

    // Missing/unparseable date must NOT fabricate today's timestamp
    const missing = parsePostedDateWithText('Apply now for exciting role', nowMs);
    expect(missing.postedAt).toBeNull();
    expect(missing.sourcePostedText).toBeNull();

    // Implausible date (e.g., 2015 or year 2099) rejected
    expect(parsePostedDateWithText('2015-01-01').postedAt).toBeNull();
    expect(parsePostedDateWithText('2099-05-01').postedAt).toBeNull();
  });

  it('validates completeness before message eligibility and marks invalid items incomplete in SourceRegistry', async () => {
    expect(
      validateJobForMessage({
        title: 'AI Engineer',
        company: 'Acme AI',
        url: 'https://example.com/jobs/1',
        postedAt: new Date().toISOString(),
      }).valid,
    ).toBe(true);

    expect(
      validateJobForMessage({
        title: 'AI Engineer',
        company: 'Employer',
        url: 'https://example.com/jobs/1',
        postedAt: new Date().toISOString(),
      }),
    ).toMatchObject({ valid: false });

    expect(
      validateJobForMessage({
        title: 'AI Engineer',
        company: 'Acme AI',
        url: 'https://example.com/jobs/1',
        postedAt: null,
      }),
    ).toMatchObject({ valid: false, reason: 'missing posted date' });

    const reg = new SourceRegistry();
    reg.register({
      id: 'stub-src',
      name: 'Stub',
      allowedHosts: ['example.com'],
      fetchRecent: async () => [
        {
          source: 'stub-src',
          externalId: '1',
          url: 'https://example.com/jobs/1',
          company: 'SwiggySwiggy',
          title: '(Verified job)Applied Scientist IIApplied Scientist II',
          location: 'Bengaluru, Bengaluru',
          remote: false,
          description: 'Build ML systems',
          salaryText: null,
          postedAt: new Date().toISOString(),
          dedupeHash: 'raw-1',
        },
        {
          source: 'stub-src',
          externalId: '2',
          url: 'https://example.com/jobs/2',
          company: 'Employer',
          title: 'Missing Date Role',
          location: 'Remote',
          remote: true,
          description: 'No posted date here',
          salaryText: null,
          postedAt: null,
          dedupeHash: 'raw-2',
        },
      ],
    });

    const out = await reg.fetchEnabled(['stub-src'], {
      lookbackHours: 24,
      keywords: [],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });
    expect(out.jobs).toHaveLength(2);
    expect(out.jobs[0]!.company).toBe('Swiggy');
    expect(out.jobs[0]!.title).toBe('Applied Scientist II');
    expect(out.jobs[0]!.location).toBe('Bengaluru');
    expect(out.jobs[0]!.status).toBe('new');
    expect(out.jobs[1]!.status).toBe('incomplete');
  });

  it('reconciles SourceRegistry telemetry newJobs and duplicates with collapsed cross-source dedupe counts', async () => {
    const reg = new SourceRegistry();
    reg.register({
      id: 'src-a',
      name: 'Source A',
      allowedHosts: ['example.com'],
      fetchRecent: async () => [
        {
          source: 'src-a',
          externalId: 'a1',
          url: 'https://example.com/jobs/101',
          company: 'Acme Labs',
          title: 'Junior AI Engineer',
          location: 'Bengaluru',
          remote: false,
          description: 'Entry role',
          salaryText: null,
          postedAt: new Date().toISOString(),
          dedupeHash: 'h1',
        },
      ],
      getLastRunStats: () => ({
        siteId: 'src-a',
        pagesVisited: 2,
        scrollGestures: 5,
        cardsSeen: 10,
        newJobs: 1,
        duplicates: 0,
        browsingSeconds: 4,
        stopReason: 'exhausted',
      }),
    });
    reg.register({
      id: 'src-b',
      name: 'Source B',
      allowedHosts: ['other.com'],
      fetchRecent: async () => [
        {
          source: 'src-b',
          externalId: 'b1',
          url: 'https://other.com/jobs/101',
          company: 'Acme Labs',
          title: 'Junior AI Engineer',
          location: 'Bengaluru',
          remote: false,
          description: 'Duplicate cross-source posting',
          salaryText: null,
          postedAt: new Date().toISOString(),
          dedupeHash: 'h2',
        },
      ],
      getLastRunStats: () => ({
        siteId: 'src-b',
        pagesVisited: 1,
        scrollGestures: 2,
        cardsSeen: 4,
        newJobs: 1,
        duplicates: 0,
        browsingSeconds: 2,
        stopReason: 'exhausted',
      }),
    });

    const out = await reg.fetchEnabled(['src-a', 'src-b'], {
      lookbackHours: 24,
      keywords: [],
      config: { greenhouseBoards: [], leverSites: [], ashbyBoards: [] },
    });
    expect(out.jobs).toHaveLength(1);
    const totalTelemetryNew = Object.values(out.telemetry).reduce((s, t) => s + t.newJobs, 0);
    expect(totalTelemetryNew).toBe(out.jobs.length);
    expect(out.telemetry['src-b']?.newJobs).toBe(0);
    expect(out.telemetry['src-b']?.duplicates).toBe(1);
  });
});
