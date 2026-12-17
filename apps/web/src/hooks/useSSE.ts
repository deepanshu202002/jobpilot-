import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { SSEEvent } from '@jobpilot/shared';
import { useUiStore } from '../store/ui.js';

export function useSSE(enabled: boolean): void {
  const queryClient = useQueryClient();
  const pushLog = useUiStore((s) => s.pushLog);
  const pushToast = useUiStore((s) => s.pushToast);

  useEffect(() => {
    if (!enabled) return;

    const es = new EventSource('/api/events', { withCredentials: true });

    const handleEvent = (raw: MessageEvent<string>) => {
      try {
        const evt = JSON.parse(raw.data) as SSEEvent;
        switch (evt.type) {
          case 'run.started':
            pushLog({
              ts: evt.ts,
              runId: evt.runId,
              level: 'info',
              stage: 'run',
              message: `Run started (${evt.trigger})`,
            });
            void queryClient.invalidateQueries({ queryKey: ['runs'] });
            void queryClient.invalidateQueries({ queryKey: ['metrics'] });
            break;
          case 'run.log':
            pushLog({
              ts: evt.ts,
              runId: evt.runId,
              level: evt.level,
              stage: evt.stage,
              message: evt.message,
            });
            break;
          case 'run.finished':
            pushLog({
              ts: evt.ts,
              runId: evt.runId,
              level:
                evt.status === 'failed' ? 'error' : evt.status === 'cancelled' ? 'warn' : 'info',
              stage: 'run',
              message: `Run finished (${evt.status})`,
            });
            if (evt.status === 'cancelled') {
              pushToast({
                title: 'Pipeline stopped',
                description: 'Active run was cancelled cleanly.',
                variant: 'warning',
              });
            }
            void queryClient.invalidateQueries({ queryKey: ['runs'] });
            void queryClient.invalidateQueries({ queryKey: ['metrics'] });
            void queryClient.invalidateQueries({ queryKey: ['audit'] });
            break;
          case 'approval.requested':
          case 'approval.decided':
            void queryClient.invalidateQueries({ queryKey: ['approvals'] });
            void queryClient.invalidateQueries({ queryKey: ['metrics'] });
            break;
          case 'job.updated':
            void queryClient.invalidateQueries({ queryKey: ['jobs'] });
            void queryClient.invalidateQueries({ queryKey: ['job', evt.jobId] });
            void queryClient.invalidateQueries({ queryKey: ['metrics'] });
            break;
          case 'document.updated':
            void queryClient.invalidateQueries({ queryKey: ['job', evt.jobId] });
            break;
          case 'outreach.updated':
            void queryClient.invalidateQueries({ queryKey: ['outreach'] });
            void queryClient.invalidateQueries({ queryKey: ['outreach', evt.outreachId] });
            void queryClient.invalidateQueries({ queryKey: ['job', evt.jobId] });
            break;
          case 'mail.synced':
            void queryClient.invalidateQueries({ queryKey: ['emails'] });
            void queryClient.invalidateQueries({ queryKey: ['outreach'] });
            break;
          case 'application.updated':
            void queryClient.invalidateQueries({ queryKey: ['applications'] });
            void queryClient.invalidateQueries({ queryKey: ['metrics'] });
            break;
          case 'provider.alert':
            pushLog({
              ts: evt.ts,
              runId: null,
              level:
                evt.category === 'quota' ||
                evt.category === 'server' ||
                evt.category === 'network' ||
                evt.category === 'timeout'
                  ? 'warn'
                  : 'error',
              stage: `llm:${evt.providerId}`,
              message: `${evt.message}${evt.fixHint ? ` — Fix: ${evt.fixHint}` : ''}`,
            });
            pushToast({
              title: `Provider alert (${evt.providerId}${evt.category ? `: ${evt.category}` : ''})`,
              description: `${evt.message}${evt.fixHint ? ` — ${evt.fixHint}` : ''}`,
              variant: 'warning',
            });
            void queryClient.invalidateQueries({ queryKey: ['providers'] });
            break;
        }
      } catch {
        // ignore malformed SSE payloads
      }
    };

    const eventTypes = [
      'run.started',
      'run.log',
      'run.finished',
      'approval.requested',
      'approval.decided',
      'job.updated',
      'document.updated',
      'outreach.updated',
      'mail.synced',
      'application.updated',
      'provider.alert',
    ] as const;

    for (const type of eventTypes) {
      es.addEventListener(type, handleEvent);
    }

    return () => {
      es.close();
    };
  }, [enabled, pushLog, pushToast, queryClient]);
}
