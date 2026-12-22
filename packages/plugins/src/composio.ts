import { Composio } from '@composio/core';
import { ExternalServiceError, type Application, type Job } from '@jobpilot/shared';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import type { JobpilotPlugin } from './registry.js';

export interface ComposioSettings {
  enabled: boolean;
  userId: string;
  toolSlug: string;
}

/**
 * Optional Composio logging plugin (e.g. log applications to Google Sheets or Notion).
 * OFF by default; requires no keys unless enabled.
 */
export class ComposioLoggingPlugin implements JobpilotPlugin {
  readonly id = 'composio';
  readonly name = 'Composio Application Logger';

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
  ) {}

  isEnabled(): boolean {
    const enabled =
      this.settingsRepo.get<{ enabled?: boolean }>('composio_enabled')?.enabled ?? false;
    return enabled && Boolean(this.getApiKey());
  }

  hasApiKey(): boolean {
    return Boolean(this.getApiKey());
  }

  getApiKeyValue(): string | null {
    return this.getApiKey();
  }

  getUserId(): string {
    const cfg = this.settingsRepo.get<Partial<ComposioSettings>>('composio_config');
    return cfg?.userId?.trim() || 'jobpilot-owner';
  }

  private getApiKey(): string | null {
    const enc = this.settingsRepo.get<{ ciphertext?: string }>('composio_api_key');
    if (enc?.ciphertext) return this.vault.decrypt(enc.ciphertext);
    return process.env.COMPOSIO_API_KEY || null;
  }

  saveConfig(input: {
    enabled: boolean;
    apiKey?: string;
    userId?: string;
    toolSlug?: string;
  }): void {
    this.settingsRepo.set('composio_enabled', { enabled: input.enabled });
    if (input.apiKey && input.apiKey.trim()) {
      this.settingsRepo.set('composio_api_key', {
        ciphertext: this.vault.encrypt(input.apiKey.trim()),
      });
    }
    const existing = this.settingsRepo.get<Partial<ComposioSettings>>('composio_config');
    this.settingsRepo.set('composio_config', {
      userId: input.userId ?? existing?.userId ?? 'default',
      toolSlug: input.toolSlug ?? existing?.toolSlug ?? 'GOOGLESHEETS_BATCH_UPDATE',
    });
  }

  async onApplicationRecorded(event: { application: Application; job: Job }): Promise<void> {
    const apiKey = this.getApiKey();
    if (!apiKey || !this.isEnabled()) return;

    const cfg = this.settingsRepo.get<Partial<ComposioSettings>>('composio_config');
    const toolSlug = cfg?.toolSlug ?? 'GOOGLESHEETS_BATCH_UPDATE';
    const userId = cfg?.userId ?? 'default';

    const composio = new Composio({ apiKey });
    await composio.tools.execute(toolSlug, {
      userId,
      dangerouslySkipVersionCheck: true,
      arguments: {
        jobId: event.job.id,
        company: event.job.company,
        title: event.job.title,
        url: event.job.url,
        mode: event.application.mode,
        status: event.application.status,
        submittedAt: event.application.submittedAt ?? new Date().toISOString(),
      },
    });
  }
}

export interface ComposioSessionLike {
  sessionId: string;
  authorize(
    toolkit: string,
    options?: { callbackUrl?: string },
  ): Promise<{ id: string; redirectUrl?: string | null }>;
  toolkits(options?: { toolkits?: string[] }): Promise<{
    items: Array<{
      slug: string;
      connection?: {
        isActive: boolean;
        connectedAccount?: { id?: string; status?: string };
      };
    }>;
  }>;
  proxyExecute(params: {
    toolkit: string;
    endpoint: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    body?: unknown;
    parameters?: Array<{ name: string; value: string | number; in: 'query' | 'header' }>;
  }): Promise<
    | { resultType: 'completed'; status: number; data?: unknown }
    | { resultType: 'blocked'; message: string }
  >;
}

export interface ComposioClientLike {
  sessions: {
    create(
      userId: string,
      config?: { toolkits?: string[]; manageConnections?: boolean },
    ): Promise<ComposioSessionLike>;
    use(id: string): Promise<ComposioSessionLike>;
  };
  connectedAccounts: {
    delete(nanoid: string): Promise<unknown>;
  };
}

/**
 * Manages Composio Tool Router sessions for Gmail + Google Calendar OAuth
 * and proxies authenticated Google REST calls through Composio's managed auth layer.
 */
export class ComposioGoogleBridge {
  private readonly createClient: (apiKey: string) => ComposioClientLike;

  constructor(
    private readonly plugin: ComposioLoggingPlugin,
    private readonly settingsRepo: SettingsRepository,
    createClient?: (apiKey: string) => ComposioClientLike,
  ) {
    this.createClient =
      createClient ?? ((apiKey) => new Composio({ apiKey }) as unknown as ComposioClientLike);
  }

