import {
  type AccountConnectionRecord,
  type ConnectionStatus,
  type ConnectionType,
} from '@jobpilot/shared';
import type { AuditLogger, EventBus } from '@jobpilot/core';
import type { AccountConnectionsRepository, AgentRepository } from '@jobpilot/db';
import { GOOGLE_CALENDAR_SCOPES, type GmailClient } from '@jobpilot/mail';
import type { ComposioLoggingPlugin } from '@jobpilot/plugins';

export interface StartConnectResult {
  record: AccountConnectionRecord;
  authUrl?: string;
  interactiveUrl?: string;
  instructions: string;
}

export interface Connector {
  readonly provider: string;
  readonly connectionType: ConnectionType;
  checkStatus(): Promise<AccountConnectionRecord>;
  startConnect(options?: {
    resumeTaskId?: string;
    redirectUri?: string;
  }): Promise<StartConnectResult>;
  revoke(): Promise<AccountConnectionRecord>;
}

export const PORTAL_LOGIN_URLS: Record<string, string> = {
  linkedin: 'https://www.linkedin.com/login',
  naukri: 'https://www.naukri.com/nlogin/login',
  instahyre: 'https://www.instahyre.com/login/',
  cuttshort: 'https://cutshort.io/login',
  wellfound: 'https://wellfound.com/login',
};

export interface AccountConnectionManagerDeps {
  connectionsRepo: AccountConnectionsRepository;
  agentRepo: AgentRepository;
  gmailClient: GmailClient;
  composioPlugin?: ComposioLoggingPlugin;
  auditLogger: AuditLogger;
  eventBus: EventBus;
  googleProbe?: (provider: 'google_gmail' | 'google_calendar') => Promise<{
    ok: boolean;
    expired?: boolean;
    error?: string;
  }>;
  browserSessionProbe?: (provider: string) => Promise<{
    connected: boolean;
    label?: string;
    reason?: string;
  }>;
}

export class AccountConnectionManager {
  private readonly connectors = new Map<string, Connector>();
  private readonly watchers = new Set<ReturnType<typeof setInterval>>();

  constructor(private readonly deps: AccountConnectionManagerDeps) {
    this.register(this.createGoogleConnector('google_gmail'));
    this.register(this.createGoogleConnector('google_calendar'));
    for (const portal of Object.keys(PORTAL_LOGIN_URLS)) {
      this.register(this.createBrowserPortalConnector(portal));
    }
    this.register(this.createComposioConnector());
  }

  register(connector: Connector): void {
    this.connectors.set(connector.provider, connector);
  }

  getConnector(provider: string): Connector | undefined {
    return this.connectors.get(provider);
  }

  async listConnections(): Promise<AccountConnectionRecord[]> {
    const out: AccountConnectionRecord[] = [];
    for (const connector of this.connectors.values()) {
      out.push(await connector.checkStatus());
    }
    return out;
  }

  async checkStatus(provider: string): Promise<AccountConnectionRecord> {
    const connector = this.connectors.get(provider);
    if (!connector) {
      return (
        this.deps.connectionsRepo.get(provider) ??
        this.deps.connectionsRepo.upsertState({
          provider,
          connectionType: 'browser_session',
          status: 'not_connected',
          lastError: `Unknown provider "${provider}"`,
        })
      );
    }
    return connector.checkStatus();
  }

