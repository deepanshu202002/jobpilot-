import {
  type JobSource,
  type NormalizedJob,
  type SourceFetchOptions,
  canonicalizeUrl,
  computeDedupeHash,
  stripHtml,
} from '@jobpilot/sources';
import type { GmailClient, GmailMessage } from './gmail-client.js';

const JOB_URL_PATTERN =
  /https?:\/\/(?:boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|remotive\.com|www\.linkedin\.com\/jobs\/view|www\.naukri\.com\/job-listings)[^\s"'<>)]+/gi;

export function parseJobAlertEmail(msg: GmailMessage): NormalizedJob[] {
  const isAlert =
    /job alert|jobs for you|new jobs|recommended jobs|hiring/i.test(msg.subject) ||
    /alert|noreply|jobs@/i.test(msg.fromAddr);
  if (!isAlert) return [];

  const combined = `${msg.textBody}\n${msg.htmlBody}`;
  const matches = combined.match(JOB_URL_PATTERN) ?? [];
  const uniqueUrls = Array.from(new Set(matches.map(canonicalizeUrl))).slice(0, 15);
  const plainBody = msg.textBody || stripHtml(msg.htmlBody);

  return uniqueUrls.map((url, idx) => {
    let hostCompany = 'Alert Source';
    try {
      const u = new URL(url);
      const segs = u.pathname.split('/').filter(Boolean);
      hostCompany = segs[0] && segs[0].length > 1 ? segs[0] : u.hostname;
    } catch {
      // keep fallback
    }
    const title = msg.subject.replace(/job alert[:\s-]*/i, '').trim() || `Alert Role #${idx + 1}`;
    return {
      source: 'gmail-alerts',
      externalId: `${msg.messageId}#${idx}`,
      url,
      company: hostCompany,
      title,
      location: 'See posting',
      remote: /remote/i.test(plainBody),
      description: plainBody.slice(0, 4000),
      salaryText: null,
      postedAt: msg.receivedAt,
      dedupeHash: computeDedupeHash(hostCompany, title, 'See posting', url),
    };
  });
}

export class GmailAlertsSource implements JobSource {
  readonly id = 'gmail-alerts';
  readonly name = 'Gmail Job Alerts';
  readonly allowedHosts = ['imap.gmail.com'] as const;

  constructor(private readonly gmail: GmailClient) {}

  async fetchRecent(_options: SourceFetchOptions): Promise<NormalizedJob[]> {
    if (!this.gmail.isConfigured()) return [];
    const messages = await this.gmail.fetchRecentMessages(25);
    const jobs: NormalizedJob[] = [];
    for (const msg of messages) {
      jobs.push(...parseJobAlertEmail(msg));
    }
    return jobs;
  }
}
