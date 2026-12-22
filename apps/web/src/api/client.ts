import type {
  AnswerBankEntry,
  AnswerBankInput,
  Application,
  Approval,
  AuditLogEntry,
  AuthLoginInput,
  AuthMe,
  AutomationRuleRecord,
  StandingInstruction,
  CandidateProfileInsight,
  CompanyContextFact,
  CompanyRecord,
  Contact,
  EmailRecord,
  EmailTemplate,
  EmailTemplateInput,
  ErrorEnvelope,
  ExperienceFilterRange,
  FactInput,
  FactKind,
  GoogleAccountInput,
  GoogleAccountSummary,
  GoogleSessionPolicy,
  Job,
  JobScore,
  JobStatus,
  LlmNetworkConfig,
  ManualContactInput,
  MatchTier,
  Outreach,
  OutreachAttachment,
  OutreachEvent,
  OutreachKind,
  OutreachTone,
  PermissionCapability,
  PermissionGrant,
  SiteCredentialInput,
  SiteCredentialSummary,
  SiteLoginResult,
  Profile,
  ProfileFact,
  ProfileInput,
  ProfilePreferences,
  ProviderConfig,
  ProviderConfigInput,
  ProviderHealth,
  ProviderUsage,
  Resume,
  RunRecord,
  SetupStatus,
  SuppressionEntry,
  SuppressionInput,
  TrustProfile,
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

  getProviders: () =>
    request<{
      providers: ProviderConfig[];
      health?: Record<string, ProviderHealth>;
      networkConfig?: LlmNetworkConfig;
    }>('/providers'),

  saveProvider: (input: ProviderConfigInput) =>
    request<{ provider: ProviderConfig }>('/providers', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  saveLlmNetworkConfig: (cfg: LlmNetworkConfig) =>
    request<{ networkConfig: LlmNetworkConfig }>('/providers/network', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),

  testProvider: (id: string) =>
    request<{
      ok: boolean;
      providerId: string;
      providerName?: string;
      model: string;
      category?: string | null;
      statusCode?: number | null;
      latencyMs: number;
      targetHost?: string;
      proxyUsed?: string | null;
      message: string;
      fixHint?: string;
      availableModels?: string[];
      stages?: Record<string, { ok: boolean; ms: number; detail: string }>;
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
      cancelling?: boolean;
    }>('/runs'),

  triggerRun: (
    options?:
      | string[]
      | {
          sources?: string[];
          visibleBrowser?: boolean;
          maxAgeDays?: number | null;
          yearsOfExperience?: number | null;
          seniority?: string[];
        },
  ) => {
    const payload = Array.isArray(options) ? { sources: options } : (options ?? {});
    return request<{ runId?: string; run?: RunRecord }>('/runs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getScraperWindowSetting: () => request<{ visibleBrowser: boolean }>('/runs/scraper-window'),

  setScraperWindowSetting: (visibleBrowser: boolean) =>
    request<{ visibleBrowser: boolean }>('/runs/scraper-window', {
      method: 'PUT',
      body: JSON.stringify({ visibleBrowser }),
    }),

  stopRun: () =>
    request<{ stopped: boolean; runId: string | null }>('/runs/stop', {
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
      activeRunId?: string | null;
      cancelling?: boolean;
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

  getProfileIntelligence: () =>
    request<{ insight: CandidateProfileInsight }>('/profile/intelligence'),

  refreshProfileIntelligence: () =>
    request<{ insight: CandidateProfileInsight }>('/profile/intelligence/refresh', {
      method: 'POST',
    }),

  getLearnedProfileProposals: () =>
    request<{
      proposals: Array<{
        id: string;
        field: string;
        action: 'add' | 'remove' | 'set';
        proposedValue: string | number;
        reason: string;
        source: 'chat' | 'decision_pattern';
        status: 'proposed' | 'accepted' | 'rejected';
        createdAt: string;
        decidedAt: string | null;
      }>;
      undoAvailable: number;
    }>('/profile/learned'),

  decideLearnedProfileProposal: (id: string, decision: 'accepted' | 'rejected') =>
    request<{ proposal: { id: string; status: string }; appliedPatchSummary: string | null }>(
      `/profile/learned/${encodeURIComponent(id)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      },
    ),

  undoSearchProfile: () =>
    request<{ undone: boolean; remainingUndoCount: number }>('/profile/undo', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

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
    status?: JobStatus | 'rejected_all' | 'non_rejected';
    source?: string;
    location?: string;
    remote?: 'all' | 'remote' | 'onsite';
    relevantOnly?: boolean;
    gate?: 'all' | 'passed' | 'rejected' | 'location_rejected';
    seniority?: string;
    expRange?: ExperienceFilterRange;
    minExpYears?: number;
    maxExpYears?: number;
    band?: 'apply' | 'review' | 'reject';
    matchTier?: MatchTier;
    maxAgeDays?: number;
    fetchedFrom?: string;
    fetchedTo?: string;
    postedFrom?: string;
    postedTo?: string;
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
    if (params?.location) sp.set('location', params.location);
    if (params?.remote && params.remote !== 'all') sp.set('remote', params.remote);
    if (params?.relevantOnly) sp.set('relevantOnly', 'true');
    if (params?.gate && params.gate !== 'all') sp.set('gate', params.gate);
    if (params?.seniority && params.seniority !== 'all') sp.set('seniority', params.seniority);
    if (params?.expRange && params.expRange !== 'all') sp.set('expRange', params.expRange);
    if (params?.minExpYears !== undefined) sp.set('minExpYears', String(params.minExpYears));
    if (params?.maxExpYears !== undefined) sp.set('maxExpYears', String(params.maxExpYears));
    if (params?.band) sp.set('band', params.band);
    if (params?.matchTier) sp.set('matchTier', params.matchTier);
    if (params?.maxAgeDays !== undefined) sp.set('maxAgeDays', String(params.maxAgeDays));
    if (params?.fetchedFrom) sp.set('fetchedFrom', params.fetchedFrom);
    if (params?.fetchedTo) sp.set('fetchedTo', params.fetchedTo);
    if (params?.postedFrom) sp.set('postedFrom', params.postedFrom);
    if (params?.postedTo) sp.set('postedTo', params.postedTo);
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

  submitJobFeedback: (id: string, body: { label: 'good_match' | 'wrong_match'; reason: string }) =>
    request<{ job: Job | null; score: JobScore }>(`/jobs/${encodeURIComponent(id)}/feedback`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getQueryPrecisionStats: () =>
    request<{
      queryPrecision: Array<{
        query: string;
        total: number;
        passedGate: number;
        aboveThreshold: number;
        precision: number;
      }>;
    }>('/runs/query-stats'),

  tailorJob: (id: string, opts?: { allowLocationOverride?: boolean }) =>
    request<{ tailoredDocument: TailoredDocument; violations: string[] }>(
      `/jobs/${encodeURIComponent(id)}/tailor`,
      {
        method: 'POST',
        body: JSON.stringify(opts ?? {}),
      },
    ),

  editTailoredDocument: (id: string, patch: { summary?: string }) =>
    request<{ tailoredDocument: TailoredDocument; violations: string[] }>(
      `/documents/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  decideTailoredDocument: (id: string, decision: 'accepted' | 'rejected') =>
    request<{ decision: 'accepted' | 'rejected'; tailoredDocument: TailoredDocument }>(
      `/documents/${encodeURIComponent(id)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      },
    ),

  requestJobApproval: (id: string, opts?: { allowLocationOverride?: boolean }) =>
    request<{ approval: Approval }>(`/jobs/${encodeURIComponent(id)}/request-approval`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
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
      gmail: {
        configured: boolean;
        mode?: 'oauth2' | 'app_password' | 'composio' | 'none';
        user: string | null;
        hasOAuth?: boolean;
        hasAppPassword?: boolean;
        scopes?: string[];
      };
      linkedin: { enabled: boolean };
      naukri: { enabled: boolean };
      inkbox: {
        enabled: boolean;
        configured: boolean;
        hasApiKey: boolean;
        agentHandle: string | null;
        recipientPhone: string | null;
        recipientEmail: string | null;
        triageNumber: string | null;
        connectCommand: string | null;
        running: boolean;
      };
      composio: { enabled: boolean; hasApiKey?: boolean };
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
    request<{ ok: boolean; message: string; fixHint?: string; mode?: string }>(
      '/connections/gmail/test',
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    ),

  getGmailOAuthUrl: (body: { clientId: string; clientSecret: string; redirectUri: string }) =>
    request<{ url: string }>('/connections/gmail/oauth-url', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  completeGmailOAuth: (body: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }) =>
    request<{ ok: boolean; user: string; scopes: string[] }>('/connections/gmail/oauth-callback', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  disconnectGmailOAuth: () =>
    request<{ ok: boolean }>('/connections/gmail/disconnect', { method: 'POST' }),

  getGoogleAccount: () =>
    request<{ googleAccount: GoogleAccountSummary | null; googleSessionPolicy: GoogleSessionPolicy }>(
      '/credentials/google',
    ),

  saveGoogleAccount: (body: GoogleAccountInput) =>
    request<{ googleAccount: GoogleAccountSummary }>('/credentials/google', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  removeGoogleAccount: () =>
    request<{ removed: boolean }>('/credentials/google', {
      method: 'DELETE',
    }),

  testGoogleAccountSignIn: () =>
    request<{ result: SiteLoginResult }>('/credentials/google/test', {
      method: 'POST',
    }),

  getSiteCredentials: () =>
    request<{ credentials: SiteCredentialSummary[] }>('/credentials'),

  saveSiteCredential: (body: SiteCredentialInput) =>
    request<{ credential: SiteCredentialSummary }>('/credentials', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteSiteCredential: (siteKey: string) =>
    request<{ deleted: boolean }>(`/credentials/${encodeURIComponent(siteKey)}`, {
      method: 'DELETE',
    }),

  clearSiteCredentialSession: (siteKey: string) =>
    request<{ cleared: boolean }>(`/credentials/${encodeURIComponent(siteKey)}/session`, {
      method: 'DELETE',
    }),

  revealSiteCredential: (siteKey: string, passcode: string) =>
    request<{ username: string; password: string | null }>(
      `/credentials/${encodeURIComponent(siteKey)}/reveal`,
      {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      },
    ),

  testSiteCredentialLogin: (siteKey: string) =>
    request<{ result: SiteLoginResult }>(`/credentials/${encodeURIComponent(siteKey)}/test`, {
      method: 'POST',
    }),

  getJobContacts: (jobId: string) =>
    request<{
      company: CompanyRecord;
      contacts: Contact[];
      eligibleContacts: Contact[];
      confirmationRequiredContacts: Contact[];
      companyContext: CompanyContextFact[];
      blockedNotices: Array<{ url: string; reason: string; message: string }>;
      fromCache: boolean;
      recommendation: 'select_contact' | 'confirm_sensitive' | 'apply_via_portal_or_manual';
      message: string;
    }>(`/jobs/${encodeURIComponent(jobId)}/contacts`),

  discoverJobContacts: (jobId: string, forceRefresh = true) =>
    request<{
      company: CompanyRecord;
      contacts: Contact[];
      eligibleContacts: Contact[];
      confirmationRequiredContacts: Contact[];
      companyContext: CompanyContextFact[];
      blockedNotices: Array<{ url: string; reason: string; message: string }>;
      fromCache: boolean;
      recommendation: 'select_contact' | 'confirm_sensitive' | 'apply_via_portal_or_manual';
      message: string;
    }>(`/jobs/${encodeURIComponent(jobId)}/contacts/discover`, {
      method: 'POST',
      body: JSON.stringify({ forceRefresh }),
    }),

  addManualContact: (input: ManualContactInput) =>
    request<{ contact: Contact }>('/contacts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getSuppression: () => request<{ entries: SuppressionEntry[] }>('/suppression'),

  addSuppression: (input: SuppressionInput) =>
    request<{ entry: SuppressionEntry }>('/suppression', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  deleteSuppression: (id: string) =>
    request<{ deleted: boolean }>(`/suppression/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  generateCoverLetter: (jobId: string, tone?: OutreachTone) =>
    request<{
      paragraphs: Array<{ text: string; factIds: string[]; companyFactIds: string[] }>;
      plainText: string;
      coverLetterPdfPath: string | null;
      document: TailoredDocument | null;
      validationStatus: 'passed' | 'failed';
      violations: string[];
    }>(`/jobs/${encodeURIComponent(jobId)}/cover-letter`, {
      method: 'POST',
      body: JSON.stringify(tone ? { tone } : {}),
    }),

  getTemplates: () => request<{ templates: EmailTemplate[] }>('/templates'),

  createTemplate: (input: EmailTemplateInput) =>
    request<{ template: EmailTemplate }>('/templates', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateTemplate: (id: string, patch: Partial<EmailTemplateInput>) =>
    request<{ template: EmailTemplate }>(`/templates/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteTemplate: (id: string) =>
    request<{ deleted: boolean }>(`/templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getOutreach: () =>
    request<{
      outreach: Array<Outreach & { job: Job | null; events?: OutreachEvent[] }>;
      stats?: {
        sentToday: number;
        dailyCap: number;
        mailSendMode: 'draft' | 'send';
        pendingApprovalCount: number;
      };
    }>('/outreach'),

  getJobOutreach: (jobId: string) =>
    request<{ outreach: Array<Outreach & { events?: OutreachEvent[] }> }>(
      `/jobs/${encodeURIComponent(jobId)}/outreach`,
    ),

  getOutreachDetail: (id: string) =>
    request<{
      outreach: Outreach;
      job: Job | null;
      events: OutreachEvent[];
      facts: ProfileFact[];
      companyContext: CompanyContextFact[];
    }>(`/outreach/${encodeURIComponent(id)}`),

  draftOutreach: (
    jobId: string,
    body: {
      contactId?: string;
      toEmail?: string;
      templateId?: string;
      kind?: OutreachKind;
      tone?: OutreachTone;
      customInstructions?: string;
      attachResume?: boolean;
      attachCoverLetter?: boolean;
      confirmedSensitiveContact?: boolean;
    },
  ) =>
    request<{ outreach: Outreach; subject: string; body: string }>(
      `/jobs/${encodeURIComponent(jobId)}/outreach`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  updateOutreach: (
    id: string,
    patch: {
      toEmail?: string;
      subject?: string;
      body?: string;
      tone?: OutreachTone;
      coverLetterText?: string;
      confirmedSensitiveContact?: boolean;
      attachments?: OutreachAttachment[];
    },
  ) =>
    request<{ outreach: Outreach }>(`/outreach/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  requestOutreachApproval: (id: string, channel?: string) =>
    request<{ outreach: Outreach }>(`/outreach/${encodeURIComponent(id)}/request-approval`, {
      method: 'POST',
      body: JSON.stringify(channel ? { channel } : {}),
    }),

  decideOutreach: (id: string, decision: 'approved' | 'discarded', sendImmediately = false) =>
    request<{ outreach: Outreach }>(`/outreach/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, sendImmediately }),
    }),

  sendOutreach: (id: string) =>
    request<{ outreach: Outreach }>(`/outreach/${encodeURIComponent(id)}/send`, {
      method: 'POST',
    }),

  draftFollowUp: (id: string) =>
    request<{ outreach: Outreach }>(`/outreach/${encodeURIComponent(id)}/follow-up`, {
      method: 'POST',
    }),

  getEmails: () => request<{ emails: EmailRecord[]; dailySummary: string }>('/emails'),

  syncEmails: () =>
    request<{ synced: number; emails: EmailRecord[] }>('/emails/sync', { method: 'POST' }),

  toggleLinkedIn: (enabled: boolean) =>
    request<{ enabled: boolean }>('/connections/linkedin', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  toggleNaukri: (enabled: boolean) =>
    request<{ enabled: boolean }>('/connections/naukri', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  configurePlugin: (body: {
    plugin: 'inkbox' | 'composio';
    enabled: boolean;
    apiKey?: string;
    agentHandle?: string;
    recipientEmail?: string;
    recipientPhone?: string;
    toolSlug?: string;
  }) =>
    request<{ plugin: string; enabled: boolean }>('/connections/plugins', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  setupInkboxIMessage: (body: {
    apiKey?: string;
    agentHandle: string;
    recipientPhone: string;
    recipientEmail?: string;
  }) =>
    request<{
      ok: boolean;
      agentHandle: string;
      imessageEnabled: boolean;
      triageNumber: string | null;
      connectCommand: string | null;
      dedicatedNumbers: string[];
      message: string;
    }>('/connections/inkbox/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  testInkboxIMessage: () =>
    request<{ ok: boolean }>('/connections/inkbox/test', {
      method: 'POST',
    }),

  getSources: () =>
    request<{
      sources: Array<{ id: string; name: string; allowedHosts: string[] }>;
      enabledSources: string[];
      starterConfig?: {
        greenhouseBoards: string[];
        leverSites: string[];
        ashbyBoards: string[];
        adzunaCountry?: string;
        adzunaQueries: string[];
        careerUrls?: string[];
      };
      config: {
        greenhouseBoards: string[];
        leverSites: string[];
        ashbyBoards: string[];
        adzunaCountry?: string;
        adzunaQueries: string[];
        careerUrls?: string[];
      };
    }>('/sources'),

  saveSourcesConfig: (config: {
    greenhouseBoards: string[];
    leverSites: string[];
    ashbyBoards: string[];
    adzunaCountry?: string;
    adzunaQueries: string[];
    careerUrls?: string[];
    enabledSources?: string[];
  }) =>
    request<{ config: unknown; enabledSources?: string[] }>('/sources/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  getChatHistory: (sessionId = 'dashboard') =>
    request<{
      sessionId: string;
      history: Array<{ role: 'user' | 'assistant'; content: string; ts: string }>;
    }>(`/chat/history?sessionId=${encodeURIComponent(sessionId)}`),

  sendChatMessage: (message: string, sessionId = 'dashboard') =>
    request<{
      reply: string;
      history: Array<{ role: 'user' | 'assistant'; content: string; ts: string }>;
    }>('/chat', {
      method: 'POST',
      body: JSON.stringify({ message, sessionId }),
    }),

  clearChatHistory: (sessionId = 'dashboard') =>
    request<{ cleared: boolean }>(`/chat/history?sessionId=${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  getPermissions: () =>
    request<{
      grant: PermissionGrant;
      effectiveGrant: PermissionGrant;
      modeLabel: string;
      rules: AutomationRuleRecord[];
      standingInstructions: StandingInstruction[];
      hardCaps: {
        maxDailyCap: number;
        minAutoApplyScore: number;
        maxDurationDays: number;
        defaultDailyCap: number;
        defaultAutoApplyScore: number;
      };
      decisionsCount: number;
      decisionThreshold: number;
      recentAudit: AuditLogEntry[];
    }>('/permissions'),

  editStandingInstruction: (
    id: string,
    patch: { minScore?: number; dailyCap?: number; allowedSites?: string[]; durationDays?: number | null },
  ) =>
    request<{ instruction: StandingInstruction }>(
      `/permissions/standing-instructions/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  revokeStandingInstruction: (id: string) =>
    request<{ instruction: StandingInstruction }>(
      `/permissions/standing-instructions/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
    ),

  downgradePermissions: (body: { paused?: boolean; reason?: string }) =>
    request<{ grant: PermissionGrant; modeLabel: string }>('/permissions/downgrade', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updatePermissions: (body: {
    mode: TrustProfile;
    allowedCapabilities: PermissionCapability[];
    allowedSites: string[];
    dailyApplicationCap: number;
    expiresAt: string | null;
    paused: boolean;
  }) =>
    request<{ grant: PermissionGrant; modeLabel: string }>('/permissions/update', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  decideAutomationRule: (id: string, status: 'accepted' | 'rejected' | 'snoozed') =>
    request<{ rule: AutomationRuleRecord }>(`/permissions/rules/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),

  editAutomationRule: (
    id: string,
    patch: { minScore?: number; seniority?: string | null; remoteOnly?: boolean },
  ) =>
    request<{ rule: AutomationRuleRecord }>(`/permissions/rules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteAutomationRule: (id: string) =>
    request<{ deleted: boolean }>(`/permissions/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
