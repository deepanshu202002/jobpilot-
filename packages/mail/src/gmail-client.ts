import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { google } from 'googleapis';
import { ExternalServiceError } from '@jobpilot/shared';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';

export interface GmailMessage {
  messageId: string;
  threadId: string | null;
  fromAddr: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  receivedAt: string;
}

export interface GmailCredentials {
  user: string;
  appPassword: string;
}

export class GmailClient {
  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
  ) {}

  getCredentials(): GmailCredentials | null {
    const cfg = this.settingsRepo.get<{ user?: string }>('gmail_config');
    const encPass = this.settingsRepo.get<{ ciphertext?: string }>('gmail_app_password');
    const user = cfg?.user ?? process.env.GMAIL_USER;
    const appPassword = encPass?.ciphertext
      ? this.vault.decrypt(encPass.ciphertext)
      : process.env.GMAIL_APP_PASSWORD;

    if (!user || !appPassword) return null;
    return { user, appPassword };
  }

  saveCredentials(user: string, appPassword: string): void {
    this.settingsRepo.set('gmail_config', { user: user.trim() });
    this.settingsRepo.set('gmail_app_password', {
      ciphertext: this.vault.encrypt(appPassword.trim()),
    });
  }

  isConfigured(): boolean {
    return this.getCredentials() !== null;
  }

  buildOAuthUrl(clientId: string, clientSecret: string, redirectUri: string): string {
    const oauth2 = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
    return oauth2.generateAuthUrl({
      access_type: 'offline',
      scope: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.compose',
      ],
    });
  }

  private createImapClient(creds: GmailCredentials): ImapFlow {
    return new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: {
        user: creds.user,
        pass: creds.appPassword,
      },
      logger: false,
    });
  }

  async testConnection(override?: GmailCredentials): Promise<{
    ok: boolean;
    message: string;
    fixHint?: string;
  }> {
    const creds = override ?? this.getCredentials();
    if (!creds) {
      return {
        ok: false,
        message: 'Gmail credentials are not configured',
        fixHint: 'Enter your Gmail address and a Google App Password (16 characters).',
      };
    }

    const client = this.createImapClient(creds);
    try {
      await client.connect();
      await client.logout();
      return { ok: true, message: `Connected to Gmail IMAP as ${creds.user}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: msg,
        fixHint:
          'Verify IMAP is enabled in Gmail settings and use a 16-character App Password (not your regular Google password).',
      };
    }
  }

  async fetchRecentMessages(limit = 25): Promise<GmailMessage[]> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }

    const client = this.createImapClient(creds);
    const messages: GmailMessage[] = [];

    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const total = client.mailbox ? client.mailbox.exists : 0;
        if (total === 0) return [];
        const startSeq = Math.max(1, total - limit + 1);
        for await (const msg of client.fetch(`${startSeq}:*`, { source: true, envelope: true })) {
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          messages.push({
            messageId: parsed.messageId ?? `imap-${msg.uid}`,
            threadId: parsed.inReplyTo ?? null,
            fromAddr: parsed.from?.text ?? msg.envelope?.from?.[0]?.address ?? 'unknown',
            subject: parsed.subject ?? '(no subject)',
            textBody: parsed.text ?? '',
            htmlBody: typeof parsed.html === 'string' ? parsed.html : '',
            receivedAt: (parsed.date ?? new Date()).toISOString(),
          });
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => {});
    }

    return messages;
  }

  async createDraft(params: { to: string; subject: string; body: string }): Promise<string> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }

    const rawMime = [
      `From: ${creds.user}`,
      `To: ${params.to}`,
      `Subject: ${params.subject.replace(/[\r\n]+/g, ' ')}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      params.body,
    ].join('\r\n');

    const client = this.createImapClient(creds);
    await client.connect();
    try {
      const res = await client.append('[Gmail]/Drafts', rawMime, ['\\Draft']);
      const uid = res && typeof res === 'object' && 'uid' in res ? String(res.uid) : '';
      return uid ? `imap-draft-${uid}` : `imap-draft-${Date.now()}`;
    } finally {
      await client.logout().catch(() => {});
    }
  }
}
