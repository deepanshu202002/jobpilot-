import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, Eye, Sparkles, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { APPROVAL_STATUSES, type Approval, type Job, type JobScore } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Banner } from '../components/ui/Banner.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Checkbox } from '../components/ui/Checkbox.js';
import { Drawer } from '../components/ui/Drawer.js';
import { Input } from '../components/ui/Input.js';
import { DateTimelineFilter } from '../components/DateTimelineFilter.js';
import {
  LocationFilterBar,
  arePreferredCitiesActive,
  togglePreferredCitiesFilter,
} from '../components/LocationFilterBar.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { filterAndSortApprovals } from '../lib/approval-filters.js';
import {
  EMPTY_TIMELINE_FILTER,
  type TimelineFilterValue,
  isTimelineFilterActive,
} from '../lib/date-filter.js';
import { useUiStore } from '../store/ui.js';

export function ApprovalsPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [search, setSearch] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [remoteFilter, setRemoteFilter] = useState<'all' | 'remote' | 'onsite'>('all');
  const [statusFilter, setStatusFilter] = useState<Approval['status'] | ''>('');
  const [selectedPortals, setSelectedPortals] = useState<string[]>([]);
  const [foundTimeline, setFoundTimeline] = useState<TimelineFilterValue>(EMPTY_TIMELINE_FILTER);
  const [listedTimeline, setListedTimeline] = useState<TimelineFilterValue>(EMPTY_TIMELINE_FILTER);
  const [minScore, setMinScore] = useState('');
  const [sortBy, setSortBy] = useState<'score' | 'requestedAt' | 'fetchedAt' | 'postedAt'>('score');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drawerItem, setDrawerItem] = useState<(Approval & { job: Job | null; score: JobScore | null }) | null>(null);

  const permQuery = useQuery({
    queryKey: ['permissions'],
    queryFn: apiClient.getPermissions,
  });

  const approvalsQuery = useQuery({
    queryKey: ['approvals'],
    queryFn: () => apiClient.getApprovals(),
  });

  const sourcesQuery = useQuery({
    queryKey: ['sources'],
    queryFn: apiClient.getSources,
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const decideMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approved' | 'skipped' }) =>
      apiClient.decideApproval(id, decision),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['applications'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({
        title: `Application ${res.approval.status}`,
        variant: res.approval.status === 'approved' ? 'success' : 'info',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Decision failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const bulkApproveMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await apiClient.decideApproval(id, 'approved');
      }
      return ids.length;
    },
    onSuccess: (count) => {
      setSelectedIds([]);
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['applications'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({ title: `Approved ${count} selected application(s)`, variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Bulk approve failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const bulkSkipMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await apiClient.decideApproval(id, 'skipped');
      }
      return ids.length;
    },
    onSuccess: (count) => {
      setSelectedIds([]);
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({ title: `Skipped ${count} approval(s)`, variant: 'info' });
    },
  });

  const all = useMemo(() => approvalsQuery.data?.approvals ?? [], [approvalsQuery.data]);

  const filtered = useMemo(
    () =>
      filterAndSortApprovals(all, {
        search,
        locationFilter,
        remoteFilter,
        statusFilter,
        selectedPortals,
        foundTimeline,
        listedTimeline,
        minScore,
        sortBy,
      }),
    [
      all,
      foundTimeline,
      listedTimeline,
      locationFilter,
      minScore,
      remoteFilter,
      search,
      selectedPortals,
      sortBy,
      statusFilter,
    ],
  );

  if (approvalsQuery.isLoading) return <Skeleton className="h-64" />;
  if (approvalsQuery.isError) {
    return (
      <ErrorState
        message={approvalsQuery.error.message}
        onRetry={() => void approvalsQuery.refetch()}
      />
    );
  }

  const pending = filtered.filter((a) => a.status === 'pending');
  const decided = filtered.filter((a) => a.status !== 'pending');
  const totalPending = all.filter((a) => a.status === 'pending').length;
  const totalDecided = all.filter((a) => a.status !== 'pending').length;

  const preferredCities = prefsQuery.data?.preferences.locations ?? [];
  const usingPreferredCities = arePreferredCitiesActive(locationFilter, preferredCities);
  const showPendingCard = !statusFilter || statusFilter === 'pending';
  const showDecidedCard = statusFilter !== 'pending' && (totalDecided > 0 || decided.length > 0);
  const hasActiveFilters = Boolean(
    search ||
    locationFilter ||
    remoteFilter !== 'all' ||
    statusFilter ||
    selectedPortals.length > 0 ||
    isTimelineFilterActive(foundTimeline) ||
    isTimelineFilterActive(listedTimeline) ||
    minScore,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-fg">
            Approvals Queue ({pending.length}
            {hasActiveFilters ? ` matching / ${totalPending} total` : ''} pending)
          </h1>
          <p className="text-xs text-fg-muted">
            Matched jobs awaiting your review. Filter by portal, city, work mode, or score below.
          </p>
        </div>
        {pending.length > 0 && hasActiveFilters && (
          <Button
            variant="secondary"
            size="sm"
            loading={bulkSkipMutation.isPending}
            onClick={() => bulkSkipMutation.mutate(pending.map((p) => p.id))}
          >
            <X className="h-3.5 w-3.5" />
            Skip Filtered ({pending.length})
          </Button>
        )}
      </div>

      {permQuery.data && (
        <Banner
          variant={permQuery.data.effectiveGrant.paused ? 'warning' : 'info'}
          title={permQuery.data.modeLabel}
          actions={
            <Link to="/permissions" className="font-medium text-accent hover:underline">
              Manage mode & caps
            </Link>
          }
        >
          Daily cap: {permQuery.data.effectiveGrant.dailyApplicationCap}/day · Items are numbered
          just like your iMessage digest so you can review or bulk approve cleanly.
        </Banner>
      )}

      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent/40 bg-accent/10 px-4 py-2.5 text-xs">
          <span className="font-medium text-fg">
            {selectedIds.length} approval{selectedIds.length === 1 ? '' : 's'} selected
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={bulkApproveMutation.isPending}
              onClick={() => bulkApproveMutation.mutate(selectedIds)}
            >
              <Check className="h-3.5 w-3.5" />
              Approve all selected ({selectedIds.length})
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={bulkSkipMutation.isPending}
              onClick={() => bulkSkipMutation.mutate(selectedIds)}
            >
              Skip selected
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
              Clear
            </Button>
          </div>
        </div>
      )}

      <Card>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {preferredCities.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setLocationFilter((prev) => togglePreferredCitiesFilter(prev, preferredCities))
              }
              className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
                usingPreferredCities
                  ? 'border-accent bg-accent/15 text-fg'
                  : 'border-border bg-surface text-fg-muted hover:text-fg'
              }`}
            >
              {usingPreferredCities
                ? `✓ My Cities (${preferredCities.join(', ')})`
                : `My Cities (${preferredCities.join(', ')})`}
            </button>
          )}

          <button
            type="button"
            onClick={() => setRemoteFilter((prev) => (prev === 'remote' ? 'all' : 'remote'))}
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              remoteFilter === 'remote'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {remoteFilter === 'remote' ? '✓ Remote Only' : 'Remote Only'}
          </button>

          <button
            type="button"
            onClick={() => setMinScore((prev) => (prev === '85' ? '' : '85'))}
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              minScore === '85'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {minScore === '85' ? '✓ Score >= 85%' : 'Score >= 85%'}
          </button>

          <button
            type="button"
            onClick={() =>
              setFoundTimeline((prev) =>
                prev.preset === 'today'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: 'today', fromDate: '', toDate: '' },
              )
            }
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              foundTimeline.preset === 'today'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {foundTimeline.preset === 'today' ? '✓ Fetched Today' : 'Fetched Today'}
          </button>

          <button
            type="button"
            onClick={() =>
              setFoundTimeline((prev) =>
                prev.preset === 'yesterday'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: 'yesterday', fromDate: '', toDate: '' },
              )
            }
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              foundTimeline.preset === 'yesterday'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {foundTimeline.preset === 'yesterday' ? '✓ Fetched Yesterday' : 'Fetched Yesterday'}
          </button>

          <button
            type="button"
            onClick={() =>
              setFoundTimeline((prev) =>
                prev.preset === '7'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: '7', fromDate: '', toDate: '' },
              )
            }
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              foundTimeline.preset === '7'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {foundTimeline.preset === '7' ? '✓ Fetched Last 7 Days' : 'Fetched Last 7 Days'}
          </button>

          <button
            type="button"
            onClick={() =>
              setListedTimeline((prev) =>
                prev.preset === 'today'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: 'today', fromDate: '', toDate: '' },
              )
            }
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              listedTimeline.preset === 'today'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {listedTimeline.preset === 'today' ? '✓ Posted Today' : 'Posted Today'}
          </button>

          <button
            type="button"
            onClick={() =>
              setListedTimeline((prev) =>
                prev.preset === '7'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: '7', fromDate: '', toDate: '' },
              )
            }
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              listedTimeline.preset === '7'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {listedTimeline.preset === '7' ? '✓ Posted Last 7 Days' : 'Posted Last 7 Days'}
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setLocationFilter('');
                setRemoteFilter('all');
                setStatusFilter('');
                setSelectedPortals([]);
                setFoundTimeline(EMPTY_TIMELINE_FILTER);
                setListedTimeline(EMPTY_TIMELINE_FILTER);
                setMinScore('');
              }}
              className="rounded-sm border border-border px-2.5 py-1 text-xs text-fg-muted hover:text-fg"
            >
              Clear All Filters
            </button>
          )}
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-fg-muted">Portals:</span>
          {(sourcesQuery.data?.sources ?? []).map((s) => {
            const active = selectedPortals.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() =>
                  setSelectedPortals((prev) =>
                    prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id],
                  )
                }
                className={`rounded-sm border px-2 py-0.5 text-[11px] transition-colors ${
                  active
                    ? 'border-accent bg-accent/15 font-medium text-fg'
                    : 'border-border bg-surface text-fg-muted hover:text-fg'
                }`}
              >
                {active ? '✓ ' : ''}
                {s.name}
              </button>
            );
          })}
        </div>

        <LocationFilterBar
          value={locationFilter}
          preferredCities={preferredCities}
          hidePreferredButton
          onChange={setLocationFilter}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Input
            placeholder="Search role, company..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Input
            placeholder="City / Country (e.g. India, Hyderabad, Chennai)"
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
          />
          <select
            aria-label="Filter approvals by work mode"
            value={remoteFilter}
            onChange={(e) => setRemoteFilter(e.target.value as 'all' | 'remote' | 'onsite')}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="all">All Work Modes</option>
            <option value="remote">Remote Only</option>
            <option value="onsite">Onsite / Hybrid</option>
          </select>
          <select
            aria-label="Filter approvals by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as Approval['status'] | '')}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="">All Statuses</option>
            {APPROVAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <Input
              type="number"
              min={0}
              max={100}
              placeholder="Min %"
              value={minScore}
              onChange={(e) => setMinScore(e.target.value)}
            />
            <select
              aria-label="Sort approvals"
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as 'score' | 'requestedAt' | 'fetchedAt' | 'postedAt')
              }
              className="h-9 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
            >
              <option value="score">Score</option>
              <option value="requestedAt">Newest Requested</option>
              <option value="fetchedAt">Newest Found</option>
              <option value="postedAt">Newest Listed</option>
            </select>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border pt-3 lg:grid-cols-2">
          <DateTimelineFilter
            label="Came in JobPilot"
            selectAriaLabel="Filter approvals by job found timeline"
            fromAriaLabel="Approvals found timeline from date"
            toAriaLabel="Approvals found timeline to date"
            value={foundTimeline}
            onChange={setFoundTimeline}
          />
          <DateTimelineFilter
            label="Job Posted Timeline"
            selectAriaLabel="Filter approvals by job posted timeline"
            fromAriaLabel="Approvals posted timeline from date"
            toAriaLabel="Approvals posted timeline to date"
            includeExtendedRanges
            value={listedTimeline}
            onChange={setListedTimeline}
          />
        </div>
      </Card>

      {showPendingCard && (
        <Card title="Awaiting Your Decision">
          {pending.length === 0 ? (
            <EmptyState
              title={
                hasActiveFilters
                  ? 'No pending approvals match your filters'
                  : 'No pending approvals'
              }
              description={
                hasActiveFilters
                  ? 'Try clearing or widening one of your filters above.'
                  : 'Scored jobs with verified tailored documents appear here and in iMessage / Telegram.'
              }
            />
          ) : (
            <div className="space-y-2.5">
              {pending.map((item, idx) => {
                const checked = selectedIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-bg p-3 transition-colors duration-fast ease-standard hover:border-accent/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <Checkbox
                        aria-label={`Select item ${idx + 1}`}
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked
                              ? [...prev, item.id]
                              : prev.filter((x) => x !== item.id),
                          )
                        }
                      />
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-pill bg-surface-muted font-mono text-xs font-semibold text-fg">
                        {idx + 1}
                      </span>
                      <ScoreRing score={item.score?.score} size={40} />
                      <div className="min-w-0">
                        {item.job ? (
                          <Link
                            to={`/jobs/${item.job.id}`}
                            className="text-sm font-semibold text-fg hover:text-accent"
                          >
                            {item.job.title} — {item.job.company}
                          </Link>
                        ) : (
                          <span className="text-sm font-semibold">Job {item.jobId}</span>
                        )}
                        <p className="text-xs text-fg-muted">
                          {item.job?.location || 'Unspecified'}
                          {item.job?.remote ? ' · Remote' : ''} · {item.job?.source ?? 'unknown'} ·
                          Queued: {new Date(item.requestedAt).toLocaleDateString()}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDrawerItem(item)}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Details
                      </Button>
                      {item.job && (
                        <Link
                          to={`/jobs/${item.job.id}#tailored-preview`}
                          className="inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-surface-muted"
                        >
                          <Sparkles className="h-3 w-3 text-accent" />
                          Edit
                        </Link>
                      )}
                      {item.job && (
                        <a
                          href={item.job.url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="Open job link"
                          className="rounded p-1.5 text-fg-muted hover:bg-surface-muted"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </a>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={decideMutation.isPending}
                        onClick={() => decideMutation.mutate({ id: item.id, decision: 'skipped' })}
                      >
                        <X className="h-3.5 w-3.5" />
                        Skip
                      </Button>
                      <Button
                        size="sm"
                        loading={decideMutation.isPending}
                        onClick={() => decideMutation.mutate({ id: item.id, decision: 'approved' })}
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {showDecidedCard && (
        <Card
          title={`Recent Decisions (${decided.length}${
            hasActiveFilters ? ` matching / ${totalDecided} total` : ''
          })`}
        >
          {decided.length === 0 ? (
            <EmptyState
              title="No past decisions match your filters"
              description="Try widening or clearing one of the filters above."
            />
          ) : (
            <div className="space-y-2">
              {decided.slice(0, 30).map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    {item.job ? (
                      <Link
                        to={`/jobs/${item.job.id}`}
                        className="font-medium text-fg hover:text-accent"
                      >
                        {item.job.title} @ {item.job.company}
                      </Link>
                    ) : (
                      <span>{item.jobId}</span>
                    )}
                    <p className="text-[11px] text-fg-muted">
                      {item.job?.location || 'Unspecified'}
                      {item.job?.remote ? ' · Remote' : ''} · {item.job?.source ?? 'unknown'} ·
                      Found:{' '}
                      {item.job?.fetchedAt
                        ? new Date(item.job.fetchedAt).toLocaleDateString()
                        : new Date(item.requestedAt).toLocaleDateString()}{' '}
                      · Queued: {new Date(item.requestedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <Badge
                    variant={
                      item.status === 'approved'
                        ? 'success'
                        : item.status === 'expired'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {item.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Drawer
        open={drawerItem !== null}
        onOpenChange={(open) => {
          if (!open) setDrawerItem(null);
        }}
        title={drawerItem?.job ? `${drawerItem.job.title}` : 'Approval Details'}
        description={
          drawerItem?.job
            ? `${drawerItem.job.company} · ${drawerItem.job.remote ? 'Remote' : drawerItem.job.location}`
            : undefined
        }
        footer={
          drawerItem && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  decideMutation.mutate({ id: drawerItem.id, decision: 'skipped' });
                  setDrawerItem(null);
                }}
              >
                Skip
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  decideMutation.mutate({ id: drawerItem.id, decision: 'approved' });
                  setDrawerItem(null);
                }}
              >
                Approve Apply
              </Button>
            </div>
          )
        }
      >
        {drawerItem && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center gap-3">
              <ScoreRing score={drawerItem.score?.score} size={48} />
              <div>
                <div className="font-semibold text-fg">
                  Match Score: {drawerItem.score?.score ?? '—'}/100
                </div>
                <div className="text-fg-muted">Source: {drawerItem.job?.source ?? 'unknown'}</div>
              </div>
            </div>
            {drawerItem.score?.matchExplanation?.summary && (
              <p className="text-fg">{drawerItem.score.matchExplanation.summary}</p>
            )}
            {(drawerItem.score?.reasons?.length ?? 0) > 0 && (
              <ul className="list-disc space-y-1 pl-4 text-fg-muted">
                {drawerItem.score!.reasons.slice(0, 5).map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
            {(drawerItem.score?.matchExplanation?.missingRequirements?.length ?? 0) > 0 && (
              <div>
                <div className="mb-1 font-semibold text-fg">Missing / gaps</div>
                <div className="flex flex-wrap gap-1">
                  {drawerItem.score!.matchExplanation!.missingRequirements.map((m) => (
                    <Badge key={m} variant="warning">
                      {m}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {drawerItem.job && (
              <Link
                to={`/jobs/${drawerItem.job.id}#tailored-preview`}
                className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
              >
                Open full job detail & tailored diff
                <ExternalLink className="h-3 w-3" />
              </Link>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
