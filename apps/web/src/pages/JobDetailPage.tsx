import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Mail, RefreshCw, SkipForward, Sparkles } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { isLocationRejectedJob } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { DiffViewer } from '../components/ui/DiffViewer.js';
import { Input } from '../components/ui/Input.js';
import { PdfPreview } from '../components/ui/PdfPreview.js';
import { ScoreRing } from '../components/ui/ScoreRing.js';
import { ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function JobDetailPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [recruiterEmail, setRecruiterEmail] = useState('');
  const [feedbackReason, setFeedbackReason] = useState('');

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
      pushToast({ title: `Scored ${res.score.score}/100`, variant: 'success' });
    },
  });

  const tailorMutation = useMutation({
    mutationFn: (allowLocationOverride: boolean) =>
      apiClient.tailorJob(id, { allowLocationOverride }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['job', id] });
      pushToast({
        title:
          res.tailoredDocument.validationStatus === 'passed'
            ? 'Tailored documents generated & verified'
            : 'Tailoring failed grounding check',
        description: res.violations.length > 0 ? res.violations[0] : undefined,
        variant: res.tailoredDocument.validationStatus === 'passed' ? 'success' : 'danger',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Tailoring failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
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

  const requestApprovalMutation = useMutation({
    mutationFn: (allowLocationOverride: boolean) =>
      apiClient.requestJobApproval(id, { allowLocationOverride }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['job', id] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      pushToast({ title: 'Sent to approvals queue', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Cannot queue approval',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const outreachMutation = useMutation({
    mutationFn: () => apiClient.draftOutreach(id, { toEmail: recruiterEmail.trim() }),
    onSuccess: (res) => {
      setRecruiterEmail('');
      void queryClient.invalidateQueries({ queryKey: ['outreach'] });
      pushToast({
        title: 'Recruiter outreach drafted',
        description: res.outreach.gmailDraftId
          ? `Saved in Gmail Drafts (${res.outreach.gmailDraftId})`
          : 'Saved locally in Outreach & Mail.',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Outreach draft failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const feedbackMutation = useMutation({
    mutationFn: (label: 'good_match' | 'wrong_match') =>
      apiClient.submitJobFeedback(id, { label, reason: feedbackReason.trim() }),
    onSuccess: (res) => {
      setFeedbackReason('');
      void queryClient.invalidateQueries({ queryKey: ['job', id] });
      pushToast({
        title: `Saved label: ${res.score.feedback?.label ?? 'updated'}`,
        description: 'Added to evaluation dataset.',
        variant: 'success',
      });
    },
  });

  if (jobQuery.isLoading) return <Skeleton className="h-64" />;
  if (jobQuery.isError) {
    return <ErrorState message={jobQuery.error.message} onRetry={() => void jobQuery.refetch()} />;
  }

  const data = jobQuery.data;
  if (!data) return null;

  const { job, latestScore, chosenResume, tailoredDocument } = data;
  const locationRejected = isLocationRejectedJob(job.status, latestScore);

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
            size="sm"
            loading={tailorMutation.isPending}
            onClick={() => tailorMutation.mutate(locationRejected)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Tailor Resume & Cover Letter
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={requestApprovalMutation.isPending}
            onClick={() => requestApprovalMutation.mutate(locationRejected)}
          >
            {locationRejected ? 'Override Location & Add to Approvals' : 'Request Approval'}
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
        <Card
          title="Match Analysis & Rubric Breakdown"
          description={`Model: ${latestScore.model}${job.searchQuery ? ` · Query: "${job.searchQuery}"` : ''}`}
          actions={
            latestScore.subScores ? (
              <Badge
                variant={
                  latestScore.subScores.decision === 'apply'
                    ? 'success'
                    : latestScore.subScores.decision === 'review'
                      ? 'warning'
                      : 'danger'
                }
              >
                Band: {latestScore.subScores.decision.toUpperCase()}
              </Badge>
            ) : undefined
          }
        >
          <div className="space-y-4 text-sm">
            {chosenResume && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-fg-muted">Chosen Base Resume:</span>
                <Badge variant="info">
                  {chosenResume.label} ({chosenResume.roleTag})
                </Badge>
                {latestScore.subScores?.resumeReason && (
                  <span className="text-xs text-fg-muted">
                    — {latestScore.subScores.resumeReason}
                  </span>
                )}
              </div>
            )}

            {/* Why rejected / Hard Gate triggered */}
            {(job.status === 'rejected_gate' || latestScore.gate?.passed === false) && (
              <div className="rounded-sm border border-danger/50 bg-danger/10 p-3">
                <h3 className="text-xs font-semibold text-danger">
                  Why Rejected — Hard Gate Triggered ({latestScore.gate?.gateName ?? 'gate'})
                </h3>
                <p className="mt-1 text-xs text-danger">
                  {latestScore.gate?.reason ?? latestScore.hardMismatches[0]}
                </p>
                {latestScore.gate?.evidence && (
                  <p className="mt-0.5 font-mono text-[11px] text-fg-muted">
                    Evidence: {latestScore.gate.evidence}
                  </p>
                )}
              </div>
            )}

            {/* Extracted Requirements */}
            {latestScore.requirements && (
              <div className="rounded-sm border border-border bg-surface-muted/40 p-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  Extracted JD Requirements ({latestScore.requirements.extractionSource})
                </h3>
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div>
                    <span className="text-fg-muted">Experience:</span>{' '}
                    <strong>
                      {latestScore.requirements.minYears !== null
                        ? `${latestScore.requirements.minYears}${latestScore.requirements.maxYears !== null ? `–${latestScore.requirements.maxYears}` : '+'} yrs`
                        : latestScore.requirements.freshersAllowed
                          ? 'Freshers / 0 yrs'
                          : 'Unknown'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-fg-muted">Seniority:</span>{' '}
                    <strong>{latestScore.requirements.seniority}</strong>
                  </div>
                  <div>
                    <span className="text-fg-muted">Type:</span>{' '}
                    <strong>{latestScore.requirements.employmentType}</strong>
                  </div>
                  <div>
                    <span className="text-fg-muted">Role Family:</span>{' '}
                    <strong>{latestScore.requirements.roleFamily}</strong>
                  </div>
                </div>
                {latestScore.requirements.mustHaveSkills.length > 0 && (
                  <p className="mt-1.5 text-xs text-fg-muted">
                    Must-have skills:{' '}
                    <span className="text-fg">
                      {latestScore.requirements.mustHaveSkills.join(', ')}
                    </span>
                  </p>
                )}
                {latestScore.requirements.workAuthorization && (
                  <p className="mt-1 text-xs text-warning">
                    Work Authorization: {latestScore.requirements.workAuthorization}
                  </p>
                )}
              </div>
            )}

            {/* Sub-scores & Caps */}
            {latestScore.subScores && (
              <div className="rounded-sm border border-border p-3">
                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div>
                    Role Fit: <strong>{latestScore.subScores.roleFit}/30</strong>
                  </div>
                  <div>
                    Skills Coverage: <strong>{latestScore.subScores.skillsCoverage}/30</strong>
                  </div>
                  <div>
                    Experience Fit: <strong>{latestScore.subScores.experienceFit}/25</strong>
                  </div>
                  <div>
                    Domain/Other: <strong>{latestScore.subScores.domainFit}/15</strong>
                  </div>
                </div>
                {latestScore.subScores.capsApplied.length > 0 && (
                  <p className="mt-2 text-xs text-warning">
                    Caps Applied (raw {latestScore.subScores.rawTotal} →{' '}
                    {latestScore.subScores.finalScore}):{' '}
                    {latestScore.subScores.capsApplied.join(' | ')}
                  </p>
                )}
                {latestScore.subScores.disagreementFlag && (
                  <p className="mt-1 text-xs text-warning">
                    Borderline 2-pass disagreement detected — flagged for manual review.
                  </p>
                )}
              </div>
            )}

            {/* Requirement-by-Requirement Match Table */}
            {latestScore.requirementTable && latestScore.requirementTable.length > 0 && (
              <div className="overflow-x-auto">
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  Requirement Match Matrix
                </h3>
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-fg-muted">
                      <th className="py-1.5 pr-3">Requirement</th>
                      <th className="py-1.5 pr-3">Category</th>
                      <th className="py-1.5 pr-3">Status</th>
                      <th className="py-1.5 pr-3">Fact IDs</th>
                      <th className="py-1.5">Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {latestScore.requirementTable.map((row, idx) => (
                      <tr key={idx} className="border-b border-border/50">
                        <td className="py-1.5 pr-3 font-medium">{row.requirement}</td>
                        <td className="py-1.5 pr-3 text-fg-muted">{row.category}</td>
                        <td className="py-1.5 pr-3">
                          <Badge
                            variant={
                              row.status === 'matched'
                                ? 'success'
                                : row.status === 'partial'
                                  ? 'warning'
                                  : 'danger'
                            }
                          >
                            {row.status}
                          </Badge>
                        </td>
                        <td className="py-1.5 pr-3 font-mono text-[11px] text-accent">
                          {row.matchedFactIds.length > 0 ? row.matchedFactIds.join(', ') : 'none'}
                        </td>
                        <td className="py-1.5 text-fg-muted">{row.evidence}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {latestScore.reasons.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  Summary Reasons & Warnings
                </h3>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg">
                  {latestScore.reasons.map((r, idx) => (
                    <li key={idx}>{r}</li>
                  ))}
                </ul>
              </div>
            )}

            {latestScore.hardMismatches.length > 0 && job.status !== 'rejected_gate' && (
              <div className="rounded-sm border border-danger/40 bg-danger/10 p-3">
                <h3 className="text-xs font-semibold text-danger">Hard Mismatches</h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-danger">
                  {latestScore.hardMismatches.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* User Calibration Feedback Control */}
            <div className="border-t border-border pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-fg-muted">Calibrate / Label Match:</span>
                {latestScore.feedback && (
                  <Badge
                    variant={latestScore.feedback.label === 'good_match' ? 'success' : 'danger'}
                  >
                    Labeled: {latestScore.feedback.label}
                    {latestScore.feedback.reason ? ` (${latestScore.feedback.reason})` : ''}
                  </Badge>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  aria-label="Match feedback reason"
                  type="text"
                  value={feedbackReason}
                  onChange={(e) => setFeedbackReason(e.target.value)}
                  placeholder="Optional reason (e.g. 'senior role', 'wrong stack')..."
                  className="h-8 min-w-[220px] flex-1 rounded-sm border border-border bg-surface px-2 text-xs text-fg"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={feedbackMutation.isPending}
                  onClick={() => feedbackMutation.mutate('good_match')}
                >
                  Mark Good Match
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  loading={feedbackMutation.isPending}
                  onClick={() => feedbackMutation.mutate('wrong_match')}
                >
                  Mark Wrong Match
                </Button>
              </div>
            </div>
          </div>
        </Card>
      )}

      {tailoredDocument && (
        <Card
          title="Tailored Resume & Cover Letter"
          description={`Generated ${new Date(tailoredDocument.createdAt).toLocaleString()}`}
          actions={
            <div className="flex items-center gap-2">
              {tailoredDocument.isStale && (
                <Badge variant="warning">Stale (Facts Edited — Re-tailor)</Badge>
              )}
              <Badge
                variant={tailoredDocument.validationStatus === 'passed' ? 'success' : 'danger'}
              >
                Grounding: {tailoredDocument.validationStatus}
              </Badge>
            </div>
          }
        >
          <div className="space-y-5">
            <DiffViewer
              original={chosenResume?.parsed ?? null}
              tailored={tailoredDocument.content}
            />

            <div className="border-t border-border pt-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Tailored Cover Letter
              </h3>
              <div className="space-y-2 text-xs leading-relaxed text-fg">
                {tailoredDocument.content.coverLetterParagraphs.map((p, i) => (
                  <p key={i}>
                    {p.text}{' '}
                    <span className="font-mono text-[10px] text-accent">
                      [{p.factIds.map((fid) => fid.slice(0, 6)).join(',')}]
                    </span>
                  </p>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 border-t border-border pt-4 lg:grid-cols-2">
              <PdfPreview title="Tailored Resume PDF" filePath={tailoredDocument.resumePdfPath} />
              <PdfPreview title="Cover Letter PDF" filePath={tailoredDocument.coverLetterPdfPath} />
            </div>
          </div>
        </Card>
      )}

      <Card
        title="Draft Recruiter Email"
        description="Adapts your role template using verified facts only; saved as a draft (never auto-sent)."
      >
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            outreachMutation.mutate();
          }}
        >
          <div className="min-w-[260px] flex-1">
            <Input
              label="Recruiter / Hiring Email"
              type="email"
              value={recruiterEmail}
              onChange={(e) => setRecruiterEmail(e.target.value)}
              placeholder="recruiter@company.com"
            />
          </div>
          <Button
            type="submit"
            variant="secondary"
            size="md"
            disabled={!recruiterEmail.trim()}
            loading={outreachMutation.isPending}
          >
            <Mail className="h-3.5 w-3.5" />
            Draft Outreach Email
          </Button>
        </form>
      </Card>

      <Card title="Job Description">
        <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-fg">
          {job.description || 'No description provided.'}
        </pre>
      </Card>
    </div>
  );
}
