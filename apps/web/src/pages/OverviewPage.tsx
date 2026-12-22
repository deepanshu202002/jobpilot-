import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  Briefcase,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Cpu,
  ExternalLink,
  MapPin,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Square,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import type { ExperienceFilterRange } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Banner } from '../components/ui/Banner.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Checkbox } from '../components/ui/Checkbox.js';
import { FunnelChart } from '../components/ui/FunnelChart.js';
import { LogStream } from '../components/ui/LogStream.js';
import { Popover } from '../components/ui/Popover.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { StatCard } from '../components/ui/StatCard.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { StatusChip } from '../components/ui/StatusChip.js';
import {
  EMPTY_TIMELINE_FILTER,
  type TimelineFilterValue,
  computeTimelineBounds,
} from '../lib/date-filter.js';
import { useUiStore } from '../store/ui.js';

const LOGGED_IN_SOURCE_IDS = new Set(['naukri', 'cuttshort', 'instahyre', 'wellfound', 'linkedin']);
const API_BOARD_IDS = new Set([
  'greenhouse',
  'lever',
  'ashby',
  'adzuna',
  'remotive',
  'arbeitnow',
  'remoteok',
  'himalayas',
  'jobicy',
]);

export function OverviewPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const logs = useUiStore((s) => s.logs);
  const clearLogs = useUiStore((s) => s.clearLogs);
  const pushToast = useUiStore((s) => s.pushToast);

  const metricsQuery = useQuery({
    queryKey: ['metrics'],
    queryFn: apiClient.getMetrics,
    refetchInterval: (q) => (q.state.data?.runActive ? 2000 : 15000),
  });

  const runsQuery = useQuery({
    queryKey: ['runs'],
    queryFn: apiClient.getRuns,
    refetchInterval: (q) => (q.state.data?.activeRunId ? 2000 : false),
  });

  const sourcesQuery = useQuery({
    queryKey: ['sources'],
    queryFn: apiClient.getSources,
  });

  const connectionsQuery = useQuery({
    queryKey: ['connections'],
    queryFn: apiClient.getConnections,
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: apiClient.getProviders,
  });

  const [pickCountry, setPickCountry] = useState<string>('');
  const [pickRemoteOnly, setPickRemoteOnly] = useState<boolean>(false);
  const [pickExpRange, setPickExpRange] = useState<ExperienceFilterRange>('all');
  const [pickListedPreset, setPickListedPreset] = useState<TimelineFilterValue['preset']>(
    EMPTY_TIMELINE_FILTER.preset,
  );
  const [pickCamePreset, setPickCamePreset] = useState<TimelineFilterValue['preset']>(
    EMPTY_TIMELINE_FILTER.preset,
  );
  const [pickPortals, setPickPortals] = useState<string[]>([]);

  const pickPostedBounds = computeTimelineBounds({
    ...EMPTY_TIMELINE_FILTER,
    preset: pickListedPreset,
  });
  const pickFetchedBounds = computeTimelineBounds({
    ...EMPTY_TIMELINE_FILTER,
    preset: pickCamePreset,
  });

  const topPicksQuery = useQuery({
    queryKey: [
      'jobs',
      'topPicks',
      { pickCountry, pickRemoteOnly, pickExpRange, pickListedPreset, pickCamePreset, pickPortals },
    ],
    queryFn: () =>
      apiClient.getJobs({
        gate: 'passed',
        location: pickCountry.trim() || undefined,
        remote: pickRemoteOnly ? 'remote' : undefined,
        expRange: pickExpRange !== 'all' ? pickExpRange : undefined,
        source: pickPortals.length > 0 ? pickPortals.join(',') : undefined,
        postedFrom: pickPostedBounds.from,
        postedTo: pickPostedBounds.to,
        fetchedFrom: pickFetchedBounds.from,
        fetchedTo: pickFetchedBounds.to,
        sortBy: 'score',
        sortDir: 'desc',
        page: 1,
        pageSize: 4,
      }),
  });

  const queryStatsQuery = useQuery({
    queryKey: ['queryStats'],
    queryFn: apiClient.getQueryPrecisionStats,
  });

  const [selectedPortals, setSelectedPortals] = useState<string[]>([]);
  const [portalsInitialized, setPortalsInitialized] = useState(false);
  const [visibleBrowser, setVisibleBrowser] = useState(false);
  const [visibleInitialized, setVisibleInitialized] = useState(false);
  const [maxAgeDays, setMaxAgeDays] = useState<string>('30');
  const [ageInitialized, setAgeInitialized] = useState(false);
  const [expYears, setExpYears] = useState<string>('');
  const [selectedSeniorities, setSelectedSeniorities] = useState<string[]>([]);
  const [expInitialized, setExpInitialized] = useState(false);

  const scraperWindowQuery = useQuery({
    queryKey: ['scraperWindow'],
    queryFn: apiClient.getScraperWindowSetting,
  });

  useEffect(() => {
    if (!visibleInitialized && scraperWindowQuery.data !== undefined) {
      setVisibleBrowser(scraperWindowQuery.data.visibleBrowser);
      setVisibleInitialized(true);
    }
  }, [visibleInitialized, scraperWindowQuery.data]);

  const setScraperWindowMutation = useMutation({
    mutationFn: (enabled: boolean) => apiClient.setScraperWindowSetting(enabled),
    onSuccess: (res) => {
      void queryClient.setQueryData(['scraperWindow'], res);
    },
  });

  useEffect(() => {
    if (!ageInitialized && prefsQuery.data?.preferences) {
      const m = prefsQuery.data.preferences.maxJobAgeDays;
      setMaxAgeDays(m !== null && m !== undefined ? String(m) : '');
      setAgeInitialized(true);
    }
    if (!expInitialized && prefsQuery.data?.preferences) {
      const y = prefsQuery.data.preferences.yearsOfExperience;
      setExpYears(y !== null && y !== undefined ? String(y) : '');
      setSelectedSeniorities(prefsQuery.data.preferences.seniority ?? []);
      setExpInitialized(true);
    }
  }, [ageInitialized, expInitialized, prefsQuery.data]);

  const saveExperienceMutation = useMutation({
    mutationFn: async (next: { yearsOfExperience: number | null; seniority: string[] }) => {
      const cur = prefsQuery.data?.preferences;
      if (!cur) throw new Error('Profile preferences not loaded yet');
      return apiClient.savePreferences({
        ...cur,
        yearsOfExperience: next.yearsOfExperience,
        seniority: next.seniority as typeof cur.seniority,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      pushToast({ title: 'Experience filter saved', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Unable to save experience filter',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  useEffect(() => {
    if (!portalsInitialized && sourcesQuery.data?.enabledSources) {
      setSelectedPortals(sourcesQuery.data.enabledSources);
      setPortalsInitialized(true);
    }
  }, [portalsInitialized, sourcesQuery.data]);

  const savePortalsMutation = useMutation({
    mutationFn: async (portals: string[]) => {
      const cfg = sourcesQuery.data?.config;
      return apiClient.saveSourcesConfig({
        greenhouseBoards: cfg?.greenhouseBoards ?? [],
        leverSites: cfg?.leverSites ?? [],
        ashbyBoards: cfg?.ashbyBoards ?? [],
        adzunaQueries: cfg?.adzunaQueries ?? [],
        careerUrls: cfg?.careerUrls ?? [],
        enabledSources: portals,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sources'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      pushToast({ title: 'Default job portals updated', variant: 'success' });
    },
  });

  const triggerMutation = useMutation({
    mutationFn: (opts?: {
      sources?: string[];
      visibleBrowser?: boolean;
      maxAgeDays?: number | null;
      yearsOfExperience?: number | null;
      seniority?: string[];
    }) => apiClient.triggerRun(opts),
    onSuccess: () => {
      pushToast({
        title: 'Run started',
        description:
          selectedPortals.length > 0
            ? `Running pipeline on ${selectedPortals.length} selected portal(s).`
            : 'Watch live pipeline logs below.',
        variant: 'info',
      });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
    },
    onError: (err) => {
      pushToast({
        title: 'Unable to start run',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  const stopMutation = useMutation({
    mutationFn: apiClient.stopRun,
    onSuccess: (res) => {
      pushToast({
        title: res.stopped ? 'Stopping pipeline...' : 'No active run',
        description: res.stopped
          ? 'Run will halt cleanly right away.'
          : 'No pipeline run is currently executing.',
        variant: res.stopped ? 'warning' : 'info',
      });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
    },
    onError: (err) => {
      pushToast({
        title: 'Failed to stop pipeline',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  const groupedSources = useMemo(() => {
    const all = sourcesQuery.data?.sources ?? [];
    return {
      api: all.filter((s) => API_BOARD_IDS.has(s.id)),
      loggedIn: all.filter((s) => LOGGED_IN_SOURCE_IDS.has(s.id)),
      other: all.filter((s) => !API_BOARD_IDS.has(s.id) && !LOGGED_IN_SOURCE_IDS.has(s.id)),
    };
  }, [sourcesQuery.data?.sources]);

  const getConnectionDot = (sourceId: string): 'connected' | 'neutral' | null => {
    const c = connectionsQuery.data;
    if (!c) return null;
    if (sourceId === 'linkedin') return c.linkedin.enabled ? 'connected' : 'neutral';
    if (sourceId === 'naukri') return c.naukri.enabled ? 'connected' : 'neutral';
    if (sourceId.includes('gmail')) return c.gmail.configured ? 'connected' : 'neutral';
    return null;
  };

  const startPipelineWithSources = (sourcesOverride?: string[]) => {
    const chosen = sourcesOverride ?? selectedPortals;
    if (portalsInitialized && chosen.length === 0) {
      pushToast({
        title: 'No job portals selected',
        description: 'Select at least 1 portal in the Sources panel below.',
        variant: 'warning',
      });
      return;
    }
    triggerMutation.mutate({
      sources: chosen.length > 0 ? chosen : undefined,
      visibleBrowser,
      maxAgeDays: maxAgeDays === '' ? null : Number(maxAgeDays) || 30,
      yearsOfExperience: expYears === '' ? null : Number(expYears),
      seniority: selectedSeniorities,
    });
  };

  if (metricsQuery.isLoading || runsQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-72" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (metricsQuery.isError) {
    return (
      <ErrorState
        message={metricsQuery.error.message}
        onRetry={() => void metricsQuery.refetch()}
      />
    );
  }

  const metrics = metricsQuery.data;
  const runs = runsQuery.data?.runs ?? [];
  const nextSchedule = runsQuery.data?.scheduler.find((s) => s.name === 'pipeline');

  const totalJobs = Object.values(metrics?.jobsByStatus ?? {}).reduce((a, b) => a + b, 0);
  const scoredCount = metrics?.jobsByStatus.scored ?? 0;
  const approvedCount = metrics?.jobsByStatus.approved ?? 0;
  const appliedCount = metrics?.jobsByStatus.applied ?? 0;
  const relevantCount = scoredCount + approvedCount + appliedCount;
  const llmRequestsToday = (metrics?.providerUsageToday ?? []).reduce((s, u) => s + u.requests, 0);
  const llmTokensToday = (metrics?.providerUsageToday ?? []).reduce((s, u) => s + u.tokens, 0);
  const topPicks = topPicksQuery.data?.items ?? [];

  const renderSourcePill = (src: { id: string; name: string }) => {
    const active = selectedPortals.includes(src.id);
    const dot = getConnectionDot(src.id);
    return (
      <button
        key={src.id}
        type="button"
        onClick={() =>
          setSelectedPortals((prev) =>
            prev.includes(src.id) ? prev.filter((x) => x !== src.id) : [...prev, src.id],
          )
        }
        className={`inline-flex items-center gap-1.5 rounded-pill border px-2.5 py-1 text-xs font-medium transition-colors duration-fast ease-standard ${active
          ? 'border-accent bg-accent/12 text-fg'
          : 'border-border bg-surface text-fg-muted hover:text-fg'
          }`}
      >
        {dot && (
          <span
            title={dot === 'connected' ? 'Enabled / connected' : 'Not enabled yet'}
            className={`h-1.5 w-1.5 rounded-full ${dot === 'connected' ? 'bg-success' : 'bg-neutral/60'}`}
            aria-hidden="true"
          />
        )}
        <span>{src.name}</span>
      </button>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header + Split Run Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-fg">Overview</h1>
          <p className="text-xs text-fg-muted">
            Next scheduled run:{' '}
            {nextSchedule?.nextRunAt
              ? new Date(nextSchedule.nextRunAt).toLocaleString()
              : 'Not scheduled yet'}
            {runs[0] && (
              <>
                {' · '}Latest: <strong className="font-medium text-fg">{runs[0].status}</strong>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void metricsQuery.refetch();
              void runsQuery.refetch();
              void topPicksQuery.refetch();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>

          <div className="inline-flex">
            <Button
              size="sm"
              className="rounded-r-none"
              loading={triggerMutation.isPending}
              disabled={metrics?.runActive}
              onClick={() => startPipelineWithSources()}
            >
              <Play className="h-3.5 w-3.5" />
              {metrics?.runActive
                ? 'Running...'
                : selectedPortals.length > 0
                  ? `Run Pipeline (${selectedPortals.length})`
                  : 'Run Pipeline'}
            </Button>
            <Popover
              align="end"
              trigger={
                <Button
                  size="sm"
                  className="rounded-l-none border-l border-accent-fg/25 px-2"
                  aria-label="More run options"
                  disabled={metrics?.runActive}
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              }
            >
              <div className="w-52 space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() => startPipelineWithSources()}
                  className="block w-full rounded-sm px-2.5 py-1.5 text-left text-fg hover:bg-surface-muted"
                >
                  Run selected portals ({selectedPortals.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const li = ['naukri', 'cuttshort', 'linkedin'];
                    setSelectedPortals(li);
                    startPipelineWithSources(li);
                  }}
                  className="block w-full rounded-sm px-2.5 py-1.5 text-left text-fg hover:bg-surface-muted"
                >
                  Run logged-in portals only
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const all = (sourcesQuery.data?.sources ?? []).map((s) => s.id);
                    setSelectedPortals(all);
                    startPipelineWithSources(all);
                  }}
                  className="block w-full rounded-sm px-2.5 py-1.5 text-left text-fg hover:bg-surface-muted"
                >
                  Run all sources
                </button>
              </div>
            </Popover>
          </div>

          {metrics?.runActive && (
            <Button
              variant="danger"
              size="sm"
              loading={stopMutation.isPending}
              onClick={() => stopMutation.mutate()}
            >
              <Square className="h-3.5 w-3.5" />
              {metrics.cancelling ? 'Reset Lock' : 'Stop'}
            </Button>
          )}
        </div>
      </div>

      {metrics?.runActive && (
        <Banner variant="info" title="Pipeline run in progress">
          Watch live discovery and matching events in the Live Run Log below, or click{' '}
          <strong>Stop</strong> to halt cleanly.
        </Banner>
      )}

      {/* Hero Stats (Count-Up) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Discovered"
          value={totalJobs}
          icon={<Briefcase className="h-4 w-4" />}
          hint="All stored jobs"
          onClick={() => navigate('/jobs')}
        />
        <StatCard
          label="Relevant"
          value={relevantCount}
          icon={<Sparkles className="h-4 w-4" />}
          hint={`Scored ${scoredCount} · Approved ${approvedCount}`}
          onClick={() => navigate('/jobs')}
        />
        <StatCard
          label="Pending approvals"
          value={metrics?.pendingApprovals ?? 0}
          icon={<CheckSquare className="h-4 w-4" />}
          hint="Review queue"
          onClick={() => navigate('/approvals')}
        />
        <StatCard
          label="Applied"
          value={appliedCount}
          icon={<Send className="h-4 w-4" />}
          hint="Submitted applications"
          onClick={() => navigate('/applications')}
        />
        <StatCard
          label="LLM requests today"
          value={llmRequestsToday}
          icon={<Cpu className="h-4 w-4" />}
          hint={`${llmTokensToday.toLocaleString('en-US')} tokens`}
          onClick={() => navigate('/settings')}
        />
      </div>

      {/* Provider Health Strip */}
      {(providersQuery.data?.providers ?? []).some((p) => p.enabled) && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-fg-muted">Provider health:</span>
          {providersQuery.data!.providers
            .filter((p) => p.enabled)
            .map((p) => {
              const h = providersQuery.data?.health?.[p.id];
              const status =
                !h || h.status === 'unknown'
                  ? 'neutral'
                  : h.status === 'healthy'
                    ? 'connected'
                    : h.status === 'misconfigured'
                      ? 'error'
                      : 'needs_attention';
              return (
                <StatusChip
                  key={p.id}
                  status={status}
                  label={`${p.id}: ${h?.status ?? 'ready'}${h?.lastErrorCategory ? ` (${h.lastErrorCategory})` : ''}`}
                />
              );
            })}
        </div>
      )}

      {/* Funnel + Today's Top Picks */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Card
          title="Pipeline Funnel"
          description="Conversion across your current workspace database."
          className="lg:col-span-2"
        >
          <FunnelChart
            stages={[
              { label: 'Discovered', count: totalJobs, colorClass: 'bg-info' },
              { label: 'Passed / Scored', count: relevantCount, colorClass: 'bg-accent' },
              { label: 'Approved', count: approvedCount + appliedCount, colorClass: 'bg-warning' },
              { label: 'Applied', count: appliedCount, colorClass: 'bg-success' },
            ]}
          />
        </Card>

        <Card
          title="Today's Top Picks"
          description="Highest-scoring roles that passed your gates."
          actions={
            <Link
              to="/jobs"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              View all <ArrowRight className="h-3 w-3" />
            </Link>
          }
          className="lg:col-span-3"
        >
          <div className="mb-3 flex flex-wrap items-center gap-1.5 border-b border-border pb-2.5 text-xs">
            <select
              aria-label="Top picks country or location"
              value={pickRemoteOnly ? '__remote__' : pickCountry}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__remote__') {
                  setPickRemoteOnly(true);
                  setPickCountry('');
                } else {
                  setPickRemoteOnly(false);
                  setPickCountry(val);
                }
              }}
              className="h-7 rounded-sm border border-border bg-surface px-2 text-[11px] text-fg"
            >
              <option value="">Country: All</option>
              <option value="India">India</option>
              <option value="United States">United States</option>
              <option value="United Kingdom">United Kingdom</option>
              <option value="__remote__">Remote Only</option>
            </select>

            <select
              aria-label="Top picks experience"
              value={pickExpRange}
              onChange={(e) => setPickExpRange(e.target.value as ExperienceFilterRange)}
              className="h-7 rounded-sm border border-border bg-surface px-2 text-[11px] text-fg"
            >
              <option value="all">Experience: All</option>
              <option value="fresher">Fresher / Intern (0–1 yr)</option>
              <option value="0_1">0–1 yrs</option>
              <option value="1_3">1–3 yrs</option>
              <option value="3_5">3–5 yrs</option>
              <option value="5_8">5–8 yrs</option>
              <option value="8_plus">8+ yrs</option>
              <option value="unspecified">Not specified</option>
            </select>

            <select
              aria-label="Top picks listed date"
              value={pickListedPreset}
              onChange={(e) =>
                setPickListedPreset(e.target.value as TimelineFilterValue['preset'])
              }
              className="h-7 rounded-sm border border-border bg-surface px-2 text-[11px] text-fg"
            >
              <option value="">Listed: Any</option>
              <option value="today">Listed: Today</option>
              <option value="3">Listed: Last 3d</option>
              <option value="7">Listed: Last 7d</option>
              <option value="30">Listed: Last 30d</option>
            </select>

            <select
              aria-label="Top picks came on JobPilot date"
              value={pickCamePreset}
              onChange={(e) =>
                setPickCamePreset(e.target.value as TimelineFilterValue['preset'])
              }
              className="h-7 rounded-sm border border-border bg-surface px-2 text-[11px] text-fg"
            >
              <option value="">Came on JobPilot: Any</option>
              <option value="today">Came: Today</option>
              <option value="yesterday">Came: Yesterday</option>
              <option value="7">Came: Last 7d</option>
              <option value="30">Came: Last 30d</option>
            </select>

            <Popover
              align="start"
              trigger={
                <button
                  type="button"
                  aria-label="Top picks platforms multi-select"
                  className={`inline-flex h-7 items-center gap-1 rounded-sm border px-2 text-[11px] transition-colors ${
                    pickPortals.length > 0
                      ? 'border-accent bg-accent/12 font-medium text-accent'
                      : 'border-border bg-surface text-fg hover:border-border-strong'
                  }`}
                >
                  <span>
                    {pickPortals.length > 0
                      ? `Platforms (${pickPortals.length})`
                      : 'Platforms: All'}
                  </span>
                  <ChevronDown className="h-3 w-3 text-fg-muted" />
                </button>
              }
            >
              <div className="w-56 space-y-2 text-xs">
                <div className="flex items-center justify-between border-b border-border pb-1.5">
                  <span className="font-semibold text-fg">Select platforms</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPickPortals((sourcesQuery.data?.sources ?? []).map((s) => s.id))
                      }
                      className="text-[11px] text-accent hover:underline"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickPortals([])}
                      className="text-[11px] text-fg-muted hover:text-fg"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                  {(sourcesQuery.data?.sources ?? []).map((src) => (
                    <Checkbox
                      key={src.id}
                      label={src.name}
                      checked={pickPortals.includes(src.id)}
                      onChange={(e) =>
                        setPickPortals((prev) =>
                          e.target.checked
                            ? [...prev, src.id]
                            : prev.filter((id) => id !== src.id),
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            </Popover>

            {(pickCountry ||
              pickRemoteOnly ||
              pickExpRange !== 'all' ||
              pickListedPreset !== '' ||
              pickCamePreset !== '' ||
              pickPortals.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setPickCountry('');
                  setPickRemoteOnly(false);
                  setPickExpRange('all');
                  setPickListedPreset('');
                  setPickCamePreset('');
                  setPickPortals([]);
                }}
                className="rounded-sm border border-border px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg"
              >
                Clear
              </button>
            )}
          </div>

          {topPicksQuery.isLoading ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          ) : topPicks.length === 0 ? (
            <EmptyState
              title="No top picks yet"
              description="Run your pipeline to discover and score fresh roles matching your CV."
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {topPicks.map((job) => (
                <Link
                  key={job.id}
                  to={`/jobs/${job.id}`}
                  className="group flex items-start justify-between gap-3 rounded-md border border-border bg-bg p-3 transition-colors duration-fast ease-standard hover:border-accent/50 hover:bg-surface-muted/40"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="truncate text-sm font-semibold text-fg group-hover:text-accent">
                      {job.title}
                    </div>
                    <div className="truncate text-xs text-fg-muted">{job.company}</div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3 w-3" />
                        {job.remote ? 'Remote' : job.location}
                      </span>
                      <Badge variant="neutral">{job.source}</Badge>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <ScoreRing score={job.latestScore?.score} size={40} />
                    <ExternalLink className="h-3 w-3 text-fg-muted opacity-0 transition-opacity group-hover:opacity-100" />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Compact Sources Panel */}
      <Card
        title="Sources & Run Filters"
        description="Toggle portals grouped by type. Unchecked portals are skipped during this run."
        actions={
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSelectedPortals(sourcesQuery.data?.sources.map((s) => s.id) ?? [])}
            >
              All
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedPortals([])}>
              None
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={savePortalsMutation.isPending}
              disabled={selectedPortals.length === 0}
              onClick={() => savePortalsMutation.mutate(selectedPortals)}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Save as default
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {groupedSources.api.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                API Boards
              </div>
              <div className="flex flex-wrap gap-1.5">{groupedSources.api.map(renderSourcePill)}</div>
            </div>
          )}

          {groupedSources.loggedIn.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                Logged-In Portals
              </div>
              <div className="flex flex-wrap gap-1.5">
                {groupedSources.loggedIn.map(renderSourcePill)}
              </div>
            </div>
          )}

          {groupedSources.other.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                Careers Pages & Gmail Alerts
              </div>
              <div className="flex flex-wrap gap-1.5">{groupedSources.other.map(renderSourcePill)}</div>
            </div>
          )}

          {/* Freshness + Experience + Browser row */}
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <label className="flex items-center gap-1.5 text-xs text-fg">
              <span className="text-fg-muted">Freshness:</span>
              <select
                aria-label="Pipeline fresh jobs limit"
                value={maxAgeDays}
                onChange={(e) => setMaxAgeDays(e.target.value)}
                className="h-8 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
              >
                <option value="1">Last 24 hours</option>
                <option value="3">Last 3 days</option>
                <option value="7">Last 7 days</option>
                <option value="14">Last 14 days</option>
                <option value="30">Last 30 days</option>
                <option value="60">Last 2 months</option>
                <option value="90">Last 3 months</option>
                <option value="180">Last 6 months</option>
                <option value="">Any age</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-xs text-fg">
              <span className="text-fg-muted">Experience:</span>
              <select
                aria-label="Years of experience filter"
                value={expYears}
                onChange={(e) => setExpYears(e.target.value)}
                className="h-8 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
              >
                <option value="">Any years</option>
                <option value="0">0 yrs (Fresher)</option>
                <option value="1">1 yr (0–2 yrs)</option>
                <option value="2">2 yrs</option>
                <option value="3">3 yrs (Mid)</option>
                <option value="5">5 yrs (Senior)</option>
                <option value="8">8+ yrs (Lead)</option>
              </select>
            </label>

            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['intern', 'Intern'],
                  ['entry', 'Entry'],
                  ['junior', 'Junior'],
                  ['mid', 'Mid'],
                  ['senior', 'Senior'],
                  ['lead', 'Lead'],
                ] as const
              ).map(([val, label]) => {
                const active = selectedSeniorities.includes(val);
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() =>
                      setSelectedSeniorities((prev) =>
                        prev.includes(val) ? prev.filter((s) => s !== val) : [...prev, val],
                      )
                    }
                    className={`rounded-pill border px-2 py-0.5 text-[11px] font-medium transition-colors ${active
                      ? 'border-accent bg-accent/12 text-fg'
                      : 'border-border bg-surface text-fg-muted hover:text-fg'
                      }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={saveExperienceMutation.isPending}
              onClick={() =>
                saveExperienceMutation.mutate({
                  yearsOfExperience: expYears === '' ? null : Number(expYears),
                  seniority: selectedSeniorities,
                })
              }
            >
              Save Experience Filter
            </Button>

            <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
              <input
                type="checkbox"
                checked={visibleBrowser}
                onChange={(e) => {
                  const next = e.target.checked;
                  setVisibleBrowser(next);
                  setScraperWindowMutation.mutate(next);
                }}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Show Chrome window</span>
            </label>
          </div>
        </div>
      </Card>

      {/* Live Run Log */}
      <Card
        title="Live Run Log"
        description="Real-time SSE stream with level/stage filters, pause, copy, and plain-English error hints."
      >
        <LogStream logs={logs} onClear={clearLogs} />
      </Card>

      {/* Query Precision */}
      {queryStatsQuery.data && queryStatsQuery.data.queryPrecision.length > 0 && (
        <Card
          title="Per-Query Discovery Precision"
          description="Share of jobs per search query passing hard gates and scoring above threshold."
        >
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-fg-muted">
                  <th className="py-1.5 pr-3">Search Query</th>
                  <th className="py-1.5 pr-3">Discovered</th>
                  <th className="py-1.5 pr-3">Passed Gate</th>
                  <th className="py-1.5 pr-3">Above Threshold</th>
                  <th className="py-1.5">Precision</th>
                </tr>
              </thead>
              <tbody>
                {queryStatsQuery.data.queryPrecision.map((q) => (
                  <tr key={q.query} className="border-b border-border/50">
                    <td className="py-1.5 pr-3 font-mono">{q.query}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{q.total}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{q.passedGate}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{q.aboveThreshold}</td>
                    <td className="py-1.5 font-semibold tabular-nums">
                      {Math.round(q.precision * 100)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