  async startConnect(
    provider: string,
    options?: { resumeTaskId?: string; redirectUri?: string },
  ): Promise<StartConnectResult> {
    const connector = this.connectors.get(provider);
    if (!connector) {
      throw new Error(`Unsupported connection provider "${provider}"`);
    }
    const res = await connector.startConnect(options);
    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'connection.start',
      target: provider,
      payload: {
        connectionType: connector.connectionType,
        status: res.record.status,
        resumeTaskId: options?.resumeTaskId ?? null,
      },
    });
    return res;
  }

  async completeGoogleOAuth(params: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }): Promise<{ user: string; scopes: string[]; resumedTaskIds: string[] }> {
    const exchanged = await this.deps.gmailClient.exchangeOAuthCode(params);
    const hasCal = GOOGLE_CALENDAR_SCOPES.some((s) => exchanged.scopes.includes(s));

    await this.markConnected('google_gmail', {
      connectionType: 'oauth',
      accountLabel: exchanged.user,
      scopes: exchanged.scopes,
    });
    if (hasCal) {
      await this.markConnected('google_calendar', {
        connectionType: 'oauth',
        accountLabel: exchanged.user,
        scopes: exchanged.scopes,
      });
    }

    const gmailResumed = await this.resumeWaitingTasks('google_gmail');
    const calResumed = hasCal ? await this.resumeWaitingTasks('google_calendar') : [];
    const resumedTaskIds = Array.from(new Set([...gmailResumed, ...calResumed]));
    return { ...exchanged, resumedTaskIds };
  }

  async markConnected(
    provider: string,
    options?: {
      connectionType?: ConnectionType;
      accountLabel?: string | null;
      scopes?: readonly string[];
      expiresAt?: string | null;
    },
  ): Promise<{ record: AccountConnectionRecord; resumedTaskIds: string[] }> {
    const existing = this.deps.connectionsRepo.get(provider);
    const connector = this.connectors.get(provider);
    const connectionType =
      options?.connectionType ?? connector?.connectionType ?? existing?.connectionType ?? 'browser_session';

    const record = this.deps.connectionsRepo.upsertState({
      provider,
      connectionType,
      status: 'connected',
      accountLabel: options?.accountLabel ?? existing?.accountLabel ?? null,
      scopes: options?.scopes ?? existing?.scopes ?? [],
      pendingAuthUrl: null,
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      expiresAt: options?.expiresAt ?? null,
    });

    const resumedTaskIds = await this.resumeWaitingTasks(provider);
    await this.deps.auditLogger.log({
      actor: 'system',
      action: 'connection.connected',
      target: provider,
      payload: { accountLabel: record.accountLabel, resumedTaskIds },
    });
    this.deps.eventBus.emit({
      type: 'run.log',
      ts: new Date().toISOString(),
      runId: 'connections',
      level: 'info',
      stage: 'connections',
      message: `${provider} connected${resumedTaskIds.length > 0 ? ` — resumed ${resumedTaskIds.length} paused task(s)` : ''}.`,
    });
    return { record, resumedTaskIds };
  }

  async markNeedsAttention(
    provider: string,
    reason: string,
    status: 'expired' | 'needs_attention' = 'needs_attention',
  ): Promise<AccountConnectionRecord> {
    const existing = this.deps.connectionsRepo.get(provider);
    const connector = this.connectors.get(provider);
    const record = this.deps.connectionsRepo.upsertState({
      provider,
      connectionType: connector?.connectionType ?? existing?.connectionType ?? 'browser_session',
      status,
      lastCheckedAt: new Date().toISOString(),
      lastError: reason,
    });
    await this.deps.auditLogger.log({
      actor: 'system',
      action: `connection.${status}`,
      target: provider,
      payload: { reason },
    });
    return record;
  }

  async revoke(provider: string): Promise<AccountConnectionRecord> {
    const connector = this.connectors.get(provider);
    if (!connector) {
      throw new Error(`Unsupported connection provider "${provider}"`);
    }
    const record = await connector.revoke();
    await this.deps.auditLogger.log({
      actor: 'user',
      action: 'connection.revoked',
      target: provider,
    });
    return record;
  }

  async resumeWaitingTasks(provider: string): Promise<string[]> {
    const waitingTaskIds = this.deps.connectionsRepo.drainPendingTasks(provider);
    const resumed: string[] = [];
    for (const taskId of waitingTaskIds) {
      const task = this.deps.agentRepo.resumeTask(taskId, 'running');
      if (!task) continue;
      resumed.push(taskId);
      this.deps.agentRepo.enqueueNotification({
        eventType: 'task_progress',
        dedupeKey: `conn_resumed:${provider}:${taskId}:${task.usage?.resumes ?? 1}`,
        verbatimText: `${provider} is connected. Resuming task ${task.id}${task.goalText ? ` (${task.goalText.slice(0, 80)})` : ''}.`,
        metadata: { provider, taskId, status: task.status },
      });
    }
    return resumed;
  }

  /**
   * Non-blocking background watcher: checks connection state periodically without holding
   * an HTTP/chat turn open, and automatically resumes the waiting task once connected.
   */
  watchUntilConnected(
    provider: string,
    taskId: string,
    options?: { intervalMs?: number; maxChecks?: number },
  ): () => void {
    const intervalMs = Math.max(50, options?.intervalMs ?? 5_000);
    const maxChecks = Math.max(1, options?.maxChecks ?? 120);
    let checks = 0;

    const timer = setInterval(() => {
      checks += 1;
      void this.checkStatus(provider)
        .then(async (status) => {
          if (status.status === 'connected') {
            clearInterval(timer);
            this.watchers.delete(timer);
            const resumed = await this.resumeWaitingTasks(provider);
            if (!taskId && resumed.length === 0) {
              const label = status.accountLabel ? ` (${status.accountLabel})` : '';
              this.deps.agentRepo.enqueueNotification({
                eventType: 'task_progress',
                dedupeKey: `connection_ready:${provider}:${Date.now()}`,
                verbatimText: `${provider} is now connected${label}.`,
                metadata: { provider, status: status.status, accountLabel: status.accountLabel },
              });
            }
          } else if (checks >= maxChecks) {
            clearInterval(timer);
            this.watchers.delete(timer);
          }
        })
        .catch(() => {
          clearInterval(timer);
          this.watchers.delete(timer);
        });
    }, intervalMs);

    timer.unref?.();
    this.watchers.add(timer);
    return () => {
      clearInterval(timer);
      this.watchers.delete(timer);
    };
  }

  stopAllWatchers(): void {
    for (const timer of this.watchers) {
      clearInterval(timer);
    }
    this.watchers.clear();
  }

  private createGoogleConnector(provider: 'google_gmail' | 'google_calendar'): Connector {
    const composioToolkit: 'gmail' | 'googlecalendar' =
      provider === 'google_calendar' ? 'googlecalendar' : 'gmail';

    return {
      provider,
      connectionType: 'oauth',
      checkStatus: async () => {
        const stored = this.deps.connectionsRepo.get(provider);
        const oauth = this.deps.gmailClient.getOAuthConfig();
        const appPasswordCreds =
          provider === 'google_gmail' ? this.deps.gmailClient.getCredentials() : null;

        if (!oauth && !appPasswordCreds) {
          const bridge = this.deps.gmailClient.getProxyBridge();
          if (bridge?.isAvailable()) {
            try {
              const probe = await bridge.isToolkitConnected(composioToolkit);
              if (probe.connected) {
                this.deps.gmailClient.setComposioConnectedState(
                  composioToolkit,
                  true,
                  probe.accountLabel,
                );
                return this.deps.connectionsRepo.upsertState({
                  provider,
                  connectionType: 'oauth',
                  status: 'connected',
                  accountLabel: probe.accountLabel ?? `composio:${composioToolkit}`,
                  scopes: [`composio:${composioToolkit}`],
                  pendingAuthUrl: null,
                  lastCheckedAt: new Date().toISOString(),
                  lastError: null,
                });
              }
              this.deps.gmailClient.setComposioConnectedState(composioToolkit, false, null);
            } catch (err) {
              return this.deps.connectionsRepo.upsertState({
                provider,
                connectionType: 'oauth',
                status: 'needs_attention',
                lastCheckedAt: new Date().toISOString(),
                lastError: err instanceof Error ? err.message : String(err),
              });
            }
          }

          const status: ConnectionStatus =
            stored?.status === 'pending' ? 'pending' : 'not_connected';
          return this.deps.connectionsRepo.upsertState({
            provider,
            connectionType: 'oauth',
            status,
            accountLabel: null,
            scopes: [],
            lastCheckedAt: new Date().toISOString(),
          });
        }

        if (provider === 'google_calendar' && oauth) {
          const hasCalScope = GOOGLE_CALENDAR_SCOPES.some((s) => oauth.scopes.includes(s));
          if (!hasCalScope) {
            return this.deps.connectionsRepo.upsertState({
              provider,
              connectionType: 'oauth',
              status: 'needs_attention',
              accountLabel: oauth.user,
              scopes: oauth.scopes,
              lastCheckedAt: new Date().toISOString(),
              lastError: 'Google OAuth connected without calendar scopes; re-consent needed.',
            });
          }
        }

        if (oauth && this.deps.googleProbe) {
          const probe = await this.deps.googleProbe(provider);
          if (!probe.ok) {
            return this.deps.connectionsRepo.upsertState({
              provider,
              connectionType: 'oauth',
              status: probe.expired ? 'expired' : 'needs_attention',
              accountLabel: oauth.user,
              scopes: oauth.scopes,
              lastCheckedAt: new Date().toISOString(),
              lastError: probe.error ?? 'OAuth token probe failed',
            });
          }
        } else if (oauth?.expiryDate && oauth.expiryDate <= Date.now() && !oauth.refreshTokenCiphertext) {
          return this.deps.connectionsRepo.upsertState({
            provider,
            connectionType: 'oauth',
            status: 'expired',
            accountLabel: oauth.user,
            scopes: oauth.scopes,
            lastCheckedAt: new Date().toISOString(),
            expiresAt: new Date(oauth.expiryDate).toISOString(),
            lastError: 'Access token expired without refresh token',
          });
        }

        return this.deps.connectionsRepo.upsertState({
          provider,
          connectionType: 'oauth',
          status: 'connected',
          accountLabel: oauth?.user ?? appPasswordCreds?.user ?? null,
          scopes: oauth?.scopes ?? (appPasswordCreds ? ['imap', 'smtp'] : []),
          pendingAuthUrl: null,
          lastCheckedAt: new Date().toISOString(),
          lastError: null,
          expiresAt: oauth?.expiryDate ? new Date(oauth.expiryDate).toISOString() : null,
        });
      },
      startConnect: async (options) => {
        if (options?.resumeTaskId) {
          this.deps.connectionsRepo.attachPendingTask(provider, 'oauth', options.resumeTaskId);
        }
        const appCfg = this.deps.gmailClient.getStoredOAuthAppConfig();
        const bridge = this.deps.gmailClient.getProxyBridge();
        let authUrl: string | undefined;
        let status: ConnectionStatus = 'pending';
        let lastError: string | null = null;
        let instructions =
          'Open Settings -> Gmail Integration in the dashboard (or add your free COMPOSIO_API_KEY in Settings -> Plugins / .env) to connect Gmail & Calendar.';
        if (appCfg) {
          const redirectUri = options?.redirectUri ?? appCfg.redirectUri;
          const extra = provider === 'google_calendar' ? GOOGLE_CALENDAR_SCOPES : GOOGLE_CALENDAR_SCOPES;
          authUrl = this.deps.gmailClient.buildOAuthUrl(
            appCfg.clientId,
            appCfg.clientSecret,
            redirectUri,
            extra,
          );
          instructions = `Sign in via Google OAuth to grant ${provider === 'google_calendar' ? 'Gmail + Calendar' : 'Gmail'} access.`;
        } else if (bridge?.isAvailable()) {
          try {
            const auth = await bridge.authorizeToolkit(composioToolkit, options?.redirectUri);
            authUrl = auth.redirectUrl;
            instructions = `Open this Google consent link via Composio to connect ${provider === 'google_calendar' ? 'Google Calendar' : 'Gmail'}: ${authUrl}`;
          } catch (err) {
            status = 'needs_attention';
            lastError = err instanceof Error ? err.message : String(err);
            instructions = `Composio connection needs attention: ${lastError}`;
          }
        }
        const record = this.deps.connectionsRepo.upsertState({
          provider,
          connectionType: 'oauth',
          status,
          pendingAuthUrl: authUrl ?? null,
          lastCheckedAt: new Date().toISOString(),
          lastError,
        });
        return { record, authUrl, instructions };
      },
      revoke: async () => {
        if (provider === 'google_gmail') {
          this.deps.gmailClient.disconnectOAuth();
        }
        const bridge = this.deps.gmailClient.getProxyBridge();
        if (bridge?.isAvailable()) {
          await bridge.revokeToolkit(composioToolkit).catch(() => {});
          this.deps.gmailClient.setComposioConnectedState(composioToolkit, false, null);
        }
        return this.deps.connectionsRepo.upsertState({
          provider,
          connectionType: 'oauth',
          status: 'not_connected',
          accountLabel: null,
          scopes: [],
          pendingAuthUrl: null,
          lastError: null,
          expiresAt: null,
          lastCheckedAt: new Date().toISOString(),
        });
      },
    };
  }

  private createBrowserPortalConnector(provider: string): Connector {
    const loginUrl = PORTAL_LOGIN_URLS[provider] ?? '';
    return {
      provider,
      connectionType: 'browser_session',
      checkStatus: async () => {
        const stored = this.deps.connectionsRepo.get(provider);
        if (this.deps.browserSessionProbe) {
          const probe = await this.deps.browserSessionProbe(provider);
          if (probe.connected) {
            const record = this.deps.connectionsRepo.upsertState({
              provider,
              connectionType: 'browser_session',
              status: 'connected',
              accountLabel: probe.label ?? stored?.accountLabel ?? null,
              lastCheckedAt: new Date().toISOString(),
              lastError: null,
            });
            return record;
          }
          if (stored?.status === 'connected' || probe.reason) {
            return this.deps.connectionsRepo.upsertState({
              provider,
              connectionType: 'browser_session',
              status: stored?.status === 'connected' ? 'expired' : 'needs_attention',
              lastCheckedAt: new Date().toISOString(),
              lastError: probe.reason ?? 'Browser session expired or login required',
            });
          }
        }
        return (
          stored ??
          this.deps.connectionsRepo.upsertState({
            provider,
            connectionType: 'browser_session',
            status: 'not_connected',
            lastCheckedAt: new Date().toISOString(),
          })
        );
      },
      startConnect: async (options) => {
        if (options?.resumeTaskId) {
          this.deps.connectionsRepo.attachPendingTask(
            provider,
            'browser_session',
            options.resumeTaskId,
          );
        }
        const record = this.deps.connectionsRepo.upsertState({
          provider,
          connectionType: 'browser_session',
          status: 'pending',
          pendingAuthUrl: loginUrl || null,
          lastCheckedAt: new Date().toISOString(),
          lastError: null,
        });
        return {
          record,
          interactiveUrl: loginUrl || undefined,
          instructions: `Please log in manually to ${provider} inside JobPilot's persistent browser window (${loginUrl}). Passwords are never typed or stored by the agent.`,
        };
      },
      revoke: async () => {
        return this.deps.connectionsRepo.upsertState({
          provider,
          connectionType: 'browser_session',
          status: 'not_connected',
          accountLabel: null,
          pendingAuthUrl: null,
          lastError: null,
          lastCheckedAt: new Date().toISOString(),
        });
      },
    };
  }

  private createComposioConnector(): Connector {
    return {
      provider: 'composio',
      connectionType: 'plugin',
      checkStatus: async () => {
        const enabled = this.deps.composioPlugin?.isEnabled() ?? false;
        return this.deps.connectionsRepo.upsertState({
          provider: 'composio',
          connectionType: 'plugin',
          status: enabled ? 'connected' : 'not_connected',
          lastCheckedAt: new Date().toISOString(),
        });
      },
      startConnect: async () => {
        const record = this.deps.connectionsRepo.upsertState({
          provider: 'composio',
          connectionType: 'plugin',
          status: 'needs_attention',
          lastCheckedAt: new Date().toISOString(),
          lastError: 'Composio is an optional logging plugin configured via Dashboard Settings.',
        });
        return {
          record,
          instructions: 'Enable Composio and supply its optional API key in Settings -> Plugins.',
        };
      },
      revoke: async () => {
        this.deps.composioPlugin?.saveConfig({ enabled: false });
        return this.deps.connectionsRepo.upsertState({
          provider: 'composio',
          connectionType: 'plugin',
          status: 'not_connected',
          lastCheckedAt: new Date().toISOString(),
        });
      },
    };
  }
}
