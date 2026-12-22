import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { google } from 'googleapis';
import { ExternalServiceError, RateLimitError } from '@jobpilot/shared';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';

export interface GmailMessage {
  messageId: string;
  threadId: string | null;
  inReplyTo?: string | null;
  references?: string[];
  failedRecipient?: string | null;
  isBounceHeader?: boolean;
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

export interface GmailOAuthStored {
  user: string;
  clientId: string;
  clientSecretCiphertext: string;
  redirectUri: string;
  refreshTokenCiphertext: string;
  accessTokenCiphertext?: string;
  expiryDate?: number;
  scopes: string[];
}

export interface MimeAttachment {
  filename: string;
  filePath: string;
  contentType?: string;
}

export interface GoogleProxyBridge {
  isAvailable(): boolean;
  isToolkitConnected(toolkit: 'gmail' | 'googlecalendar'): Promise<{
    connected: boolean;
    accountLabel?: string | null;
    error?: string | null;
  }>;
  authorizeToolkit(
    toolkit: 'gmail' | 'googlecalendar',
    callbackUrl?: string,
  ): Promise<{ redirectUrl: string; connectionId: string }>;
  revokeToolkit(toolkit: 'gmail' | 'googlecalendar'): Promise<void>;
  proxyExecute(params: {
    toolkit: 'gmail' | 'googlecalendar';
    endpoint: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    body?: unknown;
    parameters?: Array<{ name: string; value: string | number; in: 'query' | 'header' }>;
  }): Promise<{ status: number; data: unknown }>;
}

export interface SendEmailResult {
  messageId: string;
  threadId: string | null;
  transport: 'gmail_api' | 'smtp';
}

export type SmtpSendFn = (params: {
  user: string;
  appPassword: string;
  from: string;
  to: string;
  rawMime: string;
  messageId: string;
}) => Promise<{ messageId: string }>;

export type GmailApiSendFn = (params: {
  user: string;
  rawBase64Url: string;
  threadId?: string | null;
}) => Promise<{ messageId: string; threadId: string | null }>;

export const GMAIL_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
] as const;

export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
] as const;

