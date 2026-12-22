import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Columns, Eye, Image as ImageIcon, List, RotateCcw } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Application, Job } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Banner } from '../components/ui/Banner.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Drawer } from '../components/ui/Drawer.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { Timeline, type TimelineItem } from '../components/ui/Timeline.js';
import { useUiStore } from '../store/ui.js';

type AppRow = Application & { job: Job | null };

function screenshotUrl(fullPath: string | null): string | null {
  if (!fullPath) return null;
  const parts = fullPath.split(/[\\/]/);
  const name = parts[parts.length - 1];
  return name ? `/api/outputs/screenshots/${encodeURIComponent(name)}` : null;
}

const KANBAN_COLS = [
  { id: 'prepared', label: 'Prepared' },
  { id: 'awaiting', label: 'Awaiting approval' },
  { id: 'applied', label: 'Applied' },
  { id: 'replied', label: 'Replied' },
  { id: 'interview', label: 'Interview' },
  { id: 'issue', label: 'Rejected / Blocked' },
] as const;

function columnForApp(app: AppRow): (typeof KANBAN_COLS)[number]['id'] {
  const st = String(app.status).toLowerCase();
  if (st.includes('interview')) return 'interview';
  if (st.includes('repl')) return 'replied';
  if (st === 'submitted') return 'applied';
  if (st === 'blocked' || st === 'failed' || st.includes('reject')) return 'issue';
  if (st === 'filled' || app.mode === 'dry_run') return 'prepared';
  return 'awaiting';
}

