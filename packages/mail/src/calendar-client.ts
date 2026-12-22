import { google } from 'googleapis';
import { ExternalServiceError, PolicyViolationError } from '@jobpilot/shared';
import { GOOGLE_CALENDAR_SCOPES, type GmailClient } from './gmail-client.js';

export interface CalendarEventItem {
  id: string;
  summary: string;
  startIso: string;
  endIso: string;
  location: string | null;
  attendeesCount: number;
  htmlLink: string | null;
}

export interface CalendarProviderAdapter {
  listEvents(params: {
    timeMinIso: string;
    timeMaxIso: string;
    maxResults: number;
  }): Promise<CalendarEventItem[]>;
  insertEvent(params: {
    summary: string;
    description?: string;
    startIso: string;
    endIso: string;
    timeZone: string;
    attendees?: string[];
  }): Promise<CalendarEventItem>;
}

export class GoogleCalendarClient {
  constructor(
    private readonly gmailClient: GmailClient,
    private readonly vaultDecryptFn?: (ciphertext: string) => string,
    private readonly adapterOverride?: CalendarProviderAdapter,
  ) {}

  isConnected(): boolean {
    if (this.adapterOverride) return true;
    const oauth = this.gmailClient.getOAuthConfig();
    if (oauth && GOOGLE_CALENDAR_SCOPES.some((s) => oauth.scopes.includes(s))) {
      return true;
    }
    const bridge = this.gmailClient.getProxyBridge();
    if (bridge?.isAvailable() && this.gmailClient.getComposioState().calendarConnected) {
      return true;
    }
    return false;
  }

  private createComposioAdapter(): CalendarProviderAdapter | null {
    const bridge = this.gmailClient.getProxyBridge();
    if (!bridge?.isAvailable()) return null;
    return {
      listEvents: async ({ timeMinIso, timeMaxIso, maxResults }) => {
        const res = await bridge.proxyExecute({
          toolkit: 'googlecalendar',
          endpoint: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
          method: 'GET',
          parameters: [
            { name: 'timeMin', value: timeMinIso, in: 'query' },
            { name: 'timeMax', value: timeMaxIso, in: 'query' },
            { name: 'maxResults', value: maxResults, in: 'query' },
            { name: 'singleEvents', value: 'true', in: 'query' },
            { name: 'orderBy', value: 'startTime', in: 'query' },
          ],
        });
        if (res.status >= 400) {
          throw new ExternalServiceError(
            `Google Calendar via Composio returned HTTP ${res.status}. Re-authorize Google Calendar if needed.`,
          );
        }
        const payload = (res.data ?? {}) as {
          items?: Array<{
            id?: string;
            summary?: string;
            start?: { dateTime?: string; date?: string };
            end?: { dateTime?: string; date?: string };
            location?: string;
            attendees?: Array<unknown>;
            htmlLink?: string;
          }>;
        };
        return (payload.items ?? []).map((ev) => ({
          id: ev.id || 'evt_unknown',
          summary: ev.summary || '(Untitled event)',
          startIso: ev.start?.dateTime || ev.start?.date || timeMinIso,
          endIso: ev.end?.dateTime || ev.end?.date || timeMaxIso,
          location: ev.location ?? null,
          attendeesCount: ev.attendees?.length ?? 0,
          htmlLink: ev.htmlLink ?? null,
        }));
      },
      insertEvent: async ({ summary, description, startIso, endIso, timeZone, attendees }) => {
        const res = await bridge.proxyExecute({
          toolkit: 'googlecalendar',
          endpoint: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
          method: 'POST',
          body: {
            summary,
            ...(description ? { description } : {}),
            start: { dateTime: startIso, timeZone },
            end: { dateTime: endIso, timeZone },
            ...(attendees && attendees.length > 0
              ? { attendees: attendees.map((email) => ({ email })) }
              : {}),
          },
        });
        if (res.status >= 400) {
          throw new ExternalServiceError(
            `Google Calendar insert via Composio returned HTTP ${res.status}.`,
          );
        }
        const ev = (res.data ?? {}) as {
          id?: string;
          summary?: string;
          start?: { dateTime?: string };
          end?: { dateTime?: string };
          location?: string;
          htmlLink?: string;
        };
        return {
          id: ev.id || 'evt_created',
          summary: ev.summary || summary,
          startIso: ev.start?.dateTime || startIso,
          endIso: ev.end?.dateTime || endIso,
          location: ev.location ?? null,
          attendeesCount: attendees?.length ?? 0,
          htmlLink: ev.htmlLink ?? null,
        };
      },
    };
  }

