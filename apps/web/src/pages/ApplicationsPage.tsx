import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Image as ImageIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';

function screenshotUrl(fullPath: string | null): string | null {
  if (!fullPath) return null;
  const parts = fullPath.split(/[\\/]/);
  const name = parts[parts.length - 1];
  return name ? `/api/outputs/screenshots/${encodeURIComponent(name)}` : null;
}

export function ApplicationsPage() {
  const [previewImg, setPreviewImg] = useState<string | null>(null);

  const appsQuery = useQuery({
    queryKey: ['applications'],
    queryFn: apiClient.getApplications,
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  if (appsQuery.isLoading) return <Skeleton className="h-64" />;
  if (appsQuery.isError) {
    return (
      <ErrorState message={appsQuery.error.message} onRetry={() => void appsQuery.refetch()} />
    );
  }

  const apps = appsQuery.data?.applications ?? [];
  const liveMode = prefsQuery.data?.preferences.liveMode ?? false;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-fg">Applications ({apps.length})</h1>
        <Badge variant={liveMode ? 'danger' : 'warning'}>
          {liveMode
            ? 'LIVE MODE (Submits Real Applications)'
            : 'DRY-RUN MODE (Previews Only — Not Submitted)'}
        </Badge>
      </div>

      {!liveMode && (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-fg">
          <strong>Dry-Run Mode is active:</strong> Approved jobs take screenshots and stop before
          clicking Apply/Submit, so they will not show up on Naukri/Cutshort/LinkedIn yet. To submit
          real applications after approval, turn on <strong>Live Mode</strong> in{' '}
          <Link to="/settings" className="font-semibold text-accent underline">
            Settings
          </Link>
          .
        </div>
      )}

      <Card description="Review submission results and full-page screenshots captured by the browser applier.">
        {apps.length === 0 ? (
          <EmptyState
            title="No applications recorded yet"
            description="Approve a job in the Approvals queue or Telegram to trigger the browser applier."
          />
        ) : (
          <div className="space-y-3">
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
                  </div>

                  <div className="flex items-center gap-2">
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
                    {imgUrl && (
                      <Button variant="secondary" size="sm" onClick={() => setPreviewImg(imgUrl)}>
                        <ImageIcon className="h-3.5 w-3.5" />
                        Screenshot
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Dialog.Root open={Boolean(previewImg)} onOpenChange={(o) => !o && setPreviewImg(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[92vw] max-w-4xl -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-md border border-border bg-surface p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <Dialog.Title className="text-sm font-semibold">Application Screenshot</Dialog.Title>
              <Button variant="secondary" size="sm" onClick={() => setPreviewImg(null)}>
                Close
              </Button>
            </div>
            {previewImg && (
              <img
                src={previewImg}
                alt="Dry-run application screenshot"
                className="w-full rounded-sm border border-border"
              />
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
