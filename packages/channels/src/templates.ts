import type { OutreachApprovalPayload } from './types.js';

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