function base64Chunks(buf: Buffer): string {
  const b64 = buf.toString('base64');
  return b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

export function buildRawMimeMessage(params: {
  from: string;
  to: string;
  subject: string;
  body: string;
  messageId?: string;
  inReplyTo?: string | null;
  references?: readonly string[];
  attachments?: readonly MimeAttachment[];
}): { rawMime: string; messageId: string } {
  const cleanSubject = params.subject.replace(/[\r\n]+/g, ' ').trim();
  const domain = params.from.split('@')[1] || 'gmail.com';
  const messageId = params.messageId || `<${crypto.randomUUID().replace(/-/g, '')}@${domain}>`;

  const headers = [
    `From: ${params.from}`,
    `To: ${params.to}`,
    `Subject: ${cleanSubject}`,
    `Message-ID: ${messageId}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];
  if (params.inReplyTo) {
    headers.push(`In-Reply-To: ${params.inReplyTo}`);
  }
  if (params.references && params.references.length > 0) {
    headers.push(`References: ${params.references.join(' ')}`);
  }

  const validAttachments = (params.attachments ?? []).filter(
    (a) => a.filePath && fs.existsSync(a.filePath),
  );

  if (validAttachments.length === 0) {
    return {
      messageId,
      rawMime: [
        ...headers,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: 8bit',
        '',
        params.body.replace(/\r?\n/g, '\r\n'),
      ].join('\r\n'),
    };
  }

  const boundary = `----=_Part_${crypto.randomBytes(12).toString('hex')}`;
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    params.body.replace(/\r?\n/g, '\r\n'),
  ];

  for (const att of validAttachments) {
    const data = fs.readFileSync(att.filePath);
    const safeName = path.basename(att.filename).replace(/"/g, '');
    const ctype = att.contentType || 'application/pdf';
    parts.push(
      `--${boundary}`,
      `Content-Type: ${ctype}; name="${safeName}"`,
      `Content-Disposition: attachment; filename="${safeName}"`,
      'Content-Transfer-Encoding: base64',
      '',
      base64Chunks(data),
    );
  }
  parts.push(`--${boundary}--`, '');

  return {
    messageId,
    rawMime: parts.join('\r\n'),
  };
}

function classifyMailTransportError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b429\b|rate.?limit|quota|too many requests|4\.7\./i.test(msg)) {
    return new RateLimitError(`Gmail rate limit reached: ${msg}. Sending paused.`);
  }
  if (
    /\b401\b|\b403\b|invalid_grant|535|auth|credentials|unauthorized|bad credentials/i.test(msg)
  ) {
    return new ExternalServiceError(
      `Gmail authentication failed (${msg}). Reconnect Gmail in Settings before retrying.`,
    );
  }
  return new ExternalServiceError(`Gmail transport error: ${msg}`);
}

async function sendViaGmailSmtp(params: {
  user: string;
  appPassword: string;
  from: string;
  to: string;
  rawMime: string;
  messageId: string;
}): Promise<{ messageId: string }> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: 'smtp.gmail.com',
      port: 465,
      servername: 'smtp.gmail.com',
      timeout: 15_000,
    });

    let buffer = '';
    let step = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    const sendLine = (line: string) => {
      socket.write(`${line}\r\n`);
    };

    socket.on('timeout', () => fail(new Error('SMTP connection timed out')));
    socket.on('error', (e) => fail(e));

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line) continue;
        // Multi-line SMTP reply has '-' at index 3; wait for final line with ' '
        if (/^\d{3}-/.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (code >= 400) {
          fail(new Error(`SMTP ${code}: ${line}`));
          return;
        }

        if (step === 0 && code === 220) {
          step = 1;
          sendLine('EHLO jobpilot.local');
        } else if (step === 1 && code === 250) {
          step = 2;
          const authToken = Buffer.from(`\0${params.user}\0${params.appPassword}`, 'utf8').toString(
            'base64',
          );
          sendLine(`AUTH PLAIN ${authToken}`);
        } else if (step === 2 && code === 235) {
          step = 3;
          sendLine(`MAIL FROM:<${params.from}>`);
        } else if (step === 3 && code === 250) {
          step = 4;
          sendLine(`RCPT TO:<${params.to}>`);
        } else if (step === 4 && (code === 250 || code === 251)) {
          step = 5;
          sendLine('DATA');
        } else if (step === 5 && code === 354) {
          step = 6;
          const stuffed = params.rawMime.replace(/^\./gm, '..');
          socket.write(`${stuffed}\r\n.\r\n`);
        } else if (step === 6 && code === 250) {
          step = 7;
          sendLine('QUIT');
          if (!settled) {
            settled = true;
            socket.end();
            resolve({ messageId: params.messageId });
          }
        }
      }
    });
  });
}

export class GmailClient {
  private readonly smtpSendFn: SmtpSendFn;
  private readonly gmailApiSendFn?: GmailApiSendFn;
  private proxyBridge?: GoogleProxyBridge;

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
    options?: {
      smtpSendFn?: SmtpSendFn;
      gmailApiSendFn?: GmailApiSendFn;
      proxyBridge?: GoogleProxyBridge;
    },
  ) {
    this.smtpSendFn = options?.smtpSendFn ?? sendViaGmailSmtp;
    this.gmailApiSendFn = options?.gmailApiSendFn;
    this.proxyBridge = options?.proxyBridge;
  }

  setProxyBridge(bridge: GoogleProxyBridge | undefined): void {
    this.proxyBridge = bridge;
  }

  getProxyBridge(): GoogleProxyBridge | undefined {
    return this.proxyBridge;
  }

  getComposioState(): {
    gmailConnected: boolean;
    gmailUser: string | null;
    calendarConnected: boolean;
  } {
    const raw = this.settingsRepo.get<{
      gmailConnected?: boolean;
      gmailUser?: string | null;
      calendarConnected?: boolean;
    }>('composio_google_state');
    return {
      gmailConnected: Boolean(raw?.gmailConnected),
      gmailUser: raw?.gmailUser ?? null,
      calendarConnected: Boolean(raw?.calendarConnected),
    };
  }

  setComposioConnectedState(
    toolkit: 'gmail' | 'googlecalendar',
    connected: boolean,
    accountLabel?: string | null,
  ): void {
    const cur = this.getComposioState();
    const next = {
      gmailConnected: toolkit === 'gmail' ? connected : cur.gmailConnected,
      gmailUser:
        toolkit === 'gmail'
          ? connected
            ? (accountLabel ?? cur.gmailUser)
            : null
          : cur.gmailUser,
      calendarConnected: toolkit === 'googlecalendar' ? connected : cur.calendarConnected,
      updatedAt: new Date().toISOString(),
    };
    this.settingsRepo.set('composio_google_state', next);
    if (toolkit === 'gmail' && connected && accountLabel && accountLabel.includes('@')) {
      const existing = this.settingsRepo.get<{ user?: string }>('gmail_config');
      if (!existing?.user) {
        this.settingsRepo.set('gmail_config', { user: accountLabel.trim() });
      }
    }
  }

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

  getOAuthConfig(): GmailOAuthStored | null {
    const stored = this.settingsRepo.get<GmailOAuthStored>('gmail_oauth');
    if (!stored?.refreshTokenCiphertext || !stored.clientId || !stored.clientSecretCiphertext) {
      return null;
    }
    return stored;
  }

  saveOAuthConfig(input: {
    user: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    refreshToken: string;
    accessToken?: string;
    expiryDate?: number;
    scopes?: string[];
  }): void {
    const payload: GmailOAuthStored = {
      user: input.user.trim(),
      clientId: input.clientId.trim(),
      clientSecretCiphertext: this.vault.encrypt(input.clientSecret.trim()),
      redirectUri: input.redirectUri.trim(),
      refreshTokenCiphertext: this.vault.encrypt(input.refreshToken.trim()),
      ...(input.accessToken
        ? { accessTokenCiphertext: this.vault.encrypt(input.accessToken) }
        : {}),
      ...(input.expiryDate ? { expiryDate: input.expiryDate } : {}),
      scopes: input.scopes ?? [...GMAIL_OAUTH_SCOPES],
    };
    this.settingsRepo.set('gmail_oauth', payload);
    this.settingsRepo.set('gmail_config', { user: input.user.trim() });
  }

  disconnectOAuth(): void {
    this.settingsRepo.delete?.('gmail_oauth');
    this.settingsRepo.set('gmail_oauth', null);
  }

  isConfigured(): boolean {
    const comp = this.getComposioState();
    return (
      this.getOAuthConfig() !== null ||
      this.getCredentials() !== null ||
      (Boolean(this.proxyBridge?.isAvailable()) && comp.gmailConnected)
    );
  }

  getConnectionStatus(): {
    configured: boolean;
    mode: 'oauth2' | 'app_password' | 'composio' | 'none';
    user: string | null;
    hasOAuth: boolean;
    hasAppPassword: boolean;
    scopes: string[];
  } {
    const oauth = this.getOAuthConfig();
    const creds = this.getCredentials();
    if (oauth || creds) {
      return {
        configured: true,
        mode: oauth ? 'oauth2' : 'app_password',
        user: oauth?.user ?? creds?.user ?? null,
        hasOAuth: Boolean(oauth),
        hasAppPassword: Boolean(creds),
        scopes: oauth?.scopes ?? (creds ? ['imap.gmail.com', 'smtp.gmail.com'] : []),
      };
    }
    const comp = this.getComposioState();
    if (this.proxyBridge?.isAvailable() && comp.gmailConnected) {
      return {
        configured: true,
        mode: 'composio',
        user: comp.gmailUser ?? 'Composio Gmail',
        hasOAuth: true,
        hasAppPassword: false,
        scopes: ['composio:gmail'],
      };
    }
    return {
      configured: false,
      mode: 'none',
      user: null,
      hasOAuth: false,
      hasAppPassword: false,
      scopes: [],
    };
  }

  buildOAuthUrl(
    clientId: string,
    clientSecret: string,
    redirectUri: string,
    extraScopes: readonly string[] = [],
  ): string {
    const oauth2 = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
    this.settingsRepo.set('google_oauth_app', {
      clientId: clientId.trim(),
      clientSecretCiphertext: this.vault.encrypt(clientSecret.trim()),
      redirectUri: redirectUri.trim(),
    });
    return oauth2.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: Array.from(new Set([...GMAIL_OAUTH_SCOPES, ...extraScopes])),
    });
  }

  getStoredOAuthAppConfig(): {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  } | null {
    const saved = this.settingsRepo.get<{
      clientId?: string;
      clientSecretCiphertext?: string;
      redirectUri?: string;
    }>('google_oauth_app');
    if (saved?.clientId && saved?.clientSecretCiphertext && saved?.redirectUri) {
      return {
        clientId: saved.clientId,
        clientSecret: this.vault.decrypt(saved.clientSecretCiphertext),
        redirectUri: saved.redirectUri,
      };
    }
    const envId = process.env.GOOGLE_OAUTH_CLIENT_ID;
    const envSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    const envRedirect = process.env.GOOGLE_OAUTH_REDIRECT_URI || 'http://127.0.0.1:4310/api/connections/gmail/oauth-callback';
    if (envId && envSecret) {
      return { clientId: envId, clientSecret: envSecret, redirectUri: envRedirect };
    }
    return null;
  }

  hasOAuthScope(scope: string): boolean {
    const oauth = this.getOAuthConfig();
    if (!oauth) return false;
    return oauth.scopes.includes(scope);
  }

  async exchangeOAuthCode(params: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }): Promise<{ user: string; scopes: string[] }> {
    const oauth2 = new google.auth.OAuth2(params.clientId, params.clientSecret, params.redirectUri);
    const { tokens } = await oauth2.getToken(params.code);
    if (!tokens.refresh_token) {
      throw new ExternalServiceError(
        'Google OAuth did not return a refresh token. Re-consent with prompt=consent.',
      );
    }
    oauth2.setCredentials(tokens);
    const gmail = google.gmail({ version: 'v1', auth: oauth2 });
    const profile = await gmail.users.getProfile({ userId: 'me' });
    const userEmail = profile.data.emailAddress;
    if (!userEmail) {
      throw new ExternalServiceError('Could not determine Gmail email address from OAuth token');
    }
    const scopes = tokens.scope
      ? tokens.scope.split(/\s+/).filter(Boolean)
      : [...GMAIL_OAUTH_SCOPES];
    this.saveOAuthConfig({
      user: userEmail,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      redirectUri: params.redirectUri,
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token ?? undefined,
      expiryDate: tokens.expiry_date ?? undefined,
      scopes,
    });
    return { user: userEmail, scopes };
  }

  private getOAuthClient() {
    const oauth = this.getOAuthConfig();
    if (!oauth) return null;
    const clientSecret = this.vault.decrypt(oauth.clientSecretCiphertext);
    const refreshToken = this.vault.decrypt(oauth.refreshTokenCiphertext);
    const oauth2 = new google.auth.OAuth2(oauth.clientId, clientSecret, oauth.redirectUri);
    oauth2.setCredentials({
      refresh_token: refreshToken,
      ...(oauth.accessTokenCiphertext
        ? { access_token: this.vault.decrypt(oauth.accessTokenCiphertext) }
        : {}),
      ...(oauth.expiryDate ? { expiry_date: oauth.expiryDate } : {}),
    });
    return { oauth, oauth2 };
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
    mode?: 'oauth2' | 'app_password' | 'composio';
  }> {
    if (!override) {
      const oauthCtx = this.getOAuthClient();
      if (oauthCtx) {
        try {
          const gmail = google.gmail({ version: 'v1', auth: oauthCtx.oauth2 });
          const prof = await gmail.users.getProfile({ userId: 'me' });
          return {
            ok: true,
            mode: 'oauth2',
            message: `Connected to Gmail API via OAuth2 as ${prof.data.emailAddress ?? oauthCtx.oauth.user}`,
          };
        } catch (err) {
          return {
            ok: false,
            mode: 'oauth2',
            message: err instanceof Error ? err.message : String(err),
            fixHint: 'Reconnect Gmail OAuth2 in Settings to refresh your token.',
          };
        }
      }
    }

    const creds = override ?? this.getCredentials();
    if (!creds) {
      if (!override && this.proxyBridge?.isAvailable()) {
        try {
          const check = await this.proxyBridge.isToolkitConnected('gmail');
          if (!check.connected) {
            this.setComposioConnectedState('gmail', false, null);
            return {
              ok: false,
              mode: 'composio',
              message: check.error || 'Composio Gmail is not authorized yet',
              fixHint: 'Ask MyPiAgent "Connect my gmail" or authorize Gmail in Settings.',
            };
          }
          const profileRes = await this.proxyBridge.proxyExecute({
            toolkit: 'gmail',
            endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
            method: 'GET',
          });
          const data = (profileRes.data ?? {}) as { emailAddress?: string };
          const email = data.emailAddress ?? check.accountLabel ?? 'Composio Gmail';
          this.setComposioConnectedState('gmail', true, email);
          return {
            ok: true,
            mode: 'composio',
            message: `Connected to Gmail via Composio as ${email}`,
          };
        } catch (err) {
          return {
            ok: false,
            mode: 'composio',
            message: err instanceof Error ? err.message : String(err),
            fixHint: 'Verify your COMPOSIO_API_KEY and re-authorize Gmail via Composio.',
          };
        }
      }
      return {
        ok: false,
        message: 'Gmail credentials are not configured',
        fixHint:
          'Enter your Gmail address and a 16-character Google App Password, connect via Gmail OAuth2, or enable Composio.',
      };
    }

    const client = this.createImapClient(creds);
    try {
      await client.connect();
      await client.logout();
      return {
        ok: true,
        mode: 'app_password',
        message: `Connected to Gmail IMAP/SMTP as ${creds.user}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        mode: 'app_password',
        message: msg,
        fixHint:
          'Verify IMAP is enabled in Gmail settings and use a 16-character App Password (not your regular Google password).',
      };
    }
  }

  private async parseRawMimeMessage(
    rawBuf: Buffer,
    fallbackId: string,
    threadId?: string | null,
  ): Promise<GmailMessage> {
    const parsed = await simpleParser(rawBuf);
    const refs = Array.isArray(parsed.references)
      ? parsed.references
      : parsed.references
        ? [parsed.references]
        : [];
    const failedHeader = parsed.headers.get('x-failed-recipients');
    const autoSubmitted = String(parsed.headers.get('auto-submitted') ?? '');
    return {
      messageId: parsed.messageId ?? fallbackId,
      threadId: threadId ?? parsed.inReplyTo ?? null,
      inReplyTo: parsed.inReplyTo ?? null,
      references: refs,
      failedRecipient: typeof failedHeader === 'string' ? failedHeader : null,
      isBounceHeader:
        Boolean(failedHeader) || /auto-replied|auto-generated/i.test(autoSubmitted),
      fromAddr: parsed.from?.text ?? 'unknown',
      subject: parsed.subject ?? '(no subject)',
      textBody: parsed.text ?? '',
      htmlBody: typeof parsed.html === 'string' ? parsed.html : '',
      receivedAt: (parsed.date ?? new Date()).toISOString(),
    };
  }

  private async resolveComposioSenderEmail(): Promise<string> {
    const cached = this.getComposioState().gmailUser ?? this.settingsRepo.get<{ user?: string }>('gmail_config')?.user;
    if (cached && cached.includes('@')) return cached;
    if (!this.proxyBridge?.isAvailable()) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }
    const profileRes = await this.proxyBridge.proxyExecute({
      toolkit: 'gmail',
      endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
      method: 'GET',
    });
    if (profileRes.status >= 400) {
      throw classifyMailTransportError(new Error(`HTTP ${profileRes.status}: Composio Gmail profile fetch failed`));
    }
    const email = (profileRes.data as { emailAddress?: string } | null)?.emailAddress;
    if (email) {
      this.setComposioConnectedState('gmail', true, email);
      return email;
    }
    return 'me@gmail.com';
  }

  async fetchRecentMessages(limit = 25): Promise<GmailMessage[]> {
    const creds = this.getCredentials();
    if (!creds) {
      const oauthCtx = this.getOAuthClient();
      if (!oauthCtx) {
        if (this.proxyBridge?.isAvailable()) {
          const listRes = await this.proxyBridge.proxyExecute({
            toolkit: 'gmail',
            endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/messages',
            method: 'GET',
            parameters: [{ name: 'maxResults', value: limit, in: 'query' }],
          });
          if (listRes.status >= 400) {
            throw classifyMailTransportError(
              new Error(`HTTP ${listRes.status}: Composio Gmail list failed`),
            );
          }
          const listData = (listRes.data ?? {}) as { messages?: Array<{ id?: string }> };
          const out: GmailMessage[] = [];
          for (const item of listData.messages ?? []) {
            if (!item.id) continue;
            const msgRes = await this.proxyBridge.proxyExecute({
              toolkit: 'gmail',
              endpoint: `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}`,
              method: 'GET',
              parameters: [{ name: 'format', value: 'raw', in: 'query' }],
            });
            if (msgRes.status >= 400) continue;
            const msgData = (msgRes.data ?? {}) as { raw?: string; threadId?: string };
            if (!msgData.raw) continue;
            out.push(
              await this.parseRawMimeMessage(
                Buffer.from(msgData.raw, 'base64url'),
                item.id,
                msgData.threadId ?? null,
              ),
            );
          }
          return out;
        }
        throw new ExternalServiceError('Gmail credentials not configured');
      }
      const gmail = google.gmail({ version: 'v1', auth: oauthCtx.oauth2 });
      const list = await gmail.users.messages.list({ userId: 'me', maxResults: limit });
      const out: GmailMessage[] = [];
      for (const item of list.data.messages ?? []) {
        if (!item.id) continue;
        const msg = await gmail.users.messages.get({
          userId: 'me',
          id: item.id,
          format: 'raw',
        });
        if (!msg.data.raw) continue;
        out.push(
          await this.parseRawMimeMessage(
            Buffer.from(msg.data.raw, 'base64url'),
            item.id,
            msg.data.threadId ?? null,
          ),
        );
      }
      return out;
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
          const refs = Array.isArray(parsed.references)
            ? parsed.references
            : parsed.references
              ? [parsed.references]
              : [];
          const failedHeader = parsed.headers.get('x-failed-recipients');
          const autoSubmitted = String(parsed.headers.get('auto-submitted') ?? '');
          messages.push({
            messageId: parsed.messageId ?? `imap-${msg.uid}`,
            threadId: parsed.inReplyTo ?? null,
            inReplyTo: parsed.inReplyTo ?? null,
            references: refs,
            failedRecipient: typeof failedHeader === 'string' ? failedHeader : null,
            isBounceHeader:
              Boolean(failedHeader) || /auto-replied|auto-generated/i.test(autoSubmitted),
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

  async createDraft(params: {
    to: string;
    subject: string;
    body: string;
    inReplyTo?: string | null;
    references?: readonly string[];
    threadId?: string | null;
    attachments?: readonly MimeAttachment[];
  }): Promise<string> {
    const oauthCtx = this.getOAuthClient();
    const creds = this.getCredentials();
    const useComposio = !oauthCtx && !creds && Boolean(this.proxyBridge?.isAvailable());
    const fromUser =
      oauthCtx?.oauth.user ??
      creds?.user ??
      (useComposio ? await this.resolveComposioSenderEmail() : undefined);
    if (!fromUser) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }

    const { rawMime } = buildRawMimeMessage({
      from: fromUser,
      to: params.to,
      subject: params.subject,
      body: params.body,
      inReplyTo: params.inReplyTo,
      references: params.references,
      attachments: params.attachments,
    });

    if (oauthCtx) {
      try {
        const gmail = google.gmail({ version: 'v1', auth: oauthCtx.oauth2 });
        const res = await gmail.users.drafts.create({
          userId: 'me',
          requestBody: {
            message: {
              raw: Buffer.from(rawMime, 'utf8').toString('base64url'),
              ...(params.threadId ? { threadId: params.threadId } : {}),
            },
          },
        });
        return res.data.id ?? `gmail-api-draft-${Date.now()}`;
      } catch (err) {
        throw classifyMailTransportError(err);
      }
    }

    if (useComposio && this.proxyBridge) {
      try {
        const res = await this.proxyBridge.proxyExecute({
          toolkit: 'gmail',
          endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
          method: 'POST',
          body: {
            message: {
              raw: Buffer.from(rawMime, 'utf8').toString('base64url'),
              ...(params.threadId ? { threadId: params.threadId } : {}),
            },
          },
        });
        if (res.status >= 400) {
          throw new Error(`HTTP ${res.status}: Composio Gmail draft create failed`);
        }
        const data = (res.data ?? {}) as { id?: string };
        return data.id ?? `composio-draft-${Date.now()}`;
      } catch (err) {
        throw classifyMailTransportError(err);
      }
    }

    if (!creds) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }

    const client = this.createImapClient(creds);
    await client.connect();
    try {
      const res = await client.append('[Gmail]/Drafts', rawMime, ['\\Draft']);
      const uid = res && typeof res === 'object' && 'uid' in res ? String(res.uid) : '';
      return uid ? `imap-draft-${uid}` : `imap-draft-${Date.now()}`;
    } catch (err) {
      throw classifyMailTransportError(err);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async sendEmail(params: {
    to: string;
    subject: string;
    body: string;
    threadId?: string | null;
    inReplyTo?: string | null;
    references?: readonly string[];
    attachments?: readonly MimeAttachment[];
  }): Promise<SendEmailResult> {
    const oauthCtx = this.getOAuthClient();
    const creds = this.getCredentials();
    const useComposio =
      !oauthCtx && !creds && !this.gmailApiSendFn && Boolean(this.proxyBridge?.isAvailable());
    const fromUser =
      oauthCtx?.oauth.user ??
      creds?.user ??
      (useComposio ? await this.resolveComposioSenderEmail() : undefined);
    if (!fromUser) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }

    const { rawMime, messageId } = buildRawMimeMessage({
      from: fromUser,
      to: params.to,
      subject: params.subject,
      body: params.body,
      inReplyTo: params.inReplyTo,
      references: params.references,
      attachments: params.attachments,
    });

    if (oauthCtx || this.gmailApiSendFn || (useComposio && this.proxyBridge)) {
      const rawBase64Url = Buffer.from(rawMime, 'utf8').toString('base64url');
      try {
        if (this.gmailApiSendFn) {
          const sent = await this.gmailApiSendFn({
            user: fromUser,
            rawBase64Url,
            threadId: params.threadId,
          });
          return {
            messageId: sent.messageId,
            threadId: sent.threadId ?? params.threadId ?? null,
            transport: 'gmail_api',
          };
        }
        if (useComposio && this.proxyBridge) {
          const res = await this.proxyBridge.proxyExecute({
            toolkit: 'gmail',
            endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
            method: 'POST',
            body: {
              raw: rawBase64Url,
              ...(params.threadId ? { threadId: params.threadId } : {}),
            },
          });
          if (res.status >= 400) {
            throw new Error(`HTTP ${res.status}: Composio Gmail send failed`);
          }
          const data = (res.data ?? {}) as { id?: string; threadId?: string };
          return {
            messageId: data.id ?? messageId,
            threadId: data.threadId ?? params.threadId ?? null,
            transport: 'gmail_api',
          };
        }
        const gmail = google.gmail({ version: 'v1', auth: oauthCtx!.oauth2 });
        const res = await gmail.users.messages.send({
          userId: 'me',
          requestBody: {
            raw: rawBase64Url,
            ...(params.threadId ? { threadId: params.threadId } : {}),
          },
        });
        return {
          messageId: res.data.id ?? messageId,
          threadId: res.data.threadId ?? params.threadId ?? null,
          transport: 'gmail_api',
        };
      } catch (err) {
        throw classifyMailTransportError(err);
      }
    }

    if (!creds) {
      throw new ExternalServiceError('Gmail credentials not configured');
    }

    try {
      const sent = await this.smtpSendFn({
        user: creds.user,
        appPassword: creds.appPassword,
        from: creds.user,
        to: params.to,
        rawMime,
        messageId,
      });
      return {
        messageId: sent.messageId || messageId,
        threadId: params.threadId ?? (sent.messageId || messageId),
        transport: 'smtp',
      };
    } catch (err) {
      throw classifyMailTransportError(err);
    }
  }
}
