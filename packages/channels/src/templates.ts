import type { ApprovalRequestPayload, OutreachApprovalPayload } from './types.js';

export function formatApprovalText(payload: ApprovalRequestPayload): string {
  const { job, score, resume, tailoredDocumentId, previewBaseUrl } = payload;
  const base = (previewBaseUrl ?? 'http://127.0.0.1:4310').replace(/\/+$/, '');
  const lines = [
    `Approval Requested`,
    `Role: ${job.title}`,
    `Company: ${job.company}`,
    `Location: ${job.location}${job.remote ? ' (Remote)' : ''}`,
    `Score: ${score ? `${score.score}/100` : 'Unscored'}`,
    `Resume: ${resume ? `${resume.label} (${resume.roleTag})` : 'Default'}`,
  ];
  if (score?.matchExplanation?.summary) {
    lines.push(`Why it fits: ${score.matchExplanation.summary}`);
  } else if (score && score.reasons.length > 0) {
    lines.push(`Why it fits: ${score.reasons.slice(0, 4).join(' | ')}`);
  }
  if (score && score.hardMismatches.length > 0) {
    lines.push(`Gaps / Warnings: ${score.hardMismatches.join(' | ')}`);
  }
  lines.push(`Posting: ${job.url}`);
  lines.push(`Dashboard Preview: ${base}/jobs/${job.id}#tailored-preview`);
  if (tailoredDocumentId) {
    lines.push(`PDF Preview: ${base}/api/documents/${tailoredDocumentId}/preview?doc=resume`);
  }
  lines.push(
    `Reply naturally — e.g. "apply to this", "apply to all jobs above 85%", "skip — too senior", "prepare an email for this company", or "don't apply to this company again".`,
  );
  return lines.join('\n');
}

export function formatMissingDataPrompt(company: string, title: string, question: string): string {
  return [
    `Missing Application Field`,
    `Job: ${title} at ${company}`,
    `Question: ${question}`,
    `Reply with your answer (it will be saved in your Answer Bank for future applications):`,
  ].join('\n');
}

export function formatOtpPrompt(company: string, site: string): string {
  return [
    `One-Time Passcode (OTP) Requested`,
    `Site: ${site} (${company})`,
    `Reply with the OTP code now. It will be entered once and immediately discarded (never saved or logged).`,
  ].join('\n');
}

export function formatOutreachApprovalText(payload: OutreachApprovalPayload): string {
  const base = (payload.previewBaseUrl ?? 'http://127.0.0.1:4310').replace(/\/+$/, '');
  const lines = [
    `Email Approval Requested`,
    `Job: ${payload.job.title} at ${payload.job.company}`,
    `To: ${payload.toEmail}${payload.contactType ? ` (${payload.contactType}${payload.verifiedMx ? `, ${payload.verifiedMx}` : ''})` : ''}`,
    `Subject: ${payload.subject}`,
    `Excerpt: ${payload.bodyExcerpt.slice(0, 260)}${payload.bodyExcerpt.length > 260 ? '...' : ''}`,
    `Attachments: ${payload.attachments.length > 0 ? payload.attachments.join(', ') : 'None'}`,
  ];
  if (payload.violations.length > 0) {
    lines.push(`Warnings: ${payload.violations.slice(0, 2).join(' | ')}`);
  }
  lines.push(`Review in Dashboard: ${base}/outreach`);
  lines.push(
    `Reply Approve / Skip, or describe an edit in plain text (I will read it back before changing anything).`,
  );
  return lines.join('\n');
}
