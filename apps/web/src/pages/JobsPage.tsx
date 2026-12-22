import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, LayoutGrid, List, SkipForward, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  type ExperienceFilterRange,
  JOB_STATUSES,
  MATCH_DECISION_BANDS,
  MATCH_TIERS,
  SENIORITY_LEVELS,
  type JobStatus,
  type MatchTier,
  inferJobExperienceMeta,
  isLocationRejectedJob,
} from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Checkbox } from '../components/ui/Checkbox.js';
import { Input } from '../components/ui/Input.js';
import { StatusChip } from '../components/ui/StatusChip.js';
import { DateTimelineFilter } from '../components/DateTimelineFilter.js';
import {
  LocationFilterBar,
  arePreferredCitiesActive,
  togglePreferredCitiesFilter,
} from '../components/LocationFilterBar.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import {
  EMPTY_TIMELINE_FILTER,
  type TimelineFilterValue,
  computeTimelineBounds,
  isTimelineFilterActive,
} from '../lib/date-filter.js';
import { useUiStore } from '../store/ui.js';

export function JobsPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [search, setSearch] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [remoteFilter, setRemoteFilter] = useState<'all' | 'remote' | 'onsite'>('all');
  const [relevantOnly, setRelevantOnly] = useState(false);
  const [status, setStatus] = useState<JobStatus | 'rejected_all' | 'non_rejected' | ''>('');
  const [gateFilter, setGateFilter] = useState<'all' | 'passed' | 'rejected' | 'location_rejected'>(
    'all',
  );
  const [seniorityFilter, setSeniorityFilter] = useState('all');
  const [expRangeFilter, setExpRangeFilter] = useState<ExperienceFilterRange>('all');
  const [bandFilter, setBandFilter] = useState<'' | 'apply' | 'review' | 'reject'>('');
  const [matchTierFilter, setMatchTierFilter] = useState<'' | MatchTier>('');
  const [selectedPortals, setSelectedPortals] = useState<string[]>([]);
  const [foundTimeline, setFoundTimeline] = useState<TimelineFilterValue>(EMPTY_TIMELINE_FILTER);
  const [listedTimeline, setListedTimeline] = useState<TimelineFilterValue>(EMPTY_TIMELINE_FILTER);
  const [minScore, setMinScore] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [debouncedLocation, setDebouncedLocation] = useState('');
  const [debouncedMinScore, setDebouncedMinScore] = useState('');
  const [sortBy, setSortBy] = useState<'score' | 'fetchedAt' | 'postedAt' | 'company'>('score');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setDebouncedLocation(locationFilter);
      setDebouncedMinScore(minScore);
    }, 280);
    return () => clearTimeout(t);
  }, [search, locationFilter, minScore]);
  const [page, setPage] = useState(1);
  const [showSources, setShowSources] = useState(false);
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [ghBoards, setGhBoards] = useState('');
  const [leverSites, setLeverSites] = useState('');
  const [ashbyBoards, setAshbyBoards] = useState('');
  const [adzunaQueries, setAdzunaQueries] = useState('');
  const [careerUrls, setCareerUrls] = useState('');
  const [enabledSources, setEnabledSources] = useState<string[]>([
    'remotive',
    'greenhouse',
    'lever',
    'ashby',
  ]);

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const foundBounds = computeTimelineBounds(foundTimeline);
  const listedBounds = computeTimelineBounds(listedTimeline);

  const jobsQuery = useQuery({
    queryKey: [
      'jobs',
      {
        search: debouncedSearch,
        locationFilter: debouncedLocation,
        remoteFilter,
        relevantOnly,
        status,
        gateFilter,
        seniorityFilter,
        expRangeFilter,
        bandFilter,
        matchTierFilter,
        selectedPortals,
        foundTimeline,
        listedTimeline,
        minScore: debouncedMinScore,
        sortBy,
        page,
      },
    ],
    placeholderData: keepPreviousData,
    queryFn: () =>
      apiClient.getJobs({
        search: debouncedSearch || undefined,
        location: debouncedLocation || undefined,
        remote: remoteFilter !== 'all' ? remoteFilter : undefined,
        relevantOnly: relevantOnly || undefined,
        status: status || undefined,
        gate: gateFilter !== 'all' ? gateFilter : undefined,
        seniority: seniorityFilter !== 'all' ? seniorityFilter : undefined,
        expRange: expRangeFilter !== 'all' ? expRangeFilter : undefined,
        band: bandFilter || undefined,
        matchTier: matchTierFilter || undefined,
        source: selectedPortals.length > 0 ? selectedPortals.join(',') : undefined,
        fetchedFrom: foundBounds.from,
        fetchedTo: foundBounds.to,
        postedFrom: listedBounds.from,
        postedTo: listedBounds.to,
        minScore: debouncedMinScore ? Number(debouncedMinScore) : undefined,
        sortBy,
        sortDir: sortBy === 'company' ? 'asc' : 'desc',
        page,
        pageSize: 20,
      }),
  });

  const sourcesQuery = useQuery({
    queryKey: ['sources'],
    queryFn: apiClient.getSources,
  });

  useEffect(() => {
    const cfg = sourcesQuery.data?.config;
    if (cfg) {
      setGhBoards(cfg.greenhouseBoards.join(', '));
      setLeverSites(cfg.leverSites.join(', '));
      setAshbyBoards(cfg.ashbyBoards.join(', '));
      setAdzunaQueries(cfg.adzunaQueries.join(', '));
      setCareerUrls((cfg.careerUrls ?? []).join(', '));
    }
    if (sourcesQuery.data?.enabledSources) {
      setEnabledSources(sourcesQuery.data.enabledSources);
    }
  }, [sourcesQuery.data]);

  const saveSourcesMutation = useMutation({
    mutationFn: () =>
      apiClient.saveSourcesConfig({
        greenhouseBoards: ghBoards
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        leverSites: leverSites
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        ashbyBoards: ashbyBoards
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        adzunaQueries: adzunaQueries
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        careerUrls: careerUrls
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        enabledSources,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sources'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      pushToast({ title: 'Sources & job boards saved', variant: 'success' });
      setShowSources(false);
    },
  });

  const requestApprovalMutation = useMutation({
    mutationFn: (jobId: string) =>
      apiClient.requestJobApproval(jobId, { allowLocationOverride: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({ title: 'Added to Approvals queue', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Unable to add to approvals',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const skipJobMutation = useMutation({
    mutationFn: (jobId: string) => apiClient.skipJob(jobId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({ title: 'Job skipped', variant: 'info' });
    },
  });

  const bulkActionMutation = useMutation({
    mutationFn: async ({ action, ids }: { action: 'approve' | 'skip'; ids: string[] }) => {
      for (const id of ids) {
        if (action === 'approve') {
          await apiClient.requestJobApproval(id, { allowLocationOverride: true });
        } else {
          await apiClient.skipJob(id);
        }
      }
      return ids.length;
    },
    onSuccess: (count, vars) => {
      setSelectedIds([]);
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({
        title:
          vars.action === 'approve'
            ? `Queued ${count} job(s) for approval`
            : `Skipped ${count} job(s)`,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Bulk action failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  if (jobsQuery.isPending) return <Skeleton className="h-64" />;
  if (jobsQuery.isError) {
    return (
      <ErrorState message={jobsQuery.error.message} onRetry={() => void jobsQuery.refetch()} />
    );
  }

  const items = jobsQuery.data?.items ?? [];
  const total = jobsQuery.data?.total ?? 0;
  const preferredCities = prefsQuery.data?.preferences.locations ?? [];
  const usingPreferredCities = arePreferredCitiesActive(locationFilter, preferredCities);
  const activeBoardIds = sourcesQuery.data?.enabledSources ?? [];
  const usingActivePortalsOnly =
    activeBoardIds.length > 0 &&
    selectedPortals.length === activeBoardIds.length &&
    activeBoardIds.every((id) => selectedPortals.includes(id));
  const hasActiveFilters = Boolean(
    search ||
    locationFilter ||
    remoteFilter !== 'all' ||
    relevantOnly ||
    status ||
    gateFilter !== 'all' ||
    seniorityFilter !== 'all' ||
    expRangeFilter !== 'all' ||
    bandFilter ||
    matchTierFilter ||
    selectedPortals.length > 0 ||
    isTimelineFilterActive(foundTimeline) ||
    isTimelineFilterActive(listedTimeline) ||
    minScore,
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-fg">Discovered Jobs ({total})</h1>
          <p className="text-xs text-fg-muted">
            Full feed of fetched listings across all active sources. Only jobs passing your role,
            city, experience, and score checks move to <strong>Approvals</strong> &amp; message
            alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-sm border border-border bg-surface-muted p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              aria-label="Card view"
              className={`inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium ${
                viewMode === 'cards' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Cards
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-label="Table view"
              className={`inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium ${
                viewMode === 'table' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              Table
            </button>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setShowSources((v) => !v)}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Configure Job Boards
          </Button>
        </div>
      </div>

      {showSources && (
        <Card
          title="Active Sources & Company Job Boards"
          description="Enable job platforms and configure Greenhouse, Lever, and Ashby company board slugs. Browser-based sites (Naukri, Cutshort, Instahyre, Wellfound) use your saved sign-ins from Settings."
        >
          <div className="mb-4 space-y-2">
            <p className="text-xs font-medium text-fg">Active Job Sources</p>
            <div className="flex flex-wrap gap-2">
              {(sourcesQuery.data?.sources ?? []).map((src) => {
                const active = enabledSources.includes(src.id);
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() =>
                      setEnabledSources((prev) =>
                        prev.includes(src.id)
                          ? prev.filter((x) => x !== src.id)
                          : [...prev, src.id],
                      )
                    }
                    className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-accent bg-accent/15 text-fg'
                        : 'border-border bg-surface text-fg-muted hover:text-fg'
                    }`}
                  >
                    {active ? '✓ ' : '+ '}
                    {src.name}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-fg-muted">
              Note: For Naukri, Cutshort, Instahyre, Wellfound, or LinkedIn, sign in once under{' '}
              <strong>Settings -&gt; Persistent Browser Profile</strong> (and enable LinkedIn module
              there if selected). For Gmail Alerts, connect Gmail in Settings first.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-border pt-3 sm:grid-cols-2">
            <Input
              label="Greenhouse Boards"
              value={ghBoards}
              onChange={(e) => setGhBoards(e.target.value)}
              placeholder="anthropic, stripe, scaleai, databricks"
            />
            <Input
              label="Lever Sites"
              value={leverSites}
              onChange={(e) => setLeverSites(e.target.value)}
              placeholder="palantir, zoox"
            />
            <Input
              label="Ashby Boards"
              value={ashbyBoards}
              onChange={(e) => setAshbyBoards(e.target.value)}
              placeholder="openai, perplexity, linear, cohere"
            />
            <Input
              label="Adzuna Search Queries"
              value={adzunaQueries}
              onChange={(e) => setAdzunaQueries(e.target.value)}
              placeholder="ai engineer, machine learning engineer"
            />
            <div className="sm:col-span-2">
              <Input
                label="Company Career Page URLs (scrolled via Playwright)"
                value={careerUrls}
                onChange={(e) => setCareerUrls(e.target.value)}
                placeholder="https://mistral.ai/careers, https://company.com/careers"
                hint="Enable Company Career Pages above to scroll & scrape jobs directly from company websites."
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={saveSourcesMutation.isPending}
              onClick={() => saveSourcesMutation.mutate()}
            >
              Save Sources & Boards
            </Button>
            {sourcesQuery.data?.starterConfig && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const s = sourcesQuery.data!.starterConfig!;
                  setGhBoards(s.greenhouseBoards.join(', '));
                  setLeverSites(s.leverSites.join(', '));
                  setAshbyBoards(s.ashbyBoards.join(', '));
                  setAdzunaQueries(s.adzunaQueries.join(', '));
                  setCareerUrls((s.careerUrls ?? []).join(', '));
                }}
              >
                Load Starter AI Boards
              </Button>
            )}
          </div>
        </Card>
      )}

      <Card>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setRelevantOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              relevantOnly
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {relevantOnly ? '✓ Relevant Matches Only' : 'Relevant Matches Only'}
          </button>

          {preferredCities.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setLocationFilter((prev) => togglePreferredCitiesFilter(prev, preferredCities));
                setPage(1);
              }}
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
            onClick={() => {
              setRemoteFilter((prev) => (prev === 'remote' ? 'all' : 'remote'));
              setPage(1);
            }}
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              remoteFilter === 'remote'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {remoteFilter === 'remote' ? '✓ Remote Only' : 'Remote Only'}
          </button>

          {activeBoardIds.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedPortals(usingActivePortalsOnly ? [] : activeBoardIds);
                setPage(1);
              }}
              className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
                usingActivePortalsOnly
                  ? 'border-accent bg-accent/15 text-fg'
                  : 'border-border bg-surface text-fg-muted hover:text-fg'
              }`}
            >
              {usingActivePortalsOnly ? '✓ My Active Portals Only' : 'My Active Portals Only'}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setFoundTimeline((prev) =>
                prev.preset === 'today'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: 'today', fromDate: '', toDate: '' },
              );
              setPage(1);
            }}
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
            onClick={() => {
              setFoundTimeline((prev) =>
                prev.preset === 'yesterday'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: 'yesterday', fromDate: '', toDate: '' },
              );
              setPage(1);
            }}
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
            onClick={() => {
              setFoundTimeline((prev) =>
                prev.preset === '7'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: '7', fromDate: '', toDate: '' },
              );
              setPage(1);
            }}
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
            onClick={() => {
              setListedTimeline((prev) =>
                prev.preset === 'today'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: 'today', fromDate: '', toDate: '' },
              );
              setPage(1);
            }}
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
            onClick={() => {
              setListedTimeline((prev) =>
                prev.preset === '7'
                  ? EMPTY_TIMELINE_FILTER
                  : { preset: '7', fromDate: '', toDate: '' },
              );
              setPage(1);
            }}
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              listedTimeline.preset === '7'
                ? 'border-accent bg-accent/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {listedTimeline.preset === '7' ? '✓ Posted Last 7 Days' : 'Posted Last 7 Days'}
          </button>

          <button
            type="button"
            onClick={() => {
              setGateFilter((prev) => (prev === 'location_rejected' ? 'all' : 'location_rejected'));
              setPage(1);
            }}
            className={`rounded-sm border px-2.5 py-1 text-xs font-medium transition-colors ${
              gateFilter === 'location_rejected'
                ? 'border-warning bg-warning/15 text-fg'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            }`}
          >
            {gateFilter === 'location_rejected' ? '✓ Rejected: Location' : 'Rejected: Location'}
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setLocationFilter('');
                setRemoteFilter('all');
                setRelevantOnly(false);
                setStatus('');
                setGateFilter('all');
                setSeniorityFilter('all');
                setExpRangeFilter('all');
                setBandFilter('');
                setMatchTierFilter('');
                setSelectedPortals([]);
                setFoundTimeline(EMPTY_TIMELINE_FILTER);
                setListedTimeline(EMPTY_TIMELINE_FILTER);
                setMinScore('');
                setPage(1);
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
                onClick={() => {
                  setSelectedPortals((prev) =>
                    prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id],
                  );
                  setPage(1);
                }}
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
          onChange={(next) => {
            setLocationFilter(next);
            setPage(1);
          }}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Input
            placeholder="Search role, company..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <Input
            placeholder="City / Country (e.g. India, Hyderabad, Chennai)"
            value={locationFilter}
            onChange={(e) => {
              setLocationFilter(e.target.value);
              setPage(1);
            }}
          />
          <select
            aria-label="Filter by work mode"
            value={remoteFilter}
            onChange={(e) => {
              setRemoteFilter(e.target.value as 'all' | 'remote' | 'onsite');
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="all">All Work Modes</option>
            <option value="remote">Remote Only</option>
            <option value="onsite">Onsite / Hybrid</option>
          </select>
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as JobStatus | 'rejected_all' | 'non_rejected' | '');
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="">All Statuses</option>
            <option value="non_rejected">Active Only (Hide Rejected)</option>
            <option value="rejected_all">Rejected (All)</option>
            {JOB_STATUSES.map((s) => (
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
              onChange={(e) => {
                setMinScore(e.target.value);
                setPage(1);
              }}
            />
            <select
              aria-label="Sort jobs"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as 'score' | 'fetchedAt' | 'postedAt' | 'company');
                setPage(1);
              }}
              className="h-9 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
            >
              <option value="score">Score</option>
              <option value="fetchedAt">Newest Found</option>
              <option value="postedAt">Newest Listed</option>
              <option value="company">Company</option>
            </select>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border pt-3 lg:grid-cols-2">
          <DateTimelineFilter
            label="Came in JobPilot"
            selectAriaLabel="Filter by job found timeline"
            fromAriaLabel="Job found timeline from date"
            toAriaLabel="Job found timeline to date"
            value={foundTimeline}
            onChange={(next) => {
              setFoundTimeline(next);
              setPage(1);
            }}
          />
          <DateTimelineFilter
            label="Job Posted Timeline"
            selectAriaLabel="Filter by job posted timeline"
            fromAriaLabel="Job posted timeline from date"
            toAriaLabel="Job posted timeline to date"
            includeExtendedRanges
            value={listedTimeline}
            onChange={(next) => {
              setListedTimeline(next);
              setPage(1);
            }}
          />
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-5">
          <select
            aria-label="Filter by required experience"
            value={expRangeFilter}
            onChange={(e) => {
              setExpRangeFilter(e.target.value as ExperienceFilterRange);
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="all">Exp: All</option>
            <option value="fresher">Fresher / Intern (0–1 yr)</option>
            <option value="0_1">0–1 years</option>
            <option value="1_3">1–3 years</option>
            <option value="3_5">3–5 years</option>
            <option value="5_8">5–8 years</option>
            <option value="8_plus">8+ years</option>
            <option value="unspecified">Exp: Not specified</option>
          </select>
          <select
            aria-label="Filter by gate result"
            value={gateFilter}
            onChange={(e) => {
              setGateFilter(e.target.value as 'all' | 'passed' | 'rejected' | 'location_rejected');
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="all">Gate: All</option>
            <option value="passed">Gate Passed</option>
            <option value="rejected">Rejected by Gate</option>
            <option value="location_rejected">Rejected: Location</option>
          </select>
          <select
            aria-label="Filter by extracted seniority"
            value={seniorityFilter}
            onChange={(e) => {
              setSeniorityFilter(e.target.value);
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="all">Seniority: All</option>
            {SENIORITY_LEVELS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by decision band"
            value={bandFilter}
            onChange={(e) => {
              setBandFilter(e.target.value as '' | 'apply' | 'review' | 'reject');
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="">Score Band: All</option>
            {MATCH_DECISION_BANDS.map((b) => (
              <option key={b} value={b}>
                Band: {b}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by match tier"
            value={matchTierFilter}
            onChange={(e) => {
              setMatchTierFilter(e.target.value as '' | MatchTier);
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="">Match Tier: All</option>
            {MATCH_TIERS.map((t) => (
              <option key={t} value={t}>
                Tier: {t}
              </option>
            ))}
          </select>
        </div>
      </Card>

      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent/40 bg-accent/10 px-4 py-2.5 text-xs">
          <span className="font-medium text-fg">
            {selectedIds.length} job{selectedIds.length === 1 ? '' : 's'} selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              loading={bulkActionMutation.isPending}
              onClick={() => bulkActionMutation.mutate({ action: 'approve', ids: selectedIds })}
            >
              Queue Approvals ({selectedIds.length})
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={bulkActionMutation.isPending}
              onClick={() => bulkActionMutation.mutate({ action: 'skip', ids: selectedIds })}
            >
              <SkipForward className="h-3.5 w-3.5" />
              Skip Selected
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
              Clear
            </Button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState
          title="No jobs match these filters"
          description="Configure job board tokens or trigger a pipeline run from Overview."
        />
      ) : viewMode === 'table' ? (
        <div className="overflow-x-auto rounded-md border border-border bg-surface">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-surface-muted font-semibold text-fg-muted">
              <tr>
                <th className="w-10 px-3 py-2.5">
                  <Checkbox
                    aria-label="Select all jobs on page"
                    checked={items.length > 0 && items.every((j) => selectedIds.includes(j.id))}
                    onChange={(e) =>
                      setSelectedIds(e.target.checked ? items.map((j) => j.id) : [])
                    }
                  />
                </th>
                <th className="px-3 py-2.5">Score</th>
                <th className="px-3 py-2.5">Role / Why this job</th>
                <th className="px-3 py-2.5">Company & Location</th>
                <th className="px-3 py-2.5">Source / Status</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((job) => {
                const expMeta = inferJobExperienceMeta(job, job.latestScore?.requirements);
                const senUnknown =
                  !job.latestScore?.requirements?.seniority ||
                  job.latestScore.requirements.seniority === 'unknown';
                const matched = job.latestScore?.matchExplanation?.directMatchedSkills ?? [];
                const missing = job.latestScore?.matchExplanation?.missingRequirements ?? [];
                const checked = selectedIds.includes(job.id);
                return (
                  <tr key={job.id} className="hover:bg-surface-muted/40">
                    <td className="px-3 py-2.5">
                      <Checkbox
                        aria-label={`Select ${job.title}`}
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, job.id] : prev.filter((x) => x !== job.id),
                          )
                        }
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <ScoreRing score={job.latestScore?.score} size={36} />
                    </td>
                    <td className="max-w-sm px-3 py-2.5">
                      <Link
                        to={`/jobs/${job.id}`}
                        className="font-semibold text-fg hover:text-accent"
                      >
                        {job.title}
                      </Link>
                      {senUnknown && (
                        <div className="mt-1">
                          <StatusChip status="unverified" />
                        </div>
                      )}
                      {(matched.length > 0 || missing.length > 0) && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {matched.slice(0, 3).map((s) => (
                            <Badge key={s} variant="success">
                              +{s}
                            </Badge>
                          ))}
                          {missing.slice(0, 2).map((m) => (
                            <Badge key={m} variant="warning">
                              -{m}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-fg-muted">
                      <div className="font-medium text-fg">{job.company}</div>
                      <div>
                        {job.remote ? 'Remote' : job.location || 'Unspecified'}
                        {expMeta.label ? ` · ${expMeta.label}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        <Badge variant="neutral">{job.source}</Badge>
                        <Badge
                          variant={
                            job.status === 'scored' || job.status === 'applied'
                              ? 'success'
                              : job.status === 'rejected_gate'
                                ? 'danger'
                                : 'info'
                          }
                        >
                          {job.status}
                        </Badge>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Link
                          to={`/jobs/${job.id}`}
                          className="rounded-sm border border-border bg-surface px-2 py-1 font-medium text-fg hover:bg-surface-muted"
                        >
                          Details
                        </Link>
                        {job.status !== 'pending_approval' &&
                          job.status !== 'approved' &&
                          job.status !== 'applied' && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => requestApprovalMutation.mutate(job.id)}
                            >
                              Approve
                            </Button>
                          )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((job) => {
            const expMeta = inferJobExperienceMeta(job, job.latestScore?.requirements);
            const senUnknown =
              !job.latestScore?.requirements?.seniority ||
              job.latestScore.requirements.seniority === 'unknown';
            const matched = job.latestScore?.matchExplanation?.directMatchedSkills ?? [];
            const missing = job.latestScore?.matchExplanation?.missingRequirements ?? [];
            const checked = selectedIds.includes(job.id);
            return (
              <div
                key={job.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-surface p-4 shadow-sm transition-all duration-fast ease-standard hover:border-accent/40 hover:shadow-md"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <div className="pt-2">
                    <Checkbox
                      aria-label={`Select ${job.title}`}
                      checked={checked}
                      onChange={(e) =>
                        setSelectedIds((prev) =>
                          e.target.checked ? [...prev, job.id] : prev.filter((x) => x !== job.id),
                        )
                      }
                    />
                  </div>
                  <ScoreRing score={job.latestScore?.score} />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/jobs/${job.id}`}
                        className="truncate text-sm font-semibold text-fg hover:text-accent"
                      >
                        {job.title}
                      </Link>
                      {senUnknown && <StatusChip status="unverified" />}
                    </div>
                    <p className="text-xs text-fg-muted">
                      {job.company} · {job.location || 'Unspecified'} {job.remote ? '· Remote' : ''}
                      {expMeta.label ? ` · Exp: ${expMeta.label}` : ''}
                      {' · '}Listed:{' '}
                      {job.postedAt ? new Date(job.postedAt).toLocaleDateString() : 'Unknown'}
                      {' · '}Found: {new Date(job.fetchedAt).toLocaleDateString()}
                    </p>
                    {job.latestScore?.matchExplanation?.summary && (
                      <p className="line-clamp-1 text-xs text-fg-muted">
                        Why: {job.latestScore.matchExplanation.summary}
                      </p>
                    )}
                    {(matched.length > 0 || missing.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {matched.slice(0, 4).map((s) => (
                          <Badge key={s} variant="success">
                            +{s}
                          </Badge>
                        ))}
                        {missing.slice(0, 2).map((m) => (
                          <Badge key={m} variant="warning">
                            missing: {m}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {job.latestScore?.hardMismatches &&
                      job.latestScore.hardMismatches.length > 0 && (
                        <p className="truncate text-[11px] text-warning">
                          Filtered out: {job.latestScore.hardMismatches[0]}
                        </p>
                      )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="neutral">{job.source}</Badge>
                  {job.latestScore?.subScores?.decision && (
                    <Badge
                      variant={
                        job.latestScore.subScores.decision === 'apply'
                          ? 'success'
                          : job.latestScore.subScores.decision === 'review'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {job.latestScore.subScores.decision}
                    </Badge>
                  )}
                  <Badge
                    variant={
                      job.status === 'scored' || job.status === 'applied'
                        ? 'success'
                        : job.status === 'rejected_gate'
                          ? 'danger'
                          : job.status === 'below_threshold' || job.status === 'skipped'
                            ? 'neutral'
                            : 'info'
                    }
                  >
                    {job.status}
                  </Badge>
                  <Link
                    to={`/jobs/${job.id}#tailored-preview`}
                    className="inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-surface-muted"
                  >
                    <Sparkles className="h-3 w-3 text-accent" />
                    Tailor
                  </Link>
                  {job.status !== 'pending_approval' &&
                    job.status !== 'approved' &&
                    job.status !== 'applied' &&
                    (isLocationRejectedJob(job.status, job.latestScore) ||
                      job.status === 'scored' ||
                      job.status === 'below_threshold') && (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={
                          requestApprovalMutation.isPending &&
                          requestApprovalMutation.variables === job.id
                        }
                        onClick={() => requestApprovalMutation.mutate(job.id)}
                      >
                        Approve
                      </Button>
                    )}
                  {job.status !== 'skipped' && job.status !== 'applied' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={
                        skipJobMutation.isPending && skipJobMutation.variables === job.id
                      }
                      onClick={() => skipJobMutation.mutate(job.id)}
                    >
                      Skip
                    </Button>
                  )}
                  <a
                    href={job.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open external posting"
                    className="rounded p-1.5 text-fg-muted hover:bg-surface-muted hover:text-fg"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {total > 20 && (
        <div className="flex items-center justify-between pt-2 text-xs">
          <Button
            variant="secondary"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <span className="text-fg-muted">
            Page {page} of {Math.ceil(total / 20)}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={page >= Math.ceil(total / 20)}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
