import type {
  AuditLogEntry,
  AuthLoginInput,
  AuthMe,
  ErrorEnvelope,
  Profile,
  ProfileInput,
  ProfilePreferences,
  ProviderConfig,
  ProviderConfigInput,
  ProviderUsage,
  RunRecord,
  SetupStatus,
} from '@jobpilot/shared';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const headers: Record<string, string> = isFormData ? {} : { 'Content-Type': 'application/json' };

  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });

  if (!res.ok) {
    let parsed: ErrorEnvelope | null = null;
    try {
      parsed = (await res.json()) as ErrorEnvelope;
    } catch {
      // ignore non-JSON errors
    }
    throw new ApiError(
      parsed?.error.code ?? 'HTTP_ERROR',
      parsed?.error.message ?? `Request failed with status ${res.status}`,
      res.status,
      parsed?.error.details,
    );
  }

  return (await res.json()) as T;
}

export const apiClient = {
  getHealth: () =>
    request<{
      status: string;
      dbOk: boolean;
      uptimeSeconds: number;
      runActive: boolean;
      activeRunId: string | null;
    }>('/health'),

  login: (body: AuthLoginInput) =>
    request<AuthMe>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  logout: () =>
    request<{ ok: boolean }>('/auth/logout', {
      method: 'POST',
    }),

  me: () => request<AuthMe>('/auth/me'),

  getSetupStatus: () => request<SetupStatus>('/setup/status'),

  completeSetup: () => request<{ completed: boolean }>('/setup/complete', { method: 'POST' }),

  getProviders: () => request<{ providers: ProviderConfig[] }>('/providers'),

  saveProvider: (input: ProviderConfigInput) =>
    request<{ provider: ProviderConfig }>('/providers', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  testProvider: (id: string) =>
    request<{
      ok: boolean;
      providerId: string;
      model: string;
      latencyMs: number;
      message: string;
      fixHint?: string;
    }>(`/providers/${encodeURIComponent(id)}/test`, { method: 'POST' }),

  getProviderUsage: (day?: string) =>
    request<{ usage: ProviderUsage[] }>(
      day ? `/providers/usage?day=${encodeURIComponent(day)}` : '/providers/usage',
    ),

  getProfile: () => request<{ profile: Profile | null }>('/profile'),

  saveProfile: (input: ProfileInput) =>
    request<{ profile: Profile }>('/profile', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  getPreferences: () => request<{ preferences: ProfilePreferences }>('/preferences'),

  savePreferences: (prefs: ProfilePreferences) =>
    request<{ preferences: ProfilePreferences }>('/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    }),

  getRuns: () =>
    request<{
      runs: RunRecord[];
      scheduler: Array<{ name: string; cron: string; nextRunAt: string | null; running: boolean }>;
      activeRunId: string | null;
    }>('/runs'),

  triggerRun: () =>
    request<{ runId?: string; run?: RunRecord }>('/runs', {
      method: 'POST',
    }),

  getAudit: (limit = 100) => request<{ entries: AuditLogEntry[] }>(`/audit?limit=${limit}`),

  getMetrics: () =>
    request<{
      uptimeSeconds: number;
      jobsByStatus: Record<string, number>;
      pendingApprovals: number;
      providerUsageToday: ProviderUsage[];
      sseClients: number;
      runActive: boolean;
    }>('/metrics'),

  exportData: () => request<Record<string, unknown>>('/data/export', { method: 'POST' }),

  wipeData: () =>
    request<{ wiped: boolean; newPasscode: string | null }>('/data/wipe', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'WIPE_ALL_DATA' }),
    }),
};
