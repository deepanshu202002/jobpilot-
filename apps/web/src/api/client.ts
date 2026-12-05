import type {
  AnswerBankEntry,
  AnswerBankInput,
  Application,
  Approval,
  AuditLogEntry,
  AuthLoginInput,
  AuthMe,
  EmailRecord,
  EmailTemplate,
  EmailTemplateInput,
  ErrorEnvelope,
  FactInput,
  FactKind,
  Job,
  JobScore,
  JobStatus,
  Outreach,
  Profile,
  ProfileFact,
  ProfileInput,
  ProfilePreferences,
  ProviderConfig,
  ProviderConfigInput,
  ProviderUsage,
  Resume,
  RunRecord,
  SetupStatus,
  TailoredDocument,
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

  listProviderModels: (id: string) =>
    request<{ ok: boolean; models: string[]; message?: string }>(
      `/providers/${encodeURIComponent(id)}/models`,
    ),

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

  getResumes: () => request<{ resumes: Resume[] }>('/resumes'),

  uploadResume: (formData: FormData) =>
    request<{
      resume: Resume;
      factsExtracted: number;
      usedFallbackParser: boolean;
      parserError?: string;
    }>('/resumes', {
      method: 'POST',
      body: formData,
    }),

  updateResume: (id: string, patch: { roleTag?: string; label?: string; isDefault?: boolean }) =>
    request<{ resume: Resume }>(`/resumes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteResume: (id: string) =>
    request<{ deleted: boolean }>(`/resumes/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  reparseResume: (id: string) =>
    request<{
      resume: Resume;
      factsExtracted: number;
      usedFallbackParser: boolean;
      parserError?: string;
    }>(`/resumes/${encodeURIComponent(id)}/reparse`, { method: 'POST' }),

  getFacts: (kind?: FactKind) =>
    request<{ facts: ProfileFact[] }>(kind ? `/facts?kind=${encodeURIComponent(kind)}` : '/facts'),

  createFact: (input: FactInput) =>
    request<{ fact: ProfileFact }>('/facts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateFact: (id: string, patch: Partial<FactInput>) =>
    request<{ fact: ProfileFact }>(`/facts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteFact: (id: string) =>
    request<{ deleted: boolean }>(`/facts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getJobs: (params?: {
    status?: JobStatus;
    source?: string;
    minScore?: number;
    search?: string;
    sortBy?: string;
    sortDir?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.source) sp.set('source', params.source);
    if (params?.minScore !== undefined) sp.set('minScore', String(params.minScore));
    if (params?.search) sp.set('search', params.search);
    if (params?.sortBy) sp.set('sortBy', params.sortBy);
    if (params?.sortDir) sp.set('sortDir', params.sortDir);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.pageSize) sp.set('pageSize', String(params.pageSize));
    const qs = sp.toString();
    return request<{
      items: Array<Job & { latestScore: JobScore | null }>;
      total: number;
      page: number;
      pageSize: number;
    }>(qs ? `/jobs?${qs}` : '/jobs');
  },

  getJob: (id: string) =>
    request<{
      job: Job;
      latestScore: JobScore | null;
      chosenResume: Resume | null;
      tailoredDocument: (TailoredDocument & { isStale?: boolean }) | null;
      approval: Approval | null;
      application: Application | null;
    }>(`/jobs/${encodeURIComponent(id)}`),

  scoreJob: (id: string) =>
    request<{ job: Job; score: JobScore }>(`/jobs/${encodeURIComponent(id)}/score`, {
      method: 'POST',
    }),

  skipJob: (id: string) =>
    request<{ job: Job }>(`/jobs/${encodeURIComponent(id)}/skip`, {
      method: 'POST',
    }),

  tailorJob: (id: string) =>
    request<{ tailoredDocument: TailoredDocument; violations: string[] }>(
      `/jobs/${encodeURIComponent(id)}/tailor`,
      { method: 'POST' },
    ),

  requestJobApproval: (id: string) =>
    request<{ approval: Approval }>(`/jobs/${encodeURIComponent(id)}/request-approval`, {
      method: 'POST',
    }),

  getApprovals: (status?: Approval['status']) =>
    request<{
      approvals: Array<Approval & { job: Job | null; score: JobScore | null }>;
    }>(status ? `/approvals?status=${encodeURIComponent(status)}` : '/approvals'),

  decideApproval: (id: string, decision: 'approved' | 'skipped') =>
    request<{ approval: Approval }>(`/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),

  getConnections: () =>
    request<{
      telegram: { hasToken: boolean; chatId: string | null; running: boolean };
      gmail: { configured: boolean; user: string | null };
      linkedin: { enabled: boolean };
      inkbox: { enabled: boolean };
      composio: { enabled: boolean };
    }>('/connections'),

  linkTelegram: (body: { botToken: string; chatId?: string }) =>
    request<{ ok: boolean; botUsername?: string }>('/connections/telegram/link', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getApplications: () =>
    request<{ applications: Array<Application & { job: Job | null }> }>('/applications'),

  applyToJob: (id: string) =>
    request<{ application: Application }>(`/jobs/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
    }),

  getAnswers: () => request<{ answers: AnswerBankEntry[] }>('/answers'),

  createAnswer: (input: AnswerBankInput) =>
    request<{ answer: AnswerBankEntry }>('/answers', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateAnswer: (id: string, patch: Partial<AnswerBankInput>) =>
    request<{ answer: AnswerBankEntry }>(`/answers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteAnswer: (id: string) =>
    request<{ deleted: boolean }>(`/answers/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  openBrowserLogin: (url: string) =>
    request<{ opened: boolean; url: string }>('/connections/browser/open-login', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  testGmail: (body?: { user?: string; appPassword?: string }) =>
    request<{ ok: boolean; message: string; fixHint?: string }>('/connections/gmail/test', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  getTemplates: () => request<{ templates: EmailTemplate[] }>('/templates'),

  createTemplate: (input: EmailTemplateInput) =>
    request<{ template: EmailTemplate }>('/templates', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  deleteTemplate: (id: string) =>
    request<{ deleted: boolean }>(`/templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getOutreach: () => request<{ outreach: Array<Outreach & { job: Job | null }> }>('/outreach'),

  draftOutreach: (jobId: string, body: { toEmail: string; templateId?: string }) =>
    request<{ outreach: Outreach; subject: string; body: string }>(
      `/jobs/${encodeURIComponent(jobId)}/outreach`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  decideOutreach: (id: string, decision: 'approved' | 'discarded') =>
    request<{ outreach: Outreach }>(`/outreach/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),

  getEmails: () => request<{ emails: EmailRecord[]; dailySummary: string }>('/emails'),

  syncEmails: () =>
    request<{ synced: number; emails: EmailRecord[] }>('/emails/sync', { method: 'POST' }),

  toggleLinkedIn: (enabled: boolean) =>
    request<{ enabled: boolean }>('/connections/linkedin', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  configurePlugin: (body: {
    plugin: 'inkbox' | 'composio';
    enabled: boolean;
    apiKey?: string;
    agentHandle?: string;
    recipientEmail?: string;
    toolSlug?: string;
  }) =>
    request<{ plugin: string; enabled: boolean }>('/connections/plugins', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  getSources: () =>
    request<{
      sources: Array<{ id: string; name: string; allowedHosts: string[] }>;
      enabledSources: string[];
      config: {
        greenhouseBoards: string[];
        leverSites: string[];
        ashbyBoards: string[];
        adzunaCountry?: string;
        adzunaQueries: string[];
      };
    }>('/sources'),

  saveSourcesConfig: (config: {
    greenhouseBoards: string[];
    leverSites: string[];
    ashbyBoards: string[];
    adzunaCountry?: string;
    adzunaQueries: string[];
  }) =>
    request<{ config: unknown }>('/sources/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
};
