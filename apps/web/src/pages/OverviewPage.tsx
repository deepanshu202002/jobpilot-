import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, RefreshCw } from 'lucide-react';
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
  });

  const runsQuery = useQuery({
    queryKey: ['runs'],
    queryFn: apiClient.getRuns,
  });

  const triggerMutation = useMutation({
    mutationFn: apiClient.triggerRun,
    onSuccess: () => {
      pushToast({
        title: 'Run triggered',
        description: 'Watch live pipeline logs below.',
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
            onClick={() => triggerMutation.mutate()}
          >
            <Play className="h-3.5 w-3.5" />
            {metrics?.runActive ? 'Run in Progress' : 'Run Pipeline Now'}
          </Button>
        </div>
      </div>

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
        </Card>
        <Card title="Recent Runs">
          <div className="text-2xl font-bold">{runs.length}</div>
          <p className="mt-1 text-xs text-fg-muted">
            Latest:{' '}
            {runs[0] ? (
              <Badge variant={runs[0].status === 'failed' ? 'danger' : 'success'}>
                {runs[0].status}
              </Badge>
            ) : (
              'None yet'
            )}
          </p>
        </Card>
      </div>

      <Card title="Live Run Log" description="Streamed in real time via Server-Sent Events">
        <LogStream logs={logs} />
      </Card>
    </div>
  );
}
