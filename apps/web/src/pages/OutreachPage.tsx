import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  Clock,
  Edit3,
  Plus,
  RefreshCw,
  Send,
  ShieldBan,
  Trash2,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type {
  EmailTemplate,
  Outreach,
  OutreachKind,
  OutreachTone,
  SuppressionReason,
} from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input, Textarea } from '../components/ui/Input.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

type OutreachTab = 'approvals' | 'history' | 'replies' | 'suppression' | 'templates';

export function OutreachPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [tab, setTab] = useState<OutreachTab>('approvals');
  const [companyFilter, setCompanyFilter] = useState('');
  const [selectedOutreachId, setSelectedOutreachId] = useState<string>('');
  const [editSubject, setEditSubject] = useState('');
  const [editBody, setEditBody] = useState('');

  // Suppression form state
  const [suppressTarget, setSuppressTarget] = useState('');
  const [suppressReason, setSuppressReason] = useState<SuppressionReason>('user_blocked');

  // Template form state
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [roleTag, setRoleTag] = useState('AI Engineer');
  const [tplTone, setTplTone] = useState<OutreachTone>('concise');
  const [tplKind, setTplKind] = useState<OutreachKind>('application');
  const [subjectTemplate, setSubjectTemplate] = useState(
    'Application for {{role}} at {{company}} — {{name}}',
  );
  const [bodyTemplate, setBodyTemplate] = useState(
    'Hi Hiring Team,\n\nI recently applied for {{role}} at {{company}}. Highlight: {{project_highlight}}\n\nBest regards,\n{{name}}',
  );

  const emailsQuery = useQuery({ queryKey: ['emails'], queryFn: apiClient.getEmails });
  const outreachQuery = useQuery({ queryKey: ['outreach'], queryFn: apiClient.getOutreach });
  const templatesQuery = useQuery({ queryKey: ['templates'], queryFn: apiClient.getTemplates });
  const suppressionQuery = useQuery({
    queryKey: ['suppression'],
    queryFn: apiClient.getSuppression,
  });

  const detailQuery = useQuery({
    queryKey: ['outreach', selectedOutreachId || 'none'],
    queryFn: () => apiClient.getOutreachDetail(selectedOutreachId),
    enabled: Boolean(selectedOutreachId),
  });

  const syncMutation = useMutation({
    mutationFn: apiClient.syncEmails,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['emails'] });
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      void queryClient.invalidateQueries({ queryKey: ['suppression'] });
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

  const saveEditMutation = useMutation({
    mutationFn: () =>
      apiClient.updateOutreach(selectedOutreachId, {
        subject: editSubject,
        body: editBody,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      void queryClient.invalidateQueries({ queryKey: ['outreach', res.outreach.id] });
      pushToast({
        title:
          res.outreach.validationStatus === 'passed'
            ? 'Outreach updated'
            : 'Updated with grounding warnings',
        variant: res.outreach.validationStatus === 'passed' ? 'success' : 'warning',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const decideMutation = useMutation({
    mutationFn: ({
      id,
      decision,
      sendImmediately,
    }: {
      id: string;
      decision: 'approved' | 'discarded';
      sendImmediately?: boolean;
    }) => apiClient.decideOutreach(id, decision, Boolean(sendImmediately)),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      void queryClient.invalidateQueries({ queryKey: ['outreach', res.outreach.id] });
      pushToast({
        title:
          res.outreach.status === 'sent'
            ? 'Email approved & sent'
            : `Outreach ${res.outreach.status}`,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Action failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const sendMutation = useMutation({
    mutationFn: apiClient.sendOutreach,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      void queryClient.invalidateQueries({ queryKey: ['outreach', res.outreach.id] });
      pushToast({ title: `Sent email to ${res.outreach.toEmail}`, variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Send blocked',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const followUpMutation = useMutation({
    mutationFn: apiClient.draftFollowUp,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      setSelectedOutreachId(res.outreach.id);
      setEditSubject(res.outreach.subject);
      setEditBody(res.outreach.body);
      pushToast({ title: 'Follow-up draft created (awaiting approval)', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Follow-up failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const addSuppressionMutation = useMutation({
    mutationFn: () =>
      apiClient.addSuppression({
        emailOrDomain: suppressTarget.trim(),
        reason: suppressReason,
      }),
    onSuccess: () => {
      setSuppressTarget('');
      void queryClient.invalidateQueries({ queryKey: ['suppression'] });
      pushToast({ title: 'Added to suppression list', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Failed to add suppression',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const deleteSuppressionMutation = useMutation({
    mutationFn: apiClient.deleteSuppression,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['suppression'] });
      pushToast({ title: 'Removed from suppression list', variant: 'info' });
    },
  });

  const saveTemplateMutation = useMutation({
    mutationFn: () => {
      const payload = {
        roleTag: roleTag.trim(),
        tone: tplTone,
        kind: tplKind,
        subjectTemplate: subjectTemplate.trim(),
        bodyTemplate: bodyTemplate.trim(),
        variables: ['name', 'role', 'company', 'project_highlight'],
      };
      return editingTemplateId
        ? apiClient.updateTemplate(editingTemplateId, payload)
        : apiClient.createTemplate(payload);
    },
    onSuccess: () => {
      setEditingTemplateId(null);
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      pushToast({ title: 'Email template saved', variant: 'success' });
    },
  });

  const deleteTemplateMutation = useMutation({
    mutationFn: apiClient.deleteTemplate,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['templates'] }),
  });

  const outreachList = outreachQuery.data?.outreach ?? [];
  const filteredOutreach = useMemo(() => {
    const q = companyFilter.trim().toLowerCase();
    if (!q) return outreachList;
    return outreachList.filter(
      (o) =>
        o.toEmail.toLowerCase().includes(q) ||
        (o.job?.company ?? '').toLowerCase().includes(q) ||
        (o.job?.title ?? '').toLowerCase().includes(q) ||
        o.subject.toLowerCase().includes(q),
    );
  }, [companyFilter, outreachList]);

  if (emailsQuery.isLoading || outreachQuery.isLoading || templatesQuery.isLoading) {
    return <Skeleton className="h-64" />;
  }
  if (emailsQuery.isError) {
    return (
      <ErrorState message={emailsQuery.error.message} onRetry={() => void emailsQuery.refetch()} />
    );
  }
  if (outreachQuery.isError) {
    return (
      <ErrorState
        message={outreachQuery.error.message}
        onRetry={() => void outreachQuery.refetch()}
      />
    );
  }

  const emails = emailsQuery.data?.emails ?? [];
  const stats = outreachQuery.data?.stats;
  const templates = templatesQuery.data?.templates ?? [];
  const suppressionEntries = suppressionQuery.data?.entries ?? [];

  const pendingApprovals = filteredOutreach.filter(
    (o) => o.status === 'pending_approval' || o.status === 'drafted',
  );
  const repliesCount = emails.filter(
    (e) =>
      e.classification === 'interview' ||
      e.classification === 'assessment' ||
      e.classification === 'rejection',
  ).length;
  const bouncesCount = emails.filter((e) => e.classification === 'bounce').length;
  const selectedItem =
    outreachList.find((o) => o.id === selectedOutreachId) ?? detailQuery.data?.outreach ?? null;

  const selectItem = (o: Outreach) => {
    setSelectedOutreachId(o.id);
    setEditSubject(o.subject);
    setEditBody(o.body);
  };

  const loadTemplateForEdit = (t: EmailTemplate) => {
    setEditingTemplateId(t.id);
    setRoleTag(t.roleTag);
    setTplTone(t.tone ?? 'concise');
    setTplKind(t.kind ?? 'application');
    setSubjectTemplate(t.subjectTemplate);
    setBodyTemplate(t.bodyTemplate);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-fg">Outreach & Mail Dashboard</h1>
          <p className="text-xs text-fg-muted">
            Grounded emails, explicit approvals, thread tracking, and suppression controls.
          </p>
        </div>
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

      {/* Stats Summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card>
          <p className="text-xs text-fg-muted">Sent Today vs Cap</p>
          <p className="mt-1 text-lg font-bold text-fg">
            {stats?.sentToday ?? 0} / {stats?.dailyCap ?? 10}
          </p>
          <Badge variant={stats?.mailSendMode === 'send' ? 'warning' : 'info'}>
            {stats?.mailSendMode === 'send' ? 'Send Mode (Opt-In)' : 'Draft Mode (Safe)'}
          </Badge>
        </Card>
        <Card>
          <p className="text-xs text-fg-muted">Pending / Drafts</p>
          <p className="mt-1 text-lg font-bold text-fg">{pendingApprovals.length}</p>
          <span className="text-[11px] text-fg-muted">Awaiting review</span>
        </Card>
        <Card>
          <p className="text-xs text-fg-muted">Replies & Bounces</p>
          <p className="mt-1 text-lg font-bold text-fg">
            {repliesCount} / {bouncesCount}
          </p>
          <span className="text-[11px] text-fg-muted">Replies / Bounces</span>
        </Card>
        <Card>
          <p className="text-xs text-fg-muted">Suppressed Targets</p>
          <p className="mt-1 text-lg font-bold text-fg">{suppressionEntries.length}</p>
          <span className="text-[11px] text-fg-muted">Never contacted again</span>
        </Card>
      </div>

      {/* Tabs + Company Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div role="tablist" aria-label="Outreach sections" className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'approvals', label: `Pending Approvals (${pendingApprovals.length})` },
              { id: 'history', label: `All Outreach (${filteredOutreach.length})` },
              { id: 'replies', label: `Replies & Bounces (${emails.length})` },
              { id: 'suppression', label: `Suppression (${suppressionEntries.length})` },
              { id: 'templates', label: `Templates (${templates.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === t.id
                  ? 'bg-accent text-accent-fg'
                  : 'border border-border bg-surface text-fg-muted hover:text-fg'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {(tab === 'approvals' || tab === 'history') && (
          <div className="w-60">
            <Input
              aria-label="Filter by company or email"
              placeholder="Filter company, role, email..."
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
            />
          </div>
        )}
      </div>

      {/* Approvals & History Tabs */}
      {(tab === 'approvals' || tab === 'history') && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card
            title={tab === 'approvals' ? 'Awaiting Approval & Drafts' : 'Per-Company History'}
            description="Click any email to inspect, edit, verify grounding, or approve."
          >
            {(tab === 'approvals' ? pendingApprovals : filteredOutreach).length === 0 ? (
              <EmptyState
                title="No outreach items here"
                description="Open any job and click Write Email to discover contacts and compose a draft."
              />
            ) : (
              <div className="space-y-2">
                {(tab === 'approvals' ? pendingApprovals : filteredOutreach).map((o) => (
                  <div
                    key={o.id}
                    onClick={() => selectItem(o)}
                    className={`cursor-pointer rounded-sm border p-3 text-xs transition-colors ${
                      selectedOutreachId === o.id
                        ? 'border-accent bg-accent/10'
                        : 'border-border hover:bg-surface-muted/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-fg">
                        {o.job ? `${o.job.company} · ${o.job.title}` : o.toEmail}
                      </span>
                      <div className="flex items-center gap-1">
                        <Badge variant="neutral">{o.kind}</Badge>
                        <Badge
                          variant={
                            o.status === 'sent' || o.status === 'replied' || o.status === 'approved'
                              ? 'success'
                              : o.status === 'bounced' ||
                                  o.status === 'failed' ||
                                  o.status === 'suppressed'
                                ? 'danger'
                                : o.status === 'pending_approval'
                                  ? 'warning'
                                  : 'info'
                          }
                        >
                          {o.status}
                        </Badge>
                      </div>
                    </div>
                    <p className="mt-1 font-medium text-fg">{o.subject || '(no subject)'}</p>
                    <p className="text-fg-muted">
                      To: {o.toEmail} · {new Date(o.createdAt).toLocaleString()}
                    </p>
                    {o.error && <p className="mt-1 text-danger">Error: {o.error}</p>}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title="Message Inspector & Approval">
            {!selectedItem ? (
              <EmptyState
                title="Select an outreach draft"
                description="Choose an item on the left to review its exact message, attachments, grounding, and timeline."
              />
            ) : (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-fg">To: {selectedItem.toEmail}</p>
                    {selectedItem.jobId && (
                      <Link
                        to={`/jobs/${selectedItem.jobId}`}
                        className="text-accent hover:underline"
                      >
                        Open Job Detail →
                      </Link>
                    )}
                  </div>
                  <Badge
                    variant={selectedItem.validationStatus === 'passed' ? 'success' : 'warning'}
                  >
                    Grounding: {selectedItem.validationStatus}
                  </Badge>
                </div>

                {selectedItem.violations.length > 0 && (
                  <div className="rounded-sm border border-warning/40 bg-warning/10 p-2 text-warning">
                    <div className="flex items-center gap-1 font-semibold">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Grounding Warnings
                    </div>
                    <ul className="mt-1 list-disc pl-4">
                      {selectedItem.violations.map((v, i) => (
                        <li key={i}>{v}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <Input
                  label="Subject"
                  value={editSubject}
                  onChange={(e) => setEditSubject(e.target.value)}
                />
                <Textarea
                  label="Body"
                  rows={8}
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                />

                <div className="flex flex-wrap gap-2">
                  {selectedItem.status !== 'sent' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={saveEditMutation.isPending}
                      onClick={() => saveEditMutation.mutate()}
                    >
                      Save Edits
                    </Button>
                  )}
                  {(selectedItem.status === 'drafted' ||
                    selectedItem.status === 'pending_approval') && (
                    <>
                      <Button
                        size="sm"
                        loading={decideMutation.isPending}
                        onClick={() =>
                          decideMutation.mutate({
                            id: selectedItem.id,
                            decision: 'approved',
                            sendImmediately: stats?.mailSendMode === 'send',
                          })
                        }
                      >
                        <Check className="h-3.5 w-3.5" />
                        {stats?.mailSendMode === 'send' ? 'Approve & Send' : 'Approve'}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={decideMutation.isPending}
                        onClick={() =>
                          decideMutation.mutate({ id: selectedItem.id, decision: 'discarded' })
                        }
                      >
                        <X className="h-3.5 w-3.5" />
                        Discard
                      </Button>
                    </>
                  )}
                  {selectedItem.status === 'approved' && (
                    <Button
                      size="sm"
                      loading={sendMutation.isPending}
                      onClick={() => sendMutation.mutate(selectedItem.id)}
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send via Gmail
                    </Button>
                  )}
                  {selectedItem.status === 'sent' && selectedItem.kind === 'application' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={followUpMutation.isPending}
                      onClick={() => followUpMutation.mutate(selectedItem.id)}
                    >
                      Draft Polite Follow-Up
                    </Button>
                  )}
                </div>

                {(detailQuery.data?.events?.length ?? 0) > 0 && (
                  <div className="border-t border-border pt-2">
                    <p className="mb-1 flex items-center gap-1 font-semibold text-fg-muted">
                      <Clock className="h-3.5 w-3.5" />
                      Event Timeline
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {detailQuery.data!.events.map((ev) => (
                        <span
                          key={ev.id}
                          className="rounded border border-border px-2 py-0.5 text-[11px]"
                        >
                          {ev.type} · {new Date(ev.ts).toLocaleString()}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Replies & Bounces Tab */}
      {tab === 'replies' && (
        <Card
          title={`Tracked Replies & Bounces (${emails.length})`}
          description="Automatically links thread replies, detects bounces, and honors unsubscribe/stop requests."
        >
          {emails.length === 0 ? (
            <EmptyState
              title="No tracked emails yet"
              description="Connect Gmail in Settings and click Sync Gmail Inbox."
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
                      {e.direction === 'outbound' ? 'To/From: ' : 'From: '}
                      {e.fromAddr} · {new Date(e.receivedAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {e.outreachId && <Badge variant="info">Thread linked</Badge>}
                    {e.applicationId && <Badge variant="info">Application linked</Badge>}
                    <Badge
                      variant={
                        e.classification === 'interview' || e.classification === 'assessment'
                          ? 'success'
                          : e.classification === 'rejection' ||
                              e.classification === 'bounce' ||
                              e.classification === 'unsubscribe'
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
      )}

      {/* Suppression List Tab */}
      {tab === 'suppression' && (
        <Card
          title="Suppression List"
          description="Addresses and domains here are never contacted again (auto-populated on bounces and opt-outs)."
        >
          <form
            className="mb-4 flex flex-wrap items-end gap-2 border-b border-border pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (suppressTarget.trim()) addSuppressionMutation.mutate();
            }}
          >
            <div className="min-w-[220px] flex-1">
              <Input
                label="Email or Domain"
                value={suppressTarget}
                onChange={(e) => setSuppressTarget(e.target.value)}
                placeholder="recruiter@company.com or company.com"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg">Reason</label>
              <select
                aria-label="Suppression reason"
                value={suppressReason}
                onChange={(e) => setSuppressReason(e.target.value as SuppressionReason)}
                className="h-9 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
              >
                <option value="user_blocked">user_blocked</option>
                <option value="unsubscribe">unsubscribe</option>
                <option value="bounce">bounce</option>
                <option value="company_blocked">company_blocked</option>
              </select>
            </div>
            <Button type="submit" size="sm" loading={addSuppressionMutation.isPending}>
              <ShieldBan className="h-3.5 w-3.5" />
              Suppress
            </Button>
          </form>

          {suppressionEntries.length === 0 ? (
            <EmptyState
              title="Suppression list is empty"
              description="Hard bounces and unsubscribe replies will appear here automatically."
            />
          ) : (
            <div className="space-y-2">
              {suppressionEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-2 rounded-sm border border-border p-2.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-fg">{entry.emailOrDomain}</span>
                    <Badge variant="neutral">{entry.kind}</Badge>
                    <Badge variant="danger">{entry.reason}</Badge>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Remove suppression entry"
                    onClick={() => deleteSuppressionMutation.mutate(entry.id)}
                  >
                    <Trash2 className="h-4 w-4 text-danger" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Templates Tab */}
      {tab === 'templates' && (
        <Card
          title="Role-Specific Email Templates"
          description="Supports {{name}}, {{role}}, {{company}}, {{project_highlight}}, {{title}}, and {{facts}}."
        >
          <form
            className="mb-4 space-y-3 border-b border-border pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveTemplateMutation.mutate();
            }}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Input
                label="Role Tag"
                value={roleTag}
                onChange={(e) => setRoleTag(e.target.value)}
              />
              <div>
                <label className="mb-1 block text-xs font-medium text-fg">Tone</label>
                <select
                  aria-label="Template tone"
                  value={tplTone}
                  onChange={(e) => setTplTone(e.target.value as OutreachTone)}
                  className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg"
                >
                  <option value="concise">concise</option>
                  <option value="formal">formal</option>
                  <option value="friendly">friendly</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-fg">Kind</label>
                <select
                  aria-label="Template kind"
                  value={tplKind}
                  onChange={(e) => setTplKind(e.target.value as OutreachKind)}
                  className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg"
                >
                  <option value="application">application</option>
                  <option value="follow_up">follow_up</option>
                  <option value="reply">reply</option>
                </select>
              </div>
            </div>
            <Input
              label="Subject Template"
              value={subjectTemplate}
              onChange={(e) => setSubjectTemplate(e.target.value)}
            />
            <Textarea
              label="Body Template"
              rows={5}
              value={bodyTemplate}
              onChange={(e) => setBodyTemplate(e.target.value)}
            />
            <div className="flex gap-2">
              <Button type="submit" size="sm" loading={saveTemplateMutation.isPending}>
                <Plus className="h-3.5 w-3.5" />
                {editingTemplateId ? 'Update Template' : 'Save Template'}
              </Button>
              {editingTemplateId && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditingTemplateId(null)}
                >
                  Cancel Edit
                </Button>
              )}
            </div>
          </form>

          <div className="space-y-2">
            {templates.map((t) => (
              <div
                key={t.id}
                className="flex items-start justify-between gap-2 rounded-sm border border-border p-3 text-xs"
              >
                <div>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="info">{t.roleTag}</Badge>
                    <Badge variant="neutral">{t.kind}</Badge>
                    <Badge variant="neutral">{t.tone}</Badge>
                  </div>
                  <p className="mt-1 font-semibold text-fg">{t.subjectTemplate}</p>
                  <p className="mt-0.5 whitespace-pre-wrap text-fg-muted">{t.bodyTemplate}</p>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Edit template"
                    onClick={() => loadTemplateForEdit(t)}
                  >
                    <Edit3 className="h-4 w-4 text-fg-muted" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Delete template"
                    onClick={() => deleteTemplateMutation.mutate(t.id)}
                  >
                    <Trash2 className="h-4 w-4 text-danger" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
