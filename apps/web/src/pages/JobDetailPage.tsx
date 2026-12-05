import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, RefreshCw, SkipForward } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function JobDetailPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const jobQuery = useQuery({
    queryKey: ['job', id],
    queryFn: () => apiClient.getJob(id),
    enabled: Boolean(id),
  });

  const scoreMutation = useMutation({
    mutationFn: () => apiClient.scoreJob(id),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['job', id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      pushToast({
        title: `Scored ${res.score.score}/100`,
        variant: 'success',
      });
    },
  });

  const skipMutation = useMutation({
    mutationFn: () => apiClient.skipJob(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['job', id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      pushToast({ title: 'Job skipped', variant: 'info' });
    },
  });

  if (jobQuery.isLoading) return <Skeleton className="h-64" />;
  if (jobQuery.isError) {
    return <ErrorState message={jobQuery.error.message} onRetry={() => void jobQuery.refetch()} />;
  }

  const data = jobQuery.data;
  if (!data) return null;

  const { job, latestScore, chosenResume } = data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/jobs"
            className="inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Jobs
          </Link>
          <ScoreRing score={latestScore?.score} size={52} />
          <div>
            <h1 className="text-lg font-bold text-fg">{job.title}</h1>
            <p className="text-xs text-fg-muted">
              {job.company} · {job.location} {job.remote ? '· Remote' : ''} · Source: {job.source}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={scoreMutation.isPending}
            onClick={() => scoreMutation.mutate()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Re-score
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={skipMutation.isPending}
            onClick={() => skipMutation.mutate()}
          >
            <SkipForward className="h-3.5 w-3.5" />
            Skip
          </Button>
          <a
            href={job.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border bg-surface px-3 text-xs font-medium text-fg hover:bg-surface-muted"
          >
            Open Posting
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {latestScore && (
        <Card title="Match Analysis" description={`Model: ${latestScore.model}`}>
          <div className="space-y-3 text-sm">
            {chosenResume && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-fg-muted">Chosen Base Resume:</span>
                <Badge variant="info">
                  {chosenResume.label} ({chosenResume.roleTag})
                </Badge>
              </div>
            )}

            {latestScore.reasons.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  Reasons
                </h3>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg">
                  {latestScore.reasons.map((r, idx) => (
                    <li key={idx}>{r}</li>
                  ))}
                </ul>
              </div>
            )}

            {latestScore.hardMismatches.length > 0 && (
              <div className="rounded-sm border border-danger/40 bg-danger/10 p-3">
                <h3 className="text-xs font-semibold text-danger">Hard Mismatches</h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-danger">
                  {latestScore.hardMismatches.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      )}

      <Card title="Job Description">
        <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-fg">
          {job.description || 'No description provided.'}
        </pre>
      </Card>
    </div>
  );
}
