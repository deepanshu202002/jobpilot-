import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, RefreshCw, Square } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { LogStream } from '../components/ui/LogStream.js';
import { ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function OverviewPage() {
  const queryClient = useQueryClient();
  const logs = useUiStore((s) => s.logs);
  const pushToast = useUiStore((s) => s.pushToast);

  const metricsQuery = useQuery({
    queryKey: ['metrics'],
    queryFn: apiClient.getMetrics,
    refetchInterval: (q) => (q.state.data?.runActive ? 2000 : false),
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

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: apiClient.getProviders,
  });

  const queryStatsQuery = useQuery({
    queryKey: ['queryStats'],
    queryFn: apiClient.getQueryPrecisionStats,
  });

  const [selectedPortals, setSelectedPortals] = useState<string[]>([]);
  const [portalsInitialized, setPortalsInitialized] = useState(false);
  const [visibleBrowser, setVisibleBrowser] = useState(true);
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
            ? `Running pipeline strictly on ${selectedPortals.length} selected portal(s).`
            : 'Watch live pipeline logs below. You can click Stop Pipeline at any time.',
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

  if (metricsQuery.isLoading || runsQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24" />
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-fg">Overview</h1>
          <p className="text-xs text-fg-muted">
            Next scheduled run:{' '}
            {nextSchedule?.nextRunAt
              ? new Date(nextSchedule.nextRunAt).toLocaleString()
              : 'Not scheduled yet'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void metricsQuery.refetch();
              void runsQuery.refetch();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button
            size="sm"
            loading={triggerMutation.isPending}
            disabled={metrics?.runActive}
            onClick={() => {
              if (portalsInitialized && selectedPortals.length === 0) {
                pushToast({
                  title: 'No job portals selected',
                  description: 'Select at least 1 portal in the Job Portals Filter card below.',
                  variant: 'warning',
                });
                return;
              }
              triggerMutation.mutate({
                sources: selectedPortals.length > 0 ? selectedPortals : undefined,
                visibleBrowser,
                maxAgeDays: maxAgeDays === '' ? null : Number(maxAgeDays) || 30,
                yearsOfExperience: expYears === '' ? null : Number(expYears),
                seniority: selectedSeniorities,
              });
            }}
          >
            <Play className="h-3.5 w-3.5" />
            {metrics?.runActive
              ? 'Run in Progress'
              : selectedPortals.length > 0
                ? `Run Pipeline (${selectedPortals.length} portals)`
                : 'Run Pipeline Now'}
          </Button>
          {metrics?.runActive && (
            <Button
              variant="danger"
              size="sm"
              loading={stopMutation.isPending}
              onClick={() => stopMutation.mutate()}
            >
              <Square className="h-3.5 w-3.5" />
              {metrics.cancelling ? 'Force Reset Lock' : 'Stop Pipeline'}
            </Button>
          )}
        </div>
      </div>

      {metrics?.runActive && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent/30 bg-accent/10 p-3 text-xs text-fg">
          <span>
            A pipeline run is currently active. Watch the Live Run Log below or click{' '}
            <strong>Stop Pipeline</strong> to cancel it cleanly.
          </span>
        </div>
      )}

      {/* Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card title="Discovered Jobs">
          <div className="text-2xl font-bold">{totalJobs}</div>
          <p className="mt-1 text-xs text-fg-muted">
            Scored: {metrics?.jobsByStatus.scored ?? 0} · Applied:{' '}
            {metrics?.jobsByStatus.applied ?? 0}
          </p>
        </Card>
        <Card title="Pending Approvals">
          <div className="text-2xl font-bold">{metrics?.pendingApprovals ?? 0}</div>
          <Link to="/approvals" className="mt-1 inline-block text-xs text-accent hover:underline">
            Review approvals queue
          </Link>
        </Card>
        <Card title="LLM Requests Today">
          <div className="text-2xl font-bold">
            {(metrics?.providerUsageToday ?? []).reduce((sum, u) => sum + u.requests, 0)}
          </div>
          <p className="mt-1 text-xs text-fg-muted">
            Tokens: {(metrics?.providerUsageToday ?? []).reduce((sum, u) => sum + u.tokens, 0)}
          </p>
          {providersQuery.data?.providers && (
            <div className="mt-2 flex flex-wrap gap-1">
              {providersQuery.data.providers
                .filter((p) => p.enabled)
                .map((p) => {
                  const h = providersQuery.data?.health?.[p.id];
                  const variant =
                    !h || h.status === 'unknown'
                      ? 'neutral'
                      : h.status === 'healthy'
                        ? 'success'
                        : h.status === 'misconfigured'
                          ? 'danger'
                          : 'warning';
                  return (
                    <Badge key={p.id} variant={variant}>
                      {p.id}: {h?.status ?? 'ready'}
                      {h?.lastErrorCategory ? ` (${h.lastErrorCategory})` : ''}
                    </Badge>
                  );
                })}
            </div>
          )}
        </Card>
        <Card title="Recent Runs">
          <div className="text-2xl font-bold">{runs.length}</div>
          <p className="mt-1 text-xs text-fg-muted">
            Latest:{' '}
            {runs[0] ? (
              <Badge
                variant={
                  runs[0].status === 'failed'
                    ? 'danger'
                    : runs[0].status === 'cancelled'
                      ? 'warning'
                      : 'success'
                }
              >
                {runs[0].status}
              </Badge>
            ) : (
              'None yet'
            )}
          </p>
        </Card>
      </div>

      <Card
        title="Job Portals Filter (Run Selected Portals Only)"
        description="Pick the exact portals this pipeline run should fetch from. Unchecked portals are skipped completely."
      >
        <div className="flex flex-wrap gap-1.5">
          {(sourcesQuery.data?.sources ?? []).map((src) => {
            const active = selectedPortals.includes(src.id);
            return (
              <button
                key={src.id}
                type="button"
                onClick={() =>
                  setSelectedPortals((prev) =>
                    prev.includes(src.id) ? prev.filter((x) => x !== src.id) : [...prev, src.id],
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
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setSelectedPortals(['naukri', 'cuttshort', 'linkedin'])}
          >
            Logged-In Only (Naukri, Cutshort, LinkedIn)
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setSelectedPortals(sourcesQuery.data?.sources.map((s) => s.id) ?? [])}
          >
            Select All
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedPortals([])}>
            Clear
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={savePortalsMutation.isPending}
            disabled={selectedPortals.length === 0}
            onClick={() => savePortalsMutation.mutate(selectedPortals)}
          >
            Save as Default Boards
          </Button>
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-fg">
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
          <label className="flex cursor-pointer items-center gap-2 text-xs text-fg">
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
            <span>Show Chrome Window While Scraping</span>
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="text-xs font-medium text-fg">Experience Search Filter:</span>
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
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['intern', 'Intern'],
                ['entry', 'Entry-level'],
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
                  className={`rounded-sm border px-2 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border-accent bg-accent/15 text-fg'
                      : 'border-border bg-surface text-fg-muted hover:text-fg'
                  }`}
                >
                  {active ? '✓ ' : '+ '}
                  {label}
                </button>
              );
            })}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="ml-auto"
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
        </div>
      </Card>

      <Card title="Live Run Log" description="Streamed in real time via Server-Sent Events">
        <LogStream logs={logs} />
      </Card>

      {queryStatsQuery.data && queryStatsQuery.data.queryPrecision.length > 0 && (
        <Card
          title="Per-Query Discovery Precision"
          description="Share of jobs per search query passing hard gates and scoring above the apply threshold."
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
                    <td className="py-1.5 pr-3">{q.total}</td>
                    <td className="py-1.5 pr-3">{q.passedGate}</td>
                    <td className="py-1.5 pr-3">{q.aboveThreshold}</td>
                    <td className="py-1.5 font-semibold">{Math.round(q.precision * 100)}%</td>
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
