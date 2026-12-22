import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  Clock,
  ExternalLink,
  Mail,
  Paperclip,
  Plus,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  Contact,
  ContactType,
  Job,
  Outreach,
  OutreachTone,
  TailoredDocument,
} from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from './ui/Badge.js';
import { Button } from './ui/Button.js';
import { Card } from './ui/Card.js';
import { Input, Textarea } from './ui/Input.js';
import { useUiStore } from '../store/ui.js';

function estimateReadTime(body: string): { chars: number; words: number; readTimeLabel: string } {
  const trimmed = body.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const seconds = Math.max(5, Math.round((words / 200) * 60));
  return {
    chars: trimmed.length,
    words,
    readTimeLabel: seconds < 60 ? `${seconds}s read` : `${Math.ceil(seconds / 60)}m read`,
  };
}

function contactTypeVariant(type: ContactType): 'success' | 'info' | 'warning' | 'neutral' {
  if (type === 'application_inbox' || type === 'named_recruiter') return 'success';
  if (type === 'generic_info') return 'warning';
  return 'neutral';
}

export function WriteEmailPanel({
  job,
  tailoredDocument,
}: {
  job: Job;
  tailoredDocument: TailoredDocument | null;
}) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualRole, setManualRole] = useState('');
  const [showManualForm, setShowManualForm] = useState(false);
  const [confirmedSensitive, setConfirmedSensitive] = useState(false);

  const [tone, setTone] = useState<OutreachTone>('concise');
  const [templateId, setTemplateId] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [attachResume, setAttachResume] = useState(true);
  const [attachCoverLetter, setAttachCoverLetter] = useState(false);

  const [activeOutreachId, setActiveOutreachId] = useState<string>('');
  const [editSubject, setEditSubject] = useState('');
  const [editBody, setEditBody] = useState('');
  const [hoveredCitationIdx, setHoveredCitationIdx] = useState<number | null>(null);

  const contactsQuery = useQuery({
    queryKey: ['jobContacts', job.id],
    queryFn: () => apiClient.getJobContacts(job.id),
  });

  const outreachQuery = useQuery({
    queryKey: ['jobOutreach', job.id],
    queryFn: () => apiClient.getJobOutreach(job.id),
  });

  const templatesQuery = useQuery({
    queryKey: ['templates'],
    queryFn: apiClient.getTemplates,
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const activeOutreach = useMemo<Outreach | null>(() => {
    const list = outreachQuery.data?.outreach ?? [];
    if (list.length === 0) return null;
    if (activeOutreachId) {
      return list.find((o) => o.id === activeOutreachId) ?? list[0]!;
    }
    return list[0]!;
  }, [activeOutreachId, outreachQuery.data]);

  const detailQuery = useQuery({
    queryKey: ['outreach', activeOutreach?.id ?? 'none'],
    queryFn: () => apiClient.getOutreachDetail(activeOutreach!.id),
    enabled: Boolean(activeOutreach?.id),
  });

  const syncDraftIntoEditor = (o: Outreach) => {
    setActiveOutreachId(o.id);
    setEditSubject(o.subject);
    setEditBody(o.body);
  };

  const discoverMutation = useMutation({
    mutationFn: () => apiClient.discoverJobContacts(job.id, true),
    onSuccess: (res) => {
      void queryClient.setQueryData(['jobContacts', job.id], res);
      if (res.eligibleContacts[0] && !selectedContactId) {
        setSelectedContactId(res.eligibleContacts[0].id);
      }
      pushToast({
        title:
          res.eligibleContacts.length > 0
            ? `Found ${res.eligibleContacts.length} eligible contact(s)`
            : 'No eligible contact found',
        description: res.message,
        variant: res.eligibleContacts.length > 0 ? 'success' : 'info',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Contact discovery failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const addManualMutation = useMutation({
    mutationFn: () =>
      apiClient.addManualContact({
        companyName: job.company,
        jobId: job.id,
        email: manualEmail.trim(),
        name: manualName.trim() || undefined,
        roleTitle: manualRole.trim() || undefined,
      }),
    onSuccess: (res) => {
      setSelectedContactId(res.contact.id);
      setManualEmail('');
      setManualName('');
      setManualRole('');
      setShowManualForm(false);
      void queryClient.invalidateQueries({ queryKey: ['jobContacts', job.id] });
      pushToast({ title: `Added contact ${res.contact.email}`, variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Cannot add contact',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const coverLetterMutation = useMutation({
    mutationFn: () => apiClient.generateCoverLetter(job.id, tone),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['job', job.id] });
      pushToast({
        title:
          res.validationStatus === 'passed'
            ? 'Cover letter generated'
            : 'Cover letter generated with warnings',
        variant: res.validationStatus === 'passed' ? 'success' : 'warning',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Cover letter failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const composeMutation = useMutation({
    mutationFn: async () => {
      const selected = (contactsQuery.data?.contacts ?? []).find((c) => c.id === selectedContactId);
      if (!selected && !manualEmail.trim()) {
        throw new Error('Select a discovered contact or add one manually first.');
      }
      return apiClient.draftOutreach(job.id, {
        contactId: selected?.id,
        toEmail: selected ? undefined : manualEmail.trim(),
        templateId: templateId || undefined,
        tone,
        customInstructions: customInstructions.trim() || undefined,
        attachResume,
        attachCoverLetter,
        confirmedSensitiveContact: confirmedSensitive,
      });
    },
    onSuccess: (res) => {
      syncDraftIntoEditor(res.outreach);
      void queryClient.invalidateQueries({ queryKey: ['jobOutreach', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      pushToast({
        title: 'Application email drafted',
        description: res.outreach.gmailDraftId
          ? `Saved in Gmail Drafts (${res.outreach.gmailDraftId})`
          : 'Saved in Outreach & Mail.',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Compose failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const saveEditMutation = useMutation({
    mutationFn: () => {
      if (!activeOutreach) throw new Error('No active outreach draft');
      return apiClient.updateOutreach(activeOutreach.id, {
        subject: editSubject,
        body: editBody,
        confirmedSensitiveContact: confirmedSensitive,
      });
    },
    onSuccess: (res) => {
      syncDraftIntoEditor(res.outreach);
      void queryClient.invalidateQueries({ queryKey: ['jobOutreach', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['outreach', res.outreach.id] });
      pushToast({
        title:
          res.outreach.validationStatus === 'passed'
            ? 'Draft saved & verified'
            : 'Draft saved with grounding warnings',
        variant: res.outreach.validationStatus === 'passed' ? 'success' : 'warning',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const requestApprovalMutation = useMutation({
    mutationFn: () => apiClient.requestOutreachApproval(activeOutreach!.id),
    onSuccess: (res) => {
      syncDraftIntoEditor(res.outreach);
      void queryClient.invalidateQueries({ queryKey: ['jobOutreach', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      pushToast({ title: 'Sent for approval (Dashboard / iMessage)', variant: 'success' });
    },
  });

  const approveAndSendMutation = useMutation({
    mutationFn: async (sendImmediately: boolean) => {
      if (!activeOutreach) throw new Error('No active outreach');
      return apiClient.decideOutreach(activeOutreach.id, 'approved', sendImmediately);
    },
    onSuccess: (res) => {
      syncDraftIntoEditor(res.outreach);
      void queryClient.invalidateQueries({ queryKey: ['jobOutreach', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      pushToast({
        title: res.outreach.status === 'sent' ? 'Email sent via Gmail' : 'Outreach approved',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Approval / Send blocked',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const discardMutation = useMutation({
    mutationFn: () => apiClient.decideOutreach(activeOutreach!.id, 'discarded'),
    onSuccess: () => {
      setActiveOutreachId('');
      void queryClient.invalidateQueries({ queryKey: ['jobOutreach', job.id] });
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      pushToast({ title: 'Draft discarded', variant: 'info' });
    },
  });

  const contactsData = contactsQuery.data;
  const allContacts: Contact[] = contactsData?.contacts ?? [];
  const selectedContact = allContacts.find((c) => c.id === selectedContactId) ?? null;
  const needsSensitiveConfirm =
    selectedContact &&
    (selectedContact.type === 'generic_info' || selectedContact.type === 'personal');

  const mailSendMode = prefsQuery.data?.preferences.mailSendMode ?? 'draft';
  const displayedSubject = activeOutreach ? editSubject || activeOutreach.subject : editSubject;
  const displayedBody = activeOutreach ? editBody || activeOutreach.body : editBody;
  const metrics = estimateReadTime(displayedBody);
  const events = detailQuery.data?.events ?? [];
  const citedFacts = detailQuery.data?.facts ?? [];
  const companyContext = detailQuery.data?.companyContext ?? contactsData?.companyContext ?? [];

  return (
    <Card
      title="Write Email & Contact Discovery"
      description="Discovers published contacts from official sources, drafts grounded emails, and requires your explicit approval."
      actions={
        <div className="flex items-center gap-2">
          <Badge variant={mailSendMode === 'send' ? 'warning' : 'info'}>
            {mailSendMode === 'send' ? 'Send Mode (Opt-In)' : 'Draft Mode (Safe)'}
          </Badge>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={discoverMutation.isPending}
            onClick={() => discoverMutation.mutate()}
          >
            <Search className="h-3.5 w-3.5" />
            Find Contacts
          </Button>
        </div>
      }
    >
      <div className="space-y-5 text-xs">
        {/* Step 1: Contact Discovery & Selection */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold uppercase tracking-wide text-fg-muted">
              1. Recipient Contact ({allContacts.length})
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowManualForm((v) => !v)}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Contact Manually
            </Button>
          </div>

          {contactsData?.blockedNotices && contactsData.blockedNotices.length > 0 && (
            <div className="rounded-sm border border-warning/40 bg-warning/10 p-2.5 text-warning">
              <p className="font-semibold">Stopped on site protection (never bypassed):</p>
              <ul className="mt-1 list-disc pl-4">
                {contactsData.blockedNotices.map((n, i) => (
                  <li key={i}>
                    {n.url}: {n.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {allContacts.length === 0 ? (
            <div className="rounded-sm border border-dashed border-border p-3 text-fg-muted">
              <p>
                {contactsData?.message ??
                  'Click "Find Contacts" to scan the posting, company careers/about pages, and ATS page.'}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <a
                  href={job.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2.5 py-1 text-fg hover:bg-surface-muted"
                >
                  Apply Through Portal
                  <ExternalLink className="h-3 w-3" />
                </a>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setShowManualForm(true)}
                >
                  Add Contact Manually
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {allContacts.map((c) => {
                const isSelected = c.id === selectedContactId;
                const isSuppressed = c.status === 'suppressed';
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={isSuppressed}
                    onClick={() => {
                      setSelectedContactId(c.id);
                      setConfirmedSensitive(false);
                    }}
                    className={`rounded-sm border p-2.5 text-left transition-colors ${
                      isSuppressed
                        ? 'cursor-not-allowed border-danger/30 bg-danger/5 opacity-60'
                        : isSelected
                          ? 'border-accent bg-accent/10'
                          : 'border-border hover:bg-surface-muted/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-mono font-semibold text-fg">{c.email}</span>
                      <div className="flex items-center gap-1">
                        <Badge variant={contactTypeVariant(c.type)}>{c.type}</Badge>
                        <Badge variant={c.confidence === 'high' ? 'success' : 'neutral'}>
                          {c.confidence}
                        </Badge>
                        {c.verifiedMx === 'mx_valid' && <Badge variant="success">MX OK</Badge>}
                        {isSuppressed && <Badge variant="danger">suppressed</Badge>}
                      </div>
                    </div>
                    {c.sourceSnippet && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-fg-muted">
                        &ldquo;{c.sourceSnippet}&rdquo;
                      </p>
                    )}
                    <p className="mt-1 truncate text-[11px] text-accent">
                      Source: {c.sourceUrl} · {c.reason}
                    </p>
                  </button>
                );
              })}
            </div>
          )}

          {needsSensitiveConfirm && (
            <label className="flex items-center gap-2 rounded-sm border border-warning/40 bg-warning/10 p-2 text-warning">
              <input
                type="checkbox"
                checked={confirmedSensitive}
                onChange={(e) => setConfirmedSensitive(e.target.checked)}
              />
              <span>
                I explicitly confirm using this <strong>{selectedContact.type}</strong> address (
                {selectedContact.email}) for this application.
              </span>
            </label>
          )}

          {showManualForm && (
            <div className="grid grid-cols-1 gap-2 rounded-sm border border-border bg-surface-muted/30 p-3 sm:grid-cols-3">
              <Input
                label="Contact Email"
                type="email"
                value={manualEmail}
                onChange={(e) => setManualEmail(e.target.value)}
                placeholder="recruiter@company.com"
              />
              <Input
                label="Name (optional)"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="Jane Doe"
              />
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Role (optional)"
                    value={manualRole}
                    onChange={(e) => setManualRole(e.target.value)}
                    placeholder="Technical Recruiter"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!manualEmail.trim()}
                  loading={addManualMutation.isPending}
                  onClick={() => addManualMutation.mutate()}
                >
                  Save
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Step 2: Composer Controls */}
        <div className="space-y-3 border-t border-border pt-4">
          <h3 className="font-semibold uppercase tracking-wide text-fg-muted">
            2. Compose Application Email & Attachments
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block font-medium text-fg">Tone</label>
              <select
                aria-label="Email tone"
                value={tone}
                onChange={(e) => setTone(e.target.value as OutreachTone)}
                className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg"
              >
                <option value="concise">Concise (default)</option>
                <option value="formal">Formal</option>
                <option value="friendly">Friendly</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium text-fg">Role Template</label>
              <select
                aria-label="Email template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg"
              >
                <option value="">Auto-match by role</option>
                {(templatesQuery.data?.templates ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.roleTag} ({t.kind})
                  </option>
                ))}
              </select>
            </div>
            <Input
              label="Custom Instructions (optional)"
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
              placeholder="e.g. Highlight RAG eval pipeline..."
            />
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={attachResume}
                onChange={(e) => setAttachResume(e.target.checked)}
              />
              <span>
                Attach Tailored Resume PDF{' '}
                {!tailoredDocument?.resumePdfPath && '(tailor job first to attach PDF)'}
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={attachCoverLetter}
                onChange={(e) => setAttachCoverLetter(e.target.checked)}
              />
              <span>Attach Cover Letter PDF</span>
            </label>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={coverLetterMutation.isPending}
              onClick={() => coverLetterMutation.mutate()}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Generate Cover Letter
            </Button>
            <Button
              type="button"
              size="sm"
              loading={composeMutation.isPending}
              disabled={Boolean(needsSensitiveConfirm && !confirmedSensitive)}
              onClick={() => composeMutation.mutate()}
            >
              <Mail className="h-3.5 w-3.5" />
              Write Grounded Draft
            </Button>
          </div>
        </div>

        {/* Step 3: Draft Editor, Grounding Panel & Actions */}
        {activeOutreach && (
          <div className="space-y-4 border-t border-border pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-fg">Draft to {activeOutreach.toEmail}</span>
                <Badge
                  variant={
                    activeOutreach.status === 'sent' || activeOutreach.status === 'approved'
                      ? 'success'
                      : activeOutreach.status === 'bounced' || activeOutreach.status === 'failed'
                        ? 'danger'
                        : 'info'
                  }
                >
                  {activeOutreach.status}
                </Badge>
                <Badge
                  variant={activeOutreach.validationStatus === 'passed' ? 'success' : 'warning'}
                >
                  Grounding: {activeOutreach.validationStatus}
                </Badge>
              </div>
              <span className="text-fg-muted">
                {metrics.chars} chars · {metrics.words} words · {metrics.readTimeLabel}
              </span>
            </div>

            {activeOutreach.subjectOptions.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-fg-muted">Subject options:</span>
                {activeOutreach.subjectOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setEditSubject(opt)}
                    className={`rounded border px-2 py-0.5 text-[11px] ${
                      displayedSubject === opt
                        ? 'border-accent bg-accent/15 text-fg'
                        : 'border-border text-fg-muted hover:text-fg'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}

            <Input
              label="Subject"
              value={displayedSubject}
              onChange={(e) => setEditSubject(e.target.value)}
            />

            <Textarea
              label="Email Body (editable — re-validated on save)"
              rows={8}
              value={displayedBody}
              onChange={(e) => setEditBody(e.target.value)}
            />

            {activeOutreach.violations.length > 0 && (
              <div className="rounded-sm border border-warning/40 bg-warning/10 p-3 text-warning">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4" />
                  Grounding Warnings (review before approving)
                </div>
                <ul className="mt-1 list-disc pl-4">
                  {activeOutreach.violations.map((v, i) => (
                    <li key={i}>{v}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Attachments */}
            {activeOutreach.attachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border p-2.5">
                <Paperclip className="h-3.5 w-3.5 text-fg-muted" />
                <span className="font-medium text-fg">Attachments:</span>
                {activeOutreach.attachments.map((att) => (
                  <Badge key={att.filename} variant="info">
                    {att.filename}
                    {att.sizeBytes ? ` (${Math.round(att.sizeBytes / 1024)} KB)` : ''}
                  </Badge>
                ))}
              </div>
            )}

            {/* Grounding Panel */}
            {(activeOutreach.grounding.length > 0 ||
              citedFacts.length > 0 ||
              companyContext.length > 0) && (
              <div className="grid grid-cols-1 gap-3 rounded-sm border border-border bg-surface-muted/30 p-3 lg:grid-cols-2">
                <div>
                  <h4 className="mb-1.5 font-semibold text-fg-muted">
                    Sentence Grounding (hover/click to inspect sources)
                  </h4>
                  <div className="space-y-1.5">
                    {activeOutreach.grounding.map((g, idx) => (
                      <div
                        key={idx}
                        onMouseEnter={() => setHoveredCitationIdx(idx)}
                        onMouseLeave={() => setHoveredCitationIdx(null)}
                        onClick={() => setHoveredCitationIdx(idx)}
                        className={`cursor-pointer rounded border p-1.5 transition-colors ${
                          hoveredCitationIdx === idx
                            ? 'border-accent bg-accent/10'
                            : 'border-border bg-surface'
                        }`}
                      >
                        <p className="text-fg">{g.sentence}</p>
                        <p className="mt-0.5 font-mono text-[10px] text-accent">
                          facts:[{g.factIds.map((f) => f.slice(0, 6)).join(',')}]
                          {g.companyFactIds.length > 0
                            ? ` · company:[${g.companyFactIds.join(',')}]`
                            : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <h4 className="mb-1.5 font-semibold text-fg-muted">
                    Verified Facts & Company Sources
                  </h4>
                  <div className="space-y-1.5">
                    {citedFacts.map((f) => {
                      const active =
                        hoveredCitationIdx !== null &&
                        activeOutreach.grounding[hoveredCitationIdx]?.factIds.includes(f.id);
                      return (
                        <div
                          key={f.id}
                          className={`rounded border p-1.5 ${
                            active ? 'border-accent bg-accent/10' : 'border-border bg-surface'
                          }`}
                        >
                          <span className="font-mono text-[10px] text-accent">
                            [{f.id.slice(0, 6)}] ({f.kind})
                          </span>{' '}
                          <span>{f.text}</span>
                        </div>
                      );
                    })}
                    {companyContext.map((cf) => {
                      const active =
                        hoveredCitationIdx !== null &&
                        activeOutreach.grounding[hoveredCitationIdx]?.companyFactIds.includes(
                          cf.id,
                        );
                      return (
                        <div
                          key={cf.id}
                          className={`rounded border p-1.5 ${
                            active ? 'border-accent bg-accent/10' : 'border-border bg-surface'
                          }`}
                        >
                          <span className="font-mono text-[10px] text-info">[{cf.id}]</span>{' '}
                          <span>{cf.text}</span>
                          <div className="truncate text-[10px] text-fg-muted">{cf.sourceUrl}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={saveEditMutation.isPending}
                onClick={() => saveEditMutation.mutate()}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={requestApprovalMutation.isPending}
                onClick={() => requestApprovalMutation.mutate()}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                Send for Approval
              </Button>
              <Button
                type="button"
                size="sm"
                loading={approveAndSendMutation.isPending}
                onClick={() => approveAndSendMutation.mutate(mailSendMode === 'send')}
              >
                {mailSendMode === 'send' ? (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    Approve & Send
                  </>
                ) : (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    Approve Draft
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                loading={discardMutation.isPending}
                onClick={() => discardMutation.mutate()}
              >
                <X className="h-3.5 w-3.5" />
                Discard
              </Button>
            </div>

            {/* Status Timeline */}
            {events.length > 0 && (
              <div className="border-t border-border pt-3">
                <h4 className="mb-1.5 flex items-center gap-1 font-semibold text-fg-muted">
                  <Clock className="h-3.5 w-3.5" />
                  Outreach Timeline
                </h4>
                <div className="flex flex-wrap gap-2">
                  {events.map((ev) => (
                    <span
                      key={ev.id}
                      className="rounded border border-border bg-surface px-2 py-1 text-[11px]"
                    >
                      <strong>{ev.type}</strong> · {new Date(ev.ts).toLocaleString()}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