  isAvailable(): boolean {
    return this.plugin.hasApiKey();
  }

  private getClient(): ComposioClientLike {
    const apiKey = this.plugin.getApiKeyValue()?.trim();
    if (!apiKey) {
      throw new ExternalServiceError(
        'Composio API key is not configured. Add COMPOSIO_API_KEY in .env or Settings -> Plugins.',
      );
    }
    if (apiKey.startsWith('ck_') || apiKey.startsWith('uak_')) {
      const prefix = apiKey.slice(0, 4);
      throw new ExternalServiceError(
        `Invalid Composio key type ("${prefix}..."): Consumer/User keys do not authenticate @composio/core sessions. Use a Project API key starting with "ak_" from Composio Dashboard -> Project Settings -> API Keys.`,
      );
    }
    return this.createClient(apiKey);
  }

  private async getOrCreateSession(forceNew = false): Promise<ComposioSessionLike> {
    const client = this.getClient();
    const userId = this.plugin.getUserId();
    const stored = this.settingsRepo.get<{ sessionId?: string; userId?: string }>(
      'composio_google_session',
    );
    if (!forceNew && stored?.sessionId && stored.userId === userId) {
      try {
        return await client.sessions.use(stored.sessionId);
      } catch {
        // Session expired or deleted upstream; recreate cleanly below.
      }
    }
    const created = await client.sessions.create(userId, {
      toolkits: ['gmail', 'googlecalendar'],
      manageConnections: true,
    });
    this.settingsRepo.set('composio_google_session', {
      sessionId: created.sessionId,
      userId,
      updatedAt: new Date().toISOString(),
    });
    return created;
  }

  async isToolkitConnected(toolkit: 'gmail' | 'googlecalendar'): Promise<{
    connected: boolean;
    accountLabel?: string | null;
    error?: string | null;
  }> {
    if (!this.isAvailable()) {
      return { connected: false, error: 'Composio API key not configured' };
    }
    const session = await this.getOrCreateSession();
    const res = await session.toolkits({ toolkits: [toolkit] });
    const match = res.items.find((i) => i.slug.toLowerCase() === toolkit);
    const active = Boolean(match?.connection?.isActive);
    if (!active) {
      return { connected: false };
    }

    let accountLabel: string | null = null;
    if (toolkit === 'gmail') {
      try {
        const prof = await session.proxyExecute({
          toolkit: 'gmail',
          endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
          method: 'GET',
        });
        if (prof.resultType === 'completed' && prof.status < 400) {
          accountLabel = ((prof.data ?? {}) as { emailAddress?: string }).emailAddress ?? null;
        }
      } catch {
        // Ignore non-fatal profile read failure if toolkit connection itself is active
      }
    }
    return {
      connected: true,
      accountLabel: accountLabel ?? `composio:${toolkit}`,
    };
  }

  async authorizeToolkit(
    toolkit: 'gmail' | 'googlecalendar',
    callbackUrl?: string,
  ): Promise<{ redirectUrl: string; connectionId: string }> {
    const session = await this.getOrCreateSession();
    const req = await session.authorize(
      toolkit,
      callbackUrl ? { callbackUrl } : undefined,
    );
    if (!req.redirectUrl) {
      throw new ExternalServiceError(
        `Composio did not return an authorization redirect URL for ${toolkit}.`,
      );
    }
    return {
      redirectUrl: req.redirectUrl,
      connectionId: req.id,
    };
  }

  async revokeToolkit(toolkit: 'gmail' | 'googlecalendar'): Promise<void> {
    if (!this.isAvailable()) return;
    const client = this.getClient();
    const session = await this.getOrCreateSession();
    const res = await session.toolkits({ toolkits: [toolkit] });
    const match = res.items.find((i) => i.slug.toLowerCase() === toolkit);
    const connectedAccountId = match?.connection?.connectedAccount?.id;
    if (connectedAccountId) {
      await client.connectedAccounts.delete(connectedAccountId);
    }
  }

  async proxyExecute(params: {
    toolkit: 'gmail' | 'googlecalendar';
    endpoint: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    body?: unknown;
    parameters?: Array<{ name: string; value: string | number; in: 'query' | 'header' }>;
  }): Promise<{ status: number; data: unknown }> {
    let session = await this.getOrCreateSession();
    let res: Awaited<ReturnType<ComposioSessionLike['proxyExecute']>>;
    try {
      res = await session.proxyExecute(params);
    } catch {
      session = await this.getOrCreateSession(true);
      res = await session.proxyExecute(params);
    }
    if (res.resultType === 'blocked') {
      throw new ExternalServiceError(`Composio blocked ${params.toolkit} call: ${res.message}`);
    }
    return {
      status: res.status,
      data: res.data ?? {},
    };
  }
}
