import type { ApprovalRequestPayload } from './types.js';

export function formatApprovalText(payload: ApprovalRequestPayload): string {
  const { job, score, resume } = payload;
  const lines = [
    `Approval Requested`,
    `Role: ${job.title}`,
    `Company: ${job.company}`,
    `Location: ${job.location}${job.remote ? ' (Remote)' : ''}`,
    `Score: ${score ? `${score.score}/100` : 'Unscored'}`,
    `Resume: ${resume ? `${resume.label} (${resume.roleTag})` : 'Default'}`,
  ];
  if (score && score.reasons.length > 0) {
    lines.push(`Reasons: ${score.reasons.slice(0, 3).join('; ')}`);
  }
  if (score && score.hardMismatches.length > 0) {
    lines.push(`Warnings: ${score.hardMismatches.join('; ')}`);
  }
  lines.push(`Link: ${job.url}`);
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
