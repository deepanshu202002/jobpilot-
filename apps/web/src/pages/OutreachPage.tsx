import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input, Textarea } from '../components/ui/Input.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function OutreachPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [roleTag, setRoleTag] = useState('AI Engineer');
  const [subjectTemplate, setSubjectTemplate] = useState(
    'Application for {{title}} at {{company}}',
  );
  const [bodyTemplate, setBodyTemplate] = useState(
    'Hi Hiring Team,\n\nI recently applied for {{title}} at {{company}}. Highlights from my background:\n{{facts}}\n\nBest regards',
  );

  const emailsQuery = useQuery({ queryKey: ['emails'], queryFn: apiClient.getEmails });
  const outreachQuery = useQuery({ queryKey: ['outreach'], queryFn: apiClient.getOutreach });
  const templatesQuery = useQuery({ queryKey: ['templates'], queryFn: apiClient.getTemplates });

  const syncMutation = useMutation({
    mutationFn: apiClient.syncEmails,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['emails'] });
      pushToast({ title: `Synced ${res.synced} email(s)`, variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Gmail sync failed',
        description: err instanceof Error ? err.message : 'Check Gmail credentials in Settings',
        variant: 'danger',
      });
    },
  });

  const createTemplateMutation = useMutation({
    mutationFn: () =>
      apiClient.createTemplate({
        roleTag: roleTag.trim(),
        subjectTemplate: subjectTemplate.trim(),
        bodyTemplate: bodyTemplate.trim(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      pushToast({ title: 'Email template saved', variant: 'success' });
    },
  });

  const deleteTemplateMutation = useMutation({
    mutationFn: apiClient.deleteTemplate,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['templates'] }),
  });

  const decideOutreachMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approved' | 'discarded' }) =>
      apiClient.decideOutreach(id, decision),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['outreach'] }),
  });

  if (emailsQuery.isLoading || outreachQuery.isLoading || templatesQuery.isLoading) {
    return <Skeleton className="h-64" />;
  }
  if (emailsQuery.isError) {
    return (
      <ErrorState message={emailsQuery.error.message} onRetry={() => void emailsQuery.refetch()} />
    );
  }

  const emails = emailsQuery.data?.emails ?? [];
  const summary = emailsQuery.data?.dailySummary ?? '';
  const outreachList = outreachQuery.data?.outreach ?? [];
  const templates = templatesQuery.data?.templates ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-fg">Outreach & Email Tracking</h1>
        <Button
          variant="secondary"
          size="sm"
          loading={syncMutation.isPending}
          onClick={() => syncMutation.mutate()}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Sync Gmail Inbox
        </Button>
      </div>

      {summary && (
        <Card title="Daily Summary Snapshot">
          <pre className="whitespace-pre-wrap font-mono text-xs text-fg">{summary}</pre>
        </Card>
      )}

      <Card
        title={`Tracked Recruiter Replies (${emails.length})`}
        description="Classified automatically into interview, assessment, rejection, alert, or other."
      >
        {emails.length === 0 ? (
          <EmptyState
            title="No tracked emails yet"
            description="Connect Gmail in Settings and click Sync Gmail Inbox (or run the pipeline)."
          />
        ) : (
          <div className="space-y-2">
            {emails.map((e) => (
              <div
                key={e.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border p-3 text-xs"
              >
                <div>
                  <p className="font-semibold text-fg">{e.subject}</p>
                  <p className="text-fg-muted">
                    From: {e.fromAddr} · {new Date(e.receivedAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {e.applicationId && <Badge variant="info">Linked to application</Badge>}
                  <Badge
                    variant={
                      e.classification === 'interview' || e.classification === 'assessment'
                        ? 'success'
                        : e.classification === 'rejection'
                          ? 'danger'
                          : 'neutral'
                    }
                  >
                    {e.classification}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title={`Outreach Drafts (${outreachList.length})`}
        description="Drafts are saved to Gmail Drafts and never auto-sent."
      >
        {outreachList.length === 0 ? (
          <EmptyState
            title="No outreach drafts yet"
            description="Draft a role-specific recruiter email from any Job Detail page."
          />
        ) : (
          <div className="space-y-2">
            {outreachList.map((o) => (
              <div
                key={o.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border p-3 text-xs"
              >
                <div>
                  <p className="font-semibold text-fg">
                    To: {o.toEmail} {o.job ? `· ${o.job.title} @ ${o.job.company}` : ''}
                  </p>
                  <p className="text-fg-muted">
                    {o.gmailDraftId ? `Gmail Draft: ${o.gmailDraftId}` : 'Local draft'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={o.status === 'approved' ? 'success' : 'neutral'}>
                    {o.status}
                  </Badge>
                  {o.status === 'drafted' && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          decideOutreachMutation.mutate({ id: o.id, decision: 'discarded' })
                        }
                      >
                        <X className="h-3.5 w-3.5" />
                        Discard
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          decideOutreachMutation.mutate({ id: o.id, decision: 'approved' })
                        }
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="Role-Specific Email Templates"
        description="Supports {{title}}, {{company}}, and {{facts}} placeholders."
      >
        <form
          className="mb-4 space-y-3 border-b border-border pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            createTemplateMutation.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input label="Role Tag" value={roleTag} onChange={(e) => setRoleTag(e.target.value)} />
            <Input
              label="Subject Template"
              value={subjectTemplate}
              onChange={(e) => setSubjectTemplate(e.target.value)}
            />
          </div>
          <Textarea
            label="Body Template"
            rows={4}
            value={bodyTemplate}
            onChange={(e) => setBodyTemplate(e.target.value)}
          />
          <Button type="submit" size="sm" loading={createTemplateMutation.isPending}>
            <Plus className="h-3.5 w-3.5" />
            Save Template
          </Button>
        </form>

        <div className="space-y-2">
          {templates.map((t) => (
            <div
              key={t.id}
              className="flex items-start justify-between gap-2 rounded-sm border border-border p-3 text-xs"
            >
              <div>
                <Badge variant="info">{t.roleTag}</Badge>
                <p className="mt-1 font-semibold text-fg">{t.subjectTemplate}</p>
                <p className="mt-0.5 whitespace-pre-wrap text-fg-muted">{t.bodyTemplate}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Delete template"
                onClick={() => deleteTemplateMutation.mutate(t.id)}
              >
                <Trash2 className="h-4 w-4 text-danger" />
              </Button>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
