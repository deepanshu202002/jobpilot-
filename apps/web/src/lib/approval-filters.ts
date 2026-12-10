import { type Approval, type Job, type JobScore, matchesLocationFilter } from '@jobpilot/shared';
import {
  type TimelineFilterValue,
  computeTimelineBounds,
  matchesTimestampBounds,
} from './date-filter.js';

export type ApprovalItem = Approval & {
  job: Job | null;
  score: JobScore | null;
};

export interface ApprovalFilterCriteria {
  search: string;
  locationFilter: string;
  remoteFilter: 'all' | 'remote' | 'onsite';
  statusFilter: Approval['status'] | '';
  selectedPortals: readonly string[];
  foundTimeline: TimelineFilterValue;
  listedTimeline: TimelineFilterValue;
  minScore: string;
  sortBy: 'score' | 'requestedAt' | 'fetchedAt' | 'postedAt';
}

/**
 * Filters and sorts approval queue items.
 * For "Fetched / Came in JobPilot" timeline filters, an item matches if either the underlying
 * job's fetchedAt OR the approval's requestedAt falls inside the requested date window.
 */
export function filterAndSortApprovals<T extends ApprovalItem>(
  all: readonly T[],
  criteria: ApprovalFilterCriteria,
  nowMs: number = Date.now(),
): T[] {
  const searchNorm = criteria.search.trim().toLowerCase();
  const minScoreNum = criteria.minScore.trim() !== '' ? Number(criteria.minScore) : null;
  const foundBounds = computeTimelineBounds(criteria.foundTimeline, nowMs);
  const listedBounds = computeTimelineBounds(criteria.listedTimeline, nowMs);

  const list = all.filter((item) => {
    const job = item.job;
    const matchesFoundOrQueued =
      matchesTimestampBounds(job?.fetchedAt, foundBounds) ||
      matchesTimestampBounds(item.requestedAt, foundBounds);
    if (!matchesFoundOrQueued) return false;
    if (!matchesTimestampBounds(job?.postedAt, listedBounds)) return false;
    if (criteria.statusFilter && item.status !== criteria.statusFilter) return false;
    if (
      criteria.selectedPortals.length > 0 &&
      (!job || !criteria.selectedPortals.includes(job.source))
    ) {
      return false;
    }
    if (
      criteria.remoteFilter === 'remote' &&
      (!job || (!job.remote && !/\bremote\b/i.test(job.location)))
    ) {
      return false;
    }
    if (
      criteria.remoteFilter === 'onsite' &&
      job &&
      (job.remote || /\bremote\b/i.test(job.location))
    ) {
      return false;
    }
    if (criteria.locationFilter.trim()) {
      if (!job || !matchesLocationFilter(job.location, job.remote, criteria.locationFilter)) {
        return false;
      }
    }
    if (minScoreNum !== null && !Number.isNaN(minScoreNum)) {
      if ((item.score?.score ?? -1) < minScoreNum) return false;
    }
    if (searchNorm) {
      const hay = `${job?.title ?? ''} ${job?.company ?? ''} ${job?.location ?? ''}`.toLowerCase();
      if (!hay.includes(searchNorm)) return false;
    }
    return true;
  });

  return [...list].sort((a, b) => {
    if (criteria.sortBy === 'score') {
      return (b.score?.score ?? -1) - (a.score?.score ?? -1);
    }
    if (criteria.sortBy === 'fetchedAt') {
      return (b.job?.fetchedAt ?? b.requestedAt).localeCompare(a.job?.fetchedAt ?? a.requestedAt);
    }
    if (criteria.sortBy === 'postedAt') {
      return (b.job?.postedAt ?? b.requestedAt).localeCompare(a.job?.postedAt ?? a.requestedAt);
    }
    return b.requestedAt.localeCompare(a.requestedAt);
  });
}