  private createGoogleAdapter(): CalendarProviderAdapter {
    const oauth = this.gmailClient.getOAuthConfig();
    if (!oauth) {
      throw new ExternalServiceError('Google OAuth is not connected. Connect Google in Settings.');
    }
    if (!GOOGLE_CALENDAR_SCOPES.some((s) => oauth.scopes.includes(s))) {
      throw new ExternalServiceError(
        'Google OAuth token lacks Calendar scopes. Re-authorize Google with calendar access.',
      );
    }
    const decrypt =
      this.vaultDecryptFn ??
      ((s: string) => {
        throw new ExternalServiceError(`Vault decrypt required for Calendar OAuth (${s.slice(0, 4)})`);
      });

    const oauth2 = new google.auth.OAuth2(
      oauth.clientId,
      decrypt(oauth.clientSecretCiphertext),
      oauth.redirectUri,
    );
    oauth2.setCredentials({
      refresh_token: decrypt(oauth.refreshTokenCiphertext),
      ...(oauth.accessTokenCiphertext
        ? { access_token: decrypt(oauth.accessTokenCiphertext) }
        : {}),
      ...(oauth.expiryDate ? { expiry_date: oauth.expiryDate } : {}),
    });

    const cal = google.calendar({ version: 'v3', auth: oauth2 });
    return {
      listEvents: async ({ timeMinIso, timeMaxIso, maxResults }) => {
        const res = await cal.events.list({
          calendarId: 'primary',
          timeMin: timeMinIso,
          timeMax: timeMaxIso,
          maxResults,
          singleEvents: true,
          orderBy: 'startTime',
        });
        return (res.data.items ?? []).map((ev) => ({
          id: ev.id || 'evt_unknown',
          summary: ev.summary || '(Untitled event)',
          startIso: ev.start?.dateTime || ev.start?.date || timeMinIso,
          endIso: ev.end?.dateTime || ev.end?.date || timeMaxIso,
          location: ev.location ?? null,
          attendeesCount: ev.attendees?.length ?? 0,
          htmlLink: ev.htmlLink ?? null,
        }));
      },
      insertEvent: async ({ summary, description, startIso, endIso, timeZone, attendees }) => {
        const res = await cal.events.insert({
          calendarId: 'primary',
          requestBody: {
            summary,
            description,
            start: { dateTime: startIso, timeZone },
            end: { dateTime: endIso, timeZone },
            ...(attendees && attendees.length > 0
              ? { attendees: attendees.map((email) => ({ email })) }
              : {}),
          },
        });
        return {
          id: res.data.id || 'evt_created',
          summary: res.data.summary || summary,
          startIso: res.data.start?.dateTime || startIso,
          endIso: res.data.end?.dateTime || endIso,
          location: res.data.location ?? null,
          attendeesCount: attendees?.length ?? 0,
          htmlLink: res.data.htmlLink ?? null,
        };
      },
    };
  }

  private getAdapter(): CalendarProviderAdapter {
    if (this.adapterOverride) return this.adapterOverride;
    const oauth = this.gmailClient.getOAuthConfig();
    if (oauth && GOOGLE_CALENDAR_SCOPES.some((s) => oauth.scopes.includes(s))) {
      return this.createGoogleAdapter();
    }
    const composioAdapter = this.createComposioAdapter();
    if (composioAdapter) return composioAdapter;
    return this.createGoogleAdapter();
  }

  async listEvents(params: {
    timeMinIso?: string;
    timeMaxIso?: string;
    maxResults?: number;
  } = {}): Promise<CalendarEventItem[]> {
    const now = Date.now();
    const timeMinIso = params.timeMinIso ?? new Date(now).toISOString();
    const timeMaxIso = params.timeMaxIso ?? new Date(now + 7 * 86_400_000).toISOString();
    const maxResults = Math.max(1, Math.min(50, params.maxResults ?? 20));
    return this.getAdapter().listEvents({ timeMinIso, timeMaxIso, maxResults });
  }

  findConflicts(
    proposedStartIso: string,
    proposedEndIso: string,
    existingEvents: readonly CalendarEventItem[],
  ): CalendarEventItem[] {
    const pStart = Date.parse(proposedStartIso);
    const pEnd = Date.parse(proposedEndIso);
    if (!Number.isFinite(pStart) || !Number.isFinite(pEnd)) return [];
    return existingEvents.filter((ev) => {
      const eStart = Date.parse(ev.startIso);
      const eEnd = Date.parse(ev.endIso);
      if (!Number.isFinite(eStart) || !Number.isFinite(eEnd)) return false;
      return pStart < eEnd && eStart < pEnd;
    });
  }

  async createEvent(params: {
    summary: string;
    description?: string;
    startIso: string;
    endIso: string;
    timeZone?: string;
    attendees?: string[];
    policyAllowed: boolean;
    policyReason?: string;
  }): Promise<CalendarEventItem> {
    if (!params.policyAllowed) {
      throw new PolicyViolationError(
        params.policyReason || 'Calendar write requires explicit user confirmation.',
      );
    }
    return this.getAdapter().insertEvent({
      summary: params.summary.trim().slice(0, 200),
      description: params.description?.trim().slice(0, 1000),
      startIso: params.startIso,
      endIso: params.endIso,
      timeZone: params.timeZone ?? 'UTC',
      attendees: params.attendees,
    });
  }
}
