import { describe, expect, it } from 'vitest';
import type { Job } from '@jobpilot/shared';
import {
  arePreferredCitiesActive,
  togglePreferredCitiesFilter,
} from '../components/LocationFilterBar.js';
import { EMPTY_TIMELINE_FILTER } from './date-filter.js';
import {
  type ApprovalFilterCriteria,
  type ApprovalItem,
  filterAndSortApprovals,
} from './approval-filters.js';

function makeItem(overrides: {
  id: string;
  status?: ApprovalItem['status'];
  requestedAt: string;
  fetchedAt: string;
  postedAt?: string | null;
  location?: string;
  remote?: boolean;
  source?: string;
  score?: number;
}): ApprovalItem {
  const job: Job = {
    id: `job-${overrides.id}`,
    source: overrides.source ?? 'linkedin',
    externalId: `ext-${overrides.id}`,
    url: `https://example.com/jobs/${overrides.id}`,
    company: 'Acme AI',
    title: 'AI Engineer',
    location: overrides.location ?? 'Bengaluru (On-site)',
    remote: overrides.remote ?? false,
    description: 'AI Engineer role',
    salaryText: null,
    postedAt: overrides.postedAt ?? overrides.fetchedAt,
    fetchedAt: overrides.fetchedAt,
    dedupeHash: `hash-${overrides.id}`,
    status: 'pending_approval',
    searchQuery: 'AI Engineer',
  };
  return {
    id: overrides.id,
    jobId: job.id,
    channel: 'dashboard',
    status: overrides.status ?? 'pending',
    messageRef: null,
    requestedAt: overrides.requestedAt,
    decidedAt: null,
    job,
    score: {
      id: `sc-${overrides.id}`,
      jobId: job.id,
      resumeId: 'res-1',
      score: overrides.score ?? 80,
      reasons: [],
      hardMismatches: [],
      model: 'gemini',
      createdAt: overrides.requestedAt,
    },
  };
}

const baseCriteria: ApprovalFilterCriteria = {
  search: '',
  locationFilter: '',
  remoteFilter: 'all',
  statusFilter: '',
  selectedPortals: [],
  foundTimeline: EMPTY_TIMELINE_FILTER,
  listedTimeline: EMPTY_TIMELINE_FILTER,
  minScore: '',
  sortBy: 'score',
};

describe('approval filters', () => {
  // 2026-12-10T23:05:15+05:30 local IST
  const nowMs = Date.parse('2026-12-10T23:05:15+05:30');

  it('matches Fetched Today and Fetched Yesterday by job fetchedAt OR approval requestedAt', () => {
    const fetchedToday = makeItem({
      id: 'today',
      fetchedAt: '2026-12-10T06:00:00.000Z',
      requestedAt: '2026-12-10T06:05:00.000Z',
    });
    const fetchedDec8QueuedYesterdayIst = makeItem({
      id: 'yest-queued',
      fetchedAt: '2026-12-08T15:24:00.000Z', // Dec 8 20:54 IST
      requestedAt: '2026-12-08T21:07:00.000Z', // Dec 9 02:37 IST (Yesterday)
    });
    const olderDec8 = makeItem({
      id: 'dec8',
      status: 'expired',
      fetchedAt: '2026-12-08T09:21:00.000Z',
      requestedAt: '2026-12-08T09:22:00.000Z',
    });

    const items = [fetchedToday, fetchedDec8QueuedYesterdayIst, olderDec8];

    const todayOnly = filterAndSortApprovals(
      items,
      { ...baseCriteria, foundTimeline: { preset: 'today', fromDate: '', toDate: '' } },
      nowMs,
    );
    expect(todayOnly.map((x) => x.id)).toEqual(['today']);

    const yesterdayOnly = filterAndSortApprovals(
      items,
      { ...baseCriteria, foundTimeline: { preset: 'yesterday', fromDate: '', toDate: '' } },
      nowMs,
    );
    expect(yesterdayOnly.map((x) => x.id)).toEqual(['yest-queued']);
  });

  it('filters My Cities accurately including aliases and spacing-insensitive token toggling', () => {
    const preferred = ['bengaluru', 'gurugram', 'mumbai', 'noida'];
    expect(arePreferredCitiesActive('bengaluru,gurugram,mumbai,noida', preferred)).toBe(true);
    expect(arePreferredCitiesActive('India, bengaluru, gurugram, mumbai, noida', preferred)).toBe(
      true,
    );

    const toggledOn = togglePreferredCitiesFilter('India', preferred);
    expect(arePreferredCitiesActive(toggledOn, preferred)).toBe(true);
    expect(togglePreferredCitiesFilter(toggledOn, preferred)).toBe('India');

    const blr = makeItem({
      id: 'blr',
      fetchedAt: '2026-12-08T15:24:00.000Z',
      requestedAt: '2026-12-08T21:07:00.000Z',
      location: 'Greater Bengaluru Area (Hybrid)',
    });
    const ggn = makeItem({
      id: 'ggn',
      fetchedAt: '2026-12-08T15:24:00.000Z',
      requestedAt: '2026-12-08T21:07:00.000Z',
      location: 'Gurgaon',
    });
    const sf = makeItem({
      id: 'sf',
      status: 'expired',
      fetchedAt: '2026-12-07T10:30:00.000Z',
      requestedAt: '2026-12-07T10:32:00.000Z',
      location: 'San Francisco, CA',
    });

    const filtered = filterAndSortApprovals(
      [blr, ggn, sf],
      { ...baseCriteria, locationFilter: togglePreferredCitiesFilter('', preferred) },
      nowMs,
    );
    expect(filtered.map((x) => x.id)).toEqual(['blr', 'ggn']);
  });
});
