import crypto from 'node:crypto';
import { and, desc, eq, lte } from 'drizzle-orm';
import type { SecretsVault } from '@jobpilot/core';
import {
  ForbiddenError,
  GOOGLE_ACCOUNT_SITE_KEY,
  NotFoundError,
  ValidationError,
  type CredentialAuthType,
  type CredentialLoginOutcome,
  type GoogleAccountInput,
  type GoogleAccountSummary,
  type SiteCredentialInput,
  type SiteCredentialSummary,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { encryptedBrowserSessions, siteCredentials } from '../schema.js';

export function normalizeCredentialDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) throw new ValidationError('Website domain is required');
  if (trimmed.includes('://')) {
    return new URL(trimmed).hostname.toLowerCase();
  }
  return trimmed.replace(/\/.*$/, '').replace(/:\d+$/, '');
}

export function maskCredentialUsername(username: string): string {
  const trimmed = username.trim();
  if (!trimmed) return '***';
  const at = trimmed.indexOf('@');
  if (at > 0) {
    const local = trimmed.slice(0, at);
    const domain = trimmed.slice(at + 1);
    const visible = local.length <= 2 ? local[0] ?? '*' : `${local[0]}***${local[local.length - 1]}`;
    return `${visible}@${domain}`;
  }
  if (trimmed.length <= 3) return `${trimmed[0] ?? '*'}***`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

export function isDomainAllowedForCredential(
  targetUrlOrHost: string,
  primaryDomain: string,
  allowedDomains: readonly string[],
): boolean {
  let host: string;
  try {
    host = targetUrlOrHost.includes('://')
      ? new URL(targetUrlOrHost).hostname.toLowerCase()
      : normalizeCredentialDomain(targetUrlOrHost);
  } catch {
    return false;
  }
  const candidates = [primaryDomain, ...allowedDomains]
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  return candidates.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export interface DecryptedSiteCredential {
  id: string;
  userId: string;
  siteKey: string;
  label: string;
  domain: string;
  allowedDomains: string[];
  loginUrl: string;
  username: string;
  password: string | null;
  authType: CredentialAuthType;
}

export class CredentialsVaultRepository {
  constructor(
    private readonly db: JobpilotDb,
    private readonly vault: SecretsVault,
    private readonly registerRedactedSecret?: (secret: string) => void,
  ) {}

  saveCredential(userId: string, input: SiteCredentialInput): SiteCredentialSummary {
    const cleanUser = userId.trim();
    if (!cleanUser) throw new ValidationError('userId is required');
    const siteKey = input.siteKey.trim().toLowerCase();
    const domain = normalizeCredentialDomain(input.domain);
    const allowedDomains = Array.from(
      new Set([domain, ...input.allowedDomains.map(normalizeCredentialDomain)]),
    );
    const cleanLoginUrl = (input.loginUrl ?? '').trim();
    if (cleanLoginUrl) {
      const loginHost = normalizeCredentialDomain(cleanLoginUrl);
      if (!isDomainAllowedForCredential(loginHost, domain, allowedDomains)) {
        throw new ValidationError(
          `Login URL host "${loginHost}" must match domain "${domain}" or allowedDomains`,
        );
      }
    }

    const existing = this.db
      .select()
      .from(siteCredentials)
      .where(and(eq(siteCredentials.userId, cleanUser), eq(siteCredentials.siteKey, siteKey)))
      .get();

    if (
      (input.authType === 'password' || input.authType === 'google_account') &&
      !input.password &&
      !existing?.passwordCiphertext
    ) {
      throw new ValidationError('Password is required for this login');
    }

    this.registerRedactedSecret?.(input.username);
    if (input.password) {
      this.registerRedactedSecret?.(input.password);
    }

    const now = new Date().toISOString();
    const usernameCiphertext = this.vault.encrypt(input.username);
    const usernameMasked = maskCredentialUsername(input.username);
    const passwordCiphertext =
      input.authType === 'google_oauth'
        ? null
        : input.password
          ? this.vault.encrypt(input.password)
          : (existing?.passwordCiphertext ?? null);

    if (existing) {
      this.db
        .update(siteCredentials)
        .set({
          label: input.label.trim(),
          domain,
          allowedDomainsJson: JSON.stringify(allowedDomains),
          loginUrl: cleanLoginUrl,
          usernameCiphertext,
          usernameMasked,
          passwordCiphertext,
          authType: input.authType,
          updatedAt: now,
        })
        .where(and(eq(siteCredentials.id, existing.id), eq(siteCredentials.userId, cleanUser)))
        .run();
      return this.getSummary(cleanUser, siteKey)!;
    }

    const id = `cred_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    this.db
      .insert(siteCredentials)
      .values({
        id,
        userId: cleanUser,
        siteKey,
        label: input.label.trim(),
        domain,
        allowedDomainsJson: JSON.stringify(allowedDomains),
        loginUrl: cleanLoginUrl,
        usernameCiphertext,
        usernameMasked,
        passwordCiphertext,
        authType: input.authType,
        lastUsedAt: null,
        lastLoginStatus: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    return this.getSummary(cleanUser, siteKey)!;
  }

  listByUser(userId: string): SiteCredentialSummary[] {
    this.purgeExpiredSessions();
    const cleanUser = userId.trim();
    const rows = this.db
      .select()
      .from(siteCredentials)
      .where(eq(siteCredentials.userId, cleanUser))
      .orderBy(desc(siteCredentials.updatedAt))
      .all();

    return rows.map((row) => this.mapSummary(cleanUser, row));
  }

  listOtherSiteCredentials(userId: string): SiteCredentialSummary[] {
    return this.listByUser(userId).filter((c) => c.siteKey !== GOOGLE_ACCOUNT_SITE_KEY);
  }

  saveGoogleAccount(userId: string, input: GoogleAccountInput): GoogleAccountSummary {
    const summary = this.saveCredential(userId, {
      siteKey: GOOGLE_ACCOUNT_SITE_KEY,
      label: 'Google Account',
      domain: 'accounts.google.com',
      allowedDomains: ['accounts.google.com'],
      loginUrl: 'https://accounts.google.com/',
      username: input.email,
      password: input.password,
      authType: 'google_account',
    });
    return {
      saved: true,
      emailMasked: summary.usernameMasked,
      hasPassword: summary.hasPassword,
      lastUsedAt: summary.lastUsedAt,
      lastLoginStatus: summary.lastLoginStatus,
      updatedAt: summary.updatedAt,
    };
  }

  getGoogleAccountSummary(userId: string): GoogleAccountSummary | null {
    const summary = this.getSummary(userId, GOOGLE_ACCOUNT_SITE_KEY);
    if (!summary) return null;
    return {
      saved: true,
      emailMasked: summary.usernameMasked,
      hasPassword: summary.hasPassword,
      lastUsedAt: summary.lastUsedAt,
      lastLoginStatus: summary.lastLoginStatus,
      updatedAt: summary.updatedAt,
    };
  }

  removeGoogleAccount(userId: string): boolean {
    return this.deleteCredential(userId, GOOGLE_ACCOUNT_SITE_KEY);
  }

  async withDecryptedGoogleAccount<T>(
    userId: string,
    fn: (cred: DecryptedSiteCredential) => Promise<T>,
  ): Promise<T> {
    return this.withDecryptedCredential(userId, GOOGLE_ACCOUNT_SITE_KEY, fn);
  }

  getSummary(userId: string, siteOrIdOrDomain: string): SiteCredentialSummary | null {
    const row = this.findRow(userId.trim(), siteOrIdOrDomain);
    if (!row) return null;
    return this.mapSummary(userId.trim(), row);
  }

  /**
   * Resolves a credential by siteKey, id, or domain ONLY for the owning user.
   * Never exposes credentials belonging to another userId.
   */
  resolveForSite(userId: string, siteOrUrlOrDomain: string): SiteCredentialSummary | null {
    const cleanUser = userId.trim();
    const direct = this.findRow(cleanUser, siteOrUrlOrDomain);
    if (direct) return this.mapSummary(cleanUser, direct);

    let host: string;
    try {
      host = normalizeCredentialDomain(siteOrUrlOrDomain);
    } catch {
      return null;
    }

    const rows = this.db
      .select()
      .from(siteCredentials)
      .where(eq(siteCredentials.userId, cleanUser))
      .all();

    for (const row of rows) {
      const allowed = JSON.parse(row.allowedDomainsJson || '[]') as string[];
      if (isDomainAllowedForCredential(host, row.domain, allowed)) {
        return this.mapSummary(cleanUser, row);
      }
    }
    return null;
  }

  deleteCredential(userId: string, siteOrId: string): boolean {
    const cleanUser = userId.trim();
    const row = this.findRow(cleanUser, siteOrId);
    if (!row) {
      const existsOtherUser = this.db
        .select({ id: siteCredentials.id })
        .from(siteCredentials)
        .where(eq(siteCredentials.id, siteOrId))
        .get();
      if (existsOtherUser) {
        throw new ForbiddenError('Cannot delete credential belonging to another user');
      }
      return false;
    }
    this.clearSessionState(cleanUser, row.siteKey);
    const res = this.db
      .delete(siteCredentials)
      .where(and(eq(siteCredentials.id, row.id), eq(siteCredentials.userId, cleanUser)))
      .run();
    return res.changes > 0;
  }

  recordLoginOutcome(
    userId: string,
    siteKey: string,
    outcome: CredentialLoginOutcome,
  ): void {
    const now = new Date().toISOString();
    this.db
      .update(siteCredentials)
      .set({
        lastUsedAt: now,
        lastLoginStatus: outcome,
        updatedAt: now,
      })
      .where(
        and(
          eq(siteCredentials.userId, userId.trim()),
          eq(siteCredentials.siteKey, siteKey.trim().toLowerCase()),
        ),
      )
      .run();
  }

  /**
   * Trusted backend broker-only helper. Decrypts credential inside memory for the callback
   * duration, registers both secrets for redaction in logs/errors, and verifies ownership.
   */
  async withDecryptedCredential<T>(
    userId: string,
    siteOrIdOrUrl: string,
    fn: (cred: DecryptedSiteCredential) => Promise<T>,
  ): Promise<T> {
    const cleanUser = userId.trim();
    const summary = this.resolveForSite(cleanUser, siteOrIdOrUrl);
    if (!summary) {
      const byId = this.db
        .select({ id: siteCredentials.id, userId: siteCredentials.userId })
        .from(siteCredentials)
        .where(eq(siteCredentials.id, siteOrIdOrUrl))
        .get();
      if (byId && byId.userId !== cleanUser) {
        throw new ForbiddenError('Cross-user credential access denied');
      }
      throw new NotFoundError(`No saved credentials found for "${siteOrIdOrUrl}"`);
    }

    const row = this.findRow(cleanUser, summary.id);
    if (!row || row.userId !== cleanUser) {
      throw new ForbiddenError('Cross-user credential access denied');
    }

    let username = this.vault.decrypt(row.usernameCiphertext);
    let password = row.passwordCiphertext ? this.vault.decrypt(row.passwordCiphertext) : null;
    this.registerRedactedSecret?.(username);
    if (password) this.registerRedactedSecret?.(password);

    const cred: DecryptedSiteCredential = {
      id: row.id,
      userId: row.userId,
      siteKey: row.siteKey,
      label: row.label,
      domain: row.domain,
      allowedDomains: JSON.parse(row.allowedDomainsJson || '[]') as string[],
      loginUrl: row.loginUrl,
      username,
      password,
      authType: row.authType as CredentialAuthType,
    };

    try {
      return await fn(cred);
    } finally {
      username = '';
      password = null;
      cred.username = '';
      cred.password = null;
    }
  }

  // -------------------- Encrypted Browser Session State --------------------

  saveSessionState(
    userId: string,
    siteKey: string,
    storageStateJson: string,
    ttlMs = 7 * 24 * 3600 * 1000,
  ): { expiresAt: string } {
    const cleanUser = userId.trim();
    const cleanSite = siteKey.trim().toLowerCase();
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(60_000, ttlMs)).toISOString();
    const ciphertext = this.vault.encrypt(storageStateJson);

    const existing = this.db
      .select({ id: encryptedBrowserSessions.id })
      .from(encryptedBrowserSessions)
      .where(
        and(
          eq(encryptedBrowserSessions.userId, cleanUser),
          eq(encryptedBrowserSessions.siteKey, cleanSite),
        ),
      )
      .get();

    if (existing) {
      this.db
        .update(encryptedBrowserSessions)
        .set({
          storageStateCiphertext: ciphertext,
          expiresAt,
          lastAccessedAt: now,
          updatedAt: now,
        })
        .where(eq(encryptedBrowserSessions.id, existing.id))
        .run();
    } else {
      this.db
        .insert(encryptedBrowserSessions)
        .values({
          id: `bsess_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
          userId: cleanUser,
          siteKey: cleanSite,
          storageStateCiphertext: ciphertext,
          expiresAt,
          lastAccessedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
    return { expiresAt };
  }

  loadValidSessionState(userId: string, siteKey: string): string | null {
    this.purgeExpiredSessions();
    const cleanUser = userId.trim();
    const cleanSite = siteKey.trim().toLowerCase();
    const row = this.db
      .select()
      .from(encryptedBrowserSessions)
      .where(
        and(
          eq(encryptedBrowserSessions.userId, cleanUser),
          eq(encryptedBrowserSessions.siteKey, cleanSite),
        ),
      )
      .get();
    if (!row) return null;
    if (Date.parse(row.expiresAt) <= Date.now()) {
      this.clearSessionState(cleanUser, cleanSite);
      return null;
    }
    this.db
      .update(encryptedBrowserSessions)
      .set({ lastAccessedAt: new Date().toISOString() })
      .where(eq(encryptedBrowserSessions.id, row.id))
      .run();
    return this.vault.decrypt(row.storageStateCiphertext);
  }

  clearSessionState(userId: string, siteKey: string): boolean {
    const res = this.db
      .delete(encryptedBrowserSessions)
      .where(
        and(
          eq(encryptedBrowserSessions.userId, userId.trim()),
          eq(encryptedBrowserSessions.siteKey, siteKey.trim().toLowerCase()),
        ),
      )
      .run();
    return res.changes > 0;
  }

  purgeExpiredSessions(nowIso = new Date().toISOString()): number {
    const res = this.db
      .delete(encryptedBrowserSessions)
      .where(lte(encryptedBrowserSessions.expiresAt, nowIso))
      .run();
    return res.changes;
  }

  private findRow(userId: string, siteOrIdOrKey: string) {
    const needle = siteOrIdOrKey.trim();
    const byId = this.db
      .select()
      .from(siteCredentials)
      .where(and(eq(siteCredentials.userId, userId), eq(siteCredentials.id, needle)))
      .get();
    if (byId) return byId;

    return (
      this.db
        .select()
        .from(siteCredentials)
        .where(
          and(eq(siteCredentials.userId, userId), eq(siteCredentials.siteKey, needle.toLowerCase())),
        )
        .get() ?? null
    );
  }

  private mapSummary(
    userId: string,
    row: typeof siteCredentials.$inferSelect,
  ): SiteCredentialSummary {
    const sess = this.db
      .select({
        expiresAt: encryptedBrowserSessions.expiresAt,
      })
      .from(encryptedBrowserSessions)
      .where(
        and(
          eq(encryptedBrowserSessions.userId, userId),
          eq(encryptedBrowserSessions.siteKey, row.siteKey),
        ),
      )
      .get();
    const hasActiveSession = Boolean(sess && Date.parse(sess.expiresAt) > Date.now());
    return {
      id: row.id,
      userId: row.userId,
      siteKey: row.siteKey,
      label: row.label,
      domain: row.domain,
      allowedDomains: JSON.parse(row.allowedDomainsJson || '[]') as string[],
      loginUrl: row.loginUrl,
      usernameMasked: row.usernameMasked,
      hasPassword: Boolean(row.passwordCiphertext),
      authType: row.authType as CredentialAuthType,
      hasActiveSession,
      sessionExpiresAt: hasActiveSession ? (sess?.expiresAt ?? null) : null,
      lastUsedAt: row.lastUsedAt ?? null,
      lastLoginStatus: (row.lastLoginStatus as CredentialLoginOutcome | null) ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
