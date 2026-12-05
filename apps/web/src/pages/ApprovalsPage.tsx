import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function ApprovalsPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const approvalsQuery = useQuery({
    queryKey: ['approvals'],
    queryFn: () => apiClient.getApprovals(),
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

  if (approvalsQuery.isLoading) return <Skeleton className="h-64" />;
  if (approvalsQuery.isError) {
    return (
      <ErrorState
        message={approvalsQuery.error.message}
        onRetry={() => void approvalsQuery.refetch()}
      />
    );
  }

  const all = approvalsQuery.data?.approvals ?? [];
  const pending = all.filter((a) => a.status === 'pending');
  const decided = all.filter((a) => a.status !== 'pending');

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-fg">Approvals Queue ({pending.length} pending)</h1>

      <Card title="Awaiting Your Decision">
        {pending.length === 0 ? (
          <EmptyState
            title="No pending approvals"
            description="Scored jobs with verified tailored documents appear here and in Telegram."
          />
        ) : (
          <div className="space-y-3">
            {pending.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border p-3"
              >
                <div className="flex items-center gap-3">
                  <ScoreRing score={item.score?.score} />
                  <div>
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
                      Channel: {item.channel} · Requested{' '}
                      {new Date(item.requestedAt).toLocaleString()}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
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
                    Approve Apply
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {decided.length > 0 && (
        <Card title="Recent Decisions">
          <div className="space-y-2">
            {decided.slice(0, 20).map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between rounded-sm border border-border px-3 py-2 text-xs"
              >
                <span>{item.job ? `${item.job.title} @ ${item.job.company}` : item.jobId}</span>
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
        </Card>
      )}
    </div>
  );
}
