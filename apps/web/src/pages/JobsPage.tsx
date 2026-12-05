import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, SlidersHorizontal } from 'lucide-react';
import { Link } from 'react-router-dom';
import { JOB_STATUSES, type JobStatus } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input } from '../components/ui/Input.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function JobsPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<JobStatus | ''>('');
  const [source, setSource] = useState('');
  const [minScore, setMinScore] = useState('');
  const [page, setPage] = useState(1);
  const [showSources, setShowSources] = useState(false);

  const [ghBoards, setGhBoards] = useState('');
  const [leverSites, setLeverSites] = useState('');
  const [ashbyBoards, setAshbyBoards] = useState('');
  const [adzunaQueries, setAdzunaQueries] = useState('');

  const jobsQuery = useQuery({
    queryKey: ['jobs', { search, status, source, minScore, page }],
    queryFn: () =>
      apiClient.getJobs({
        search: search || undefined,
        status: status || undefined,
        source: source || undefined,
        minScore: minScore ? Number(minScore) : undefined,
        sortBy: 'score',
        sortDir: 'desc',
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
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sources'] });
      pushToast({ title: 'Source boards saved', variant: 'success' });
      setShowSources(false);
    },
  });

  if (jobsQuery.isLoading) return <Skeleton className="h-64" />;
  if (jobsQuery.isError) {
    return (
      <ErrorState message={jobsQuery.error.message} onRetry={() => void jobsQuery.refetch()} />
    );
  }

  const items = jobsQuery.data?.items ?? [];
  const total = jobsQuery.data?.total ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-fg">Discovered Jobs ({total})</h1>
        <Button variant="secondary" size="sm" onClick={() => setShowSources((v) => !v)}>
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Configure Job Boards
        </Button>
      </div>

      {showSources && (
        <Card
          title="Company Job Board Slugs & Queries"
          description="Configure Greenhouse, Lever, and Ashby company board tokens (comma-separated). Remotive runs automatically."
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Greenhouse Boards"
              value={ghBoards}
              onChange={(e) => setGhBoards(e.target.value)}
              placeholder="anthropic, stripe, openai"
            />
            <Input
              label="Lever Sites"
              value={leverSites}
              onChange={(e) => setLeverSites(e.target.value)}
              placeholder="mistral, scaleai"
            />
            <Input
              label="Ashby Boards"
              value={ashbyBoards}
              onChange={(e) => setAshbyBoards(e.target.value)}
              placeholder="perplexity, linear"
            />
            <Input
              label="Adzuna Search Queries"
              value={adzunaQueries}
              onChange={(e) => setAdzunaQueries(e.target.value)}
              placeholder="ai engineer, ml engineer"
            />
          </div>
          <div className="mt-3">
            <Button
              size="sm"
              loading={saveSourcesMutation.isPending}
              onClick={() => saveSourcesMutation.mutate()}
            >
              Save Board Tokens
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Input
            placeholder="Search title, company, location..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as JobStatus | '');
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="">All Statuses</option>
            {JOB_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by source"
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(1);
            }}
            className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
          >
            <option value="">All Sources</option>
            {(sourcesQuery.data?.sources ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <Input
            type="number"
            min={0}
            max={100}
            placeholder="Min score (e.g. 70)"
            value={minScore}
            onChange={(e) => {
              setMinScore(e.target.value);
              setPage(1);
            }}
          />
        </div>
      </Card>

      {items.length === 0 ? (
        <EmptyState
          title="No jobs match these filters"
          description="Configure job board tokens or trigger a pipeline run from Overview."
        />
      ) : (
        <div className="space-y-2">
          {items.map((job) => (
            <div
              key={job.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface p-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <ScoreRing score={job.latestScore?.score} />
                <div className="min-w-0">
                  <Link
                    to={`/jobs/${job.id}`}
                    className="block truncate text-sm font-semibold text-fg hover:text-accent"
                  >
                    {job.title}
                  </Link>
                  <p className="text-xs text-fg-muted">
                    {job.company} · {job.location} {job.remote ? '· Remote' : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Badge variant="neutral">{job.source}</Badge>
                <Badge
                  variant={
                    job.status === 'scored' || job.status === 'applied'
                      ? 'success'
                      : job.status === 'below_threshold' || job.status === 'skipped'
                        ? 'neutral'
                        : 'info'
                  }
                >
                  {job.status}
                </Badge>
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
          ))}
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