export function ApplicationsPage() {
  const [viewMode, setViewMode] = useState<'kanban' | 'table'>('kanban');
  const [detailApp, setDetailApp] = useState<AppRow | null>(null);
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const appsQuery = useQuery({
    queryKey: ['applications'],
    queryFn: apiClient.getApplications,
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => apiClient.applyToJob(jobId),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ['applications'] });
      await queryClient.invalidateQueries({ queryKey: ['jobs'] });
      const app = res.application;
      pushToast({
        title: `Application ${app.status}`,
        description: app.error ?? `Mode: ${app.mode}`,
        variant:
          app.status === 'submitted' ? 'success' : app.status === 'blocked' ? 'warning' : 'danger',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Retry failed',
        description: err instanceof Error ? err.message : String(err),
        variant: 'danger',
      });
    },
  });

  const apps = useMemo(() => appsQuery.data?.applications ?? [], [appsQuery.data]);
  const liveMode = prefsQuery.data?.preferences.liveMode ?? false;

  const grouped = useMemo(() => {
    const map = new Map<string, AppRow[]>();
    for (const col of KANBAN_COLS) map.set(col.id, []);
    for (const a of apps) {
      const k = columnForApp(a);
      map.get(k)!.push(a);
    }
    return map;
  }, [apps]);

  if (appsQuery.isLoading) return <Skeleton className="h-64" />;
  if (appsQuery.isError) {
    return (
      <ErrorState message={appsQuery.error.message} onRetry={() => void appsQuery.refetch()} />
    );
  }

  const buildTimeline = (app: AppRow): TimelineItem[] => [
    {
      id: 'created',
      title: 'Application prepared',
      timestamp: app.submittedAt ? new Date(app.submittedAt).toLocaleString() : undefined,
      status: 'completed',
    },
    {
      id: 'filled',
      title: app.mode === 'submitted' ? 'Form submitted' : 'Dry-run form preview captured',
      description: app.error ?? undefined,
      timestamp: app.submittedAt ? new Date(app.submittedAt).toLocaleString() : undefined,
      status:
        app.status === 'submitted'
          ? 'completed'
          : app.status === 'blocked' || app.status === 'failed'
            ? 'error'
            : 'current',
    },
    {
      id: 'followup',
      title: 'Recruiter reply / interview',
      description: 'Tracked automatically once Gmail is connected.',
      status: 'pending',
    },
  ];

  const renderDetailDrawerContent = (app: AppRow) => {
    const imgUrl = screenshotUrl(app.screenshotPath);
    return (
      <div className="space-y-5 text-xs">
        <div className="flex flex-wrap gap-2">
          <Badge variant={app.mode === 'submitted' ? 'success' : 'warning'}>
            {app.mode === 'submitted' ? 'live submit' : 'dry_run (not submitted)'}
          </Badge>
          <Badge
            variant={
              app.status === 'submitted'
                ? 'success'
                : app.status === 'filled'
                  ? 'info'
                  : app.status === 'blocked'
                    ? 'warning'
                    : 'danger'
            }
          >
            {app.status}
          </Badge>
        </div>

        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Timeline
          </h3>
          <Timeline items={buildTimeline(app)} />
        </div>

        {imgUrl && (
          <div>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
              <ImageIcon className="h-3.5 w-3.5" />
              Captured Form Screenshot
            </h3>
            <img
              src={imgUrl}
              alt="Application form screenshot"
              className="w-full rounded-md border border-border"
            />
          </div>
        )}

        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Answers &amp; Resume
          </h3>
          <p className="text-fg-muted">
            Form answers come strictly from your verified{' '}
            <Link to="/answers" className="font-medium text-accent underline">
              Answer Bank
            </Link>{' '}
            and{' '}
            <Link to="/profile" className="font-medium text-accent underline">
              Profile facts
            </Link>
            .
            {app.tailoredDocumentId ? ' A tailored resume package was linked to this run.' : ''}
          </p>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-fg">Applications ({apps.length})</h1>
          <p className="text-xs text-fg-muted">
            Track status timelines, form screenshots, and answers submitted.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-sm border border-border bg-surface-muted p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('kanban')}
              className={`inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium ${
                viewMode === 'kanban' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              <Columns className="h-3.5 w-3.5" />
              Kanban
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium ${
                viewMode === 'table' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              Table
            </button>
          </div>
          <Badge variant={liveMode ? 'accent' : 'warning'}>
            {liveMode ? 'Live Submit Active' : 'Dry-Run (Not Submitted)'}
          </Badge>
        </div>
      </div>

      {!liveMode && (
        <Banner variant="warning" title="Dry-Run Mode is active">
          Approved jobs capture form screenshots without submitting. Turn on{' '}
          <strong>Live Mode</strong> in{' '}
          <Link to="/settings" className="font-semibold text-accent underline">
            Settings
          </Link>{' '}
          when ready.
        </Banner>
      )}

      {apps.length === 0 ? (
        <Card>
          <EmptyState
            title="No applications recorded yet"
            description="Approve a job in the Approvals queue or iMessage to trigger the browser applier."
          />
        </Card>
      ) : viewMode === 'kanban' ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {KANBAN_COLS.map((col) => {
            const colApps = grouped.get(col.id) ?? [];
            return (
              <div
                key={col.id}
                className="flex flex-col rounded-md border border-border bg-surface-muted/40 p-2.5"
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-xs font-semibold text-fg">{col.label}</span>
                  <Badge variant="neutral">{colApps.length}</Badge>
                </div>
                <div className="space-y-2">
                  {colApps.length === 0 ? (
                    <div className="rounded-sm border border-dashed border-border p-3 text-center text-[11px] text-fg-muted">
                      Empty
                    </div>
                  ) : (
                    colApps.map((app) => (
                      <div
                        key={app.id}
                        className="space-y-1.5 rounded-sm border border-border bg-surface p-3 text-xs shadow-sm"
                      >
                        {app.job ? (
                          <Link
                            to={`/jobs/${app.job.id}`}
                            className="block truncate font-semibold text-fg hover:text-accent"
                          >
                            {app.job.title}
                          </Link>
                        ) : (
                          <div className="font-semibold">{app.jobId}</div>
                        )}
                        <div className="truncate text-fg-muted">{app.job?.company ?? '—'}</div>
                        {app.error && (
                          <p className="line-clamp-2 text-[11px] text-warning">{app.error}</p>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
                          <button
                            type="button"
                            onClick={() => setDetailApp(app)}
                            className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                          >
                            <Eye className="h-3 w-3" />
                            Timeline & Answers
                          </button>
                          {app.status !== 'submitted' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={retryMutation.isPending}
                              onClick={() => retryMutation.mutate(app.jobId)}
                            >
                              <RotateCcw className="h-3 w-3" />
                              Retry
                            </Button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Card>
          <div className="space-y-2.5">
            {apps.map((app) => {
              const imgUrl = screenshotUrl(app.screenshotPath);
              return (
                <div
                  key={app.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border p-3"
                >
                  <div className="space-y-1">
                    {app.job ? (
                      <Link
                        to={`/jobs/${app.job.id}`}
                        className="text-sm font-semibold text-fg hover:text-accent"
                      >
                        {app.job.title} — {app.job.company}
                      </Link>
                    ) : (
                      <span className="text-sm font-semibold">{app.jobId}</span>
                    )}
                    <p className="text-xs text-fg-muted">
                      {app.submittedAt
                        ? new Date(app.submittedAt).toLocaleString()
                        : 'Pending timestamp'}
                      {app.error ? ` · ${app.error}` : ''}
                    </p>
                    {(app.status === 'blocked' || app.status === 'failed') && (
                      <p className="text-xs text-fg-muted">
                        Need to add an answer or check your uploaded resume? Open{' '}
                        <Link to="/answers" className="font-medium text-accent underline">
                          Answer Bank
                        </Link>{' '}
                        or{' '}
                        <Link to="/resumes" className="font-medium text-accent underline">
                          Resumes
                        </Link>
                        , then click Retry.
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={app.mode === 'submitted' ? 'success' : 'warning'}>
                      {app.mode === 'submitted' ? 'live submit' : 'dry_run'}
                    </Badge>
                    <Badge
                      variant={
                        app.status === 'submitted'
                          ? 'success'
                          : app.status === 'filled'
                            ? 'info'
                            : app.status === 'blocked'
                              ? 'warning'
                              : 'danger'
                      }
                    >
                      {app.status}
                    </Badge>
                    <Button variant="secondary" size="sm" onClick={() => setDetailApp(app)}>
                      <Eye className="h-3.5 w-3.5" />
                      {imgUrl ? 'Details & Shot' : 'Details'}
                    </Button>
                    {app.status !== 'submitted' && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={retryMutation.isPending}
                        onClick={() => retryMutation.mutate(app.jobId)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Retry
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Drawer
        open={detailApp !== null}
        onOpenChange={(open) => {
          if (!open) setDetailApp(null);
        }}
        title={detailApp?.job ? detailApp.job.title : 'Application Details'}
        description={detailApp?.job ? detailApp.job.company : undefined}
        size="lg"
      >
        {detailApp && renderDetailDrawerContent(detailApp)}
      </Drawer>
    </div>
  );
}
