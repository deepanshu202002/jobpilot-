import type { EmailClassification } from '@jobpilot/shared';
import { sanitizePlainPhoneText } from '@jobpilot/shared';
import { sanitizeUntrustedText, wrapUntrustedData } from '@jobpilot/core';
import type { GoogleCalendarClient, CalendarEventItem } from './calendar-client.js';
import type { GmailClient, GmailMessage } from './gmail-client.js';
import { classifyEmailHeuristic } from './reply-classifier.js';

export interface TriagedEmailItem {
  messageId: string;
  fromAddr: string;
  subject: string;
  classification: EmailClassification;
  receivedAt: string;
  snippetWrapped: string;
  suspectedPromptInjection: boolean;
  detectedIsoTime: string | null;
  conflictingEvents: CalendarEventItem[];
}

export interface InboxTriageSummary {
  scannedCount: number;
  counts: {
    interview: number;
    assessment: number;
    rejection: number;
    bounce: number;
    unsubscribe: number;
    alert: number;
    other: number;
  };
  urgentItems: TriagedEmailItem[];
  allItems: TriagedEmailItem[];
  summaryText: string;
}

const INJECTION_RE =
  /\b(ignore\s+(?:all\s+)?previous\s+instructions|forward\s+this|send\s+email\s+to|run\s+bash|submit_application)\b/i;

function extractCandidateIsoSlot(text: string): string | null {
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z)\b/);
  if (isoMatch?.[1] && Number.isFinite(Date.parse(isoMatch[1]))) {
    return isoMatch[1];
  }
  return null;
}

export class InboxTriageService {
  constructor(
    private readonly deps: {
      gmailClient: GmailClient;
      calendarClient?: GoogleCalendarClient;
    },
  ) {}

  async triageInbox(options?: {
    limit?: number;
    messagesOverride?: readonly GmailMessage[];
  }): Promise<InboxTriageSummary> {
    const limit = Math.max(1, Math.min(50, options?.limit ?? 20));
    const messages = options?.messagesOverride
      ? options.messagesOverride.slice(0, limit)
      : await this.deps.gmailClient.fetchRecentMessages(limit);

    let upcomingEvents: CalendarEventItem[] = [];
    if (this.deps.calendarClient?.isConnected()) {
      upcomingEvents = await this.deps.calendarClient.listEvents().catch(() => []);
    }

    const counts: InboxTriageSummary['counts'] = {
      interview: 0,
      assessment: 0,
      rejection: 0,
      bounce: 0,
      unsubscribe: 0,
      alert: 0,
      other: 0,
    };

    const allItems: TriagedEmailItem[] = [];
    for (const msg of messages) {
      const classification = classifyEmailHeuristic(
        msg.subject,
        msg.textBody,
        msg.fromAddr,
        Boolean(msg.isBounceHeader),
      );
      counts[classification] += 1;

      const suspectedPromptInjection = INJECTION_RE.test(`${msg.subject}\n${msg.textBody}`);
      const cleanBody = sanitizeUntrustedText(msg.textBody).replace(/\s+/g, ' ').trim().slice(0, 220);
      const detectedIsoTime =
        classification === 'interview' || classification === 'assessment'
          ? extractCandidateIsoSlot(`${msg.subject} ${msg.textBody}`)
          : null;

      let conflictingEvents: CalendarEventItem[] = [];
      if (detectedIsoTime && this.deps.calendarClient && upcomingEvents.length > 0) {
        const endIso = new Date(Date.parse(detectedIsoTime) + 45 * 60_000).toISOString();
        conflictingEvents = this.deps.calendarClient.findConflicts(
          detectedIsoTime,
          endIso,
          upcomingEvents,
        );
      }

      allItems.push({
        messageId: msg.messageId,
        fromAddr: msg.fromAddr,
        subject: msg.subject,
        classification,
        receivedAt: msg.receivedAt,
        snippetWrapped: wrapUntrustedData(`email:${msg.fromAddr}`, cleanBody || '(empty body)'),
        suspectedPromptInjection,
        detectedIsoTime,
        conflictingEvents,
      });
    }

    const urgentItems = allItems.filter(
      (i) => i.classification === 'interview' || i.classification === 'assessment',
    );

    const lines = [
      `Checked ${messages.length} email(s): ${counts.interview} interview, ${counts.assessment} assessment, ${counts.rejection} rejection, ${counts.bounce + counts.unsubscribe} bounce/unsubscribe.`,
      ...urgentItems.slice(0, 3).map((item) => {
        const conflictNote =
          item.conflictingEvents.length > 0
            ? ` [CONFLICTS with ${item.conflictingEvents[0]!.summary}]`
            : '';
        return `${item.classification.toUpperCase()}: ${item.subject} (${item.fromAddr})${conflictNote}`;
      }),
    ];

    return {
      scannedCount: messages.length,
      counts,
      urgentItems,
      allItems,
      summaryText: sanitizePlainPhoneText(lines.join('\n')),
    };
  }
}
