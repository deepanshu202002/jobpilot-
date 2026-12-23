import type { Logger } from 'pino';
import { ConflictError } from '@jobpilot/shared';
import {
  type AppConfig,
  AuditLogger,
  EventBus,
  PolicyGuard,
  RunLock,
  Scheduler,
  SecretsVault,
  createLogger,
  ensureDataDirs,
} from '@jobpilot/core';
import {
  AccountConnectionsRepository,
  AgentRepository,
  AnswerBankRepository,
  ApplicationRepository,
  ApprovalRepository,
  ContactsRepository,
  ConversationRepository,
  CredentialsVaultRepository,
  type DatabaseHandle,
  DigestRepository,
  JobRepository,
  MailRepository,
  PermissionLearningRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SessionRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { ContactDiscoveryService } from '@jobpilot/contacts';
import { resolveMailPreferences, resolveMatchingThresholds } from '@jobpilot/shared';
import { LlmService, seedDefaultProviders } from '@jobpilot/llm';
import {
  GmailAlertsSource,
  GmailClient,
  GoogleCalendarClient,
  InboxTriageService,
  OutreachService,
  ReplyTracker,
  readVerificationCodeFromGmail,
} from '@jobpilot/mail';
import { JobScorer } from '@jobpilot/matching';
import { EmbeddingService, FactRetriever } from '@jobpilot/rag';
import { buildAndPersistRunDigest } from './digest-service.js';
import { AccountConnectionManager } from './connections-manager.js';
import { HybridSearchService } from './hybrid-search.js';
import { ProactiveAgentScheduler } from './proactive-scheduler.js';
import { TakeoverManager } from './takeover-manager.js';
import { PipelineOrchestrator } from '@jobpilot/agents';
import {
  AnswerBankResolver,
  ApplicationRunner,
  BrowserManager,
  GoogleSignInWorker,
  PersistentBrowserJobScraper,
  WebsiteLoginBroker,
} from '@jobpilot/apply';
import { ApprovalManager, InkboxChannel, TelegramChannel } from '@jobpilot/channels';
import { ComposioGoogleBridge, ComposioLoggingPlugin, PluginRegistry } from '@jobpilot/plugins';
import {
  CompanyCareersSource,
  CuttshortSource,
  FounditSource,
  InstahyreSource,
  LinkedInJobsSource,
  NaukriSource,
  type SourceRegistry,
  type SourcesConfig,
  WellfoundSource,
  createDefaultSourceRegistry,
} from '@jobpilot/sources';
import { TailorService } from '@jobpilot/tailor';

export interface ServerContext {
  config: AppConfig;
  logger: Logger;
  dbHandle: DatabaseHandle;
  vault: SecretsVault;
  eventBus: EventBus;
  runLock: RunLock;
  policyGuard: PolicyGuard;
  scheduler: Scheduler;
  auditLogger: AuditLogger;
  llm: LlmService;
  embeddings: EmbeddingService;
  factRetriever: FactRetriever;
  sourceRegistry: SourceRegistry;
  scorer: JobScorer;
  tailorService: TailorService;
  approvalManager: ApprovalManager;
  telegramChannel: TelegramChannel;
  inkboxChannel: InkboxChannel;
  pluginRegistry: PluginRegistry;
  composioPlugin: ComposioLoggingPlugin;
  browserManager: BrowserManager;
  answerResolver: AnswerBankResolver;
  credentialBroker: WebsiteLoginBroker;
  applicationRunner: ApplicationRunner;
  gmailClient: GmailClient;
  calendarClient: GoogleCalendarClient;
  inboxTriage: InboxTriageService;
  contactDiscovery: ContactDiscoveryService;
  replyTracker: ReplyTracker;
  outreachService: OutreachService;
  orchestrator: PipelineOrchestrator;
  hybridSearch: HybridSearchService;
  connectionManager: AccountConnectionManager;
  takeoverManager: TakeoverManager;
  proactiveScheduler: ProactiveAgentScheduler;
  repos: {
    agent: AgentRepository;
    connections: AccountConnectionsRepository;
    credentials: CredentialsVaultRepository;
    settings: SettingsRepository;
    providers: ProviderRepository;
    profile: ProfileRepository;
    jobs: JobRepository;
    approvals: ApprovalRepository;
    applications: ApplicationRepository;
    answers: AnswerBankRepository;
    contacts: ContactsRepository;
    conversation: ConversationRepository;
    digests: DigestRepository;
    mail: MailRepository;
    permissions: PermissionLearningRepository;
    runs: RunRepository;
    sessions: SessionRepository;
  };
  triggerRun?: (
    trigger: 'manual' | 'schedule',
    options?: {
      sourcesOverride?: string[];
      visibleBrowser?: boolean;
      maxAgeDays?: number | null;
      yearsOfExperience?: number | null;
      seniorityOverride?: string[];
    },
  ) => Promise<string>;
  startRun?: (
    trigger: 'manual' | 'schedule',
    options?: {
      sourcesOverride?: string[];
      visibleBrowser?: boolean;
      maxAgeDays?: number | null;
      yearsOfExperience?: number | null;
      seniorityOverride?: string[];
    },
  ) => { runId: string; promise: Promise<string> };
  stopRun?: (runId?: string) => string | null;
  waitForActiveRun?: () => Promise<void>;
}

export async function createServerContext(
  config: AppConfig,
  options?: {
    dbPathOverride?: string;
    disableKeytar?: boolean;
    disableFileLogs?: boolean;
  },
): Promise<ServerContext> {
  ensureDataDirs(config.paths);

  const logger = createLogger({
    level: config.logLevel,
    logsDir: options?.disableFileLogs ? undefined : config.paths.logsDir,
  });

  const dbPath = options?.dbPathOverride ?? config.paths.dbPath;
  const dbHandle = createSqliteDatabase({
    dbPath,
    backupsDir: config.paths.backupsDir,
  });

  const vault = await SecretsVault.create({
    homeDir: config.paths.home,
    envMasterKey: config.masterKey,
    disableKeytar: options?.disableKeytar,
  });

  const eventBus = new EventBus();
  const runLock = new RunLock();
  const policyGuard = new PolicyGuard();
  const scheduler = new Scheduler();

  let registerRedactedSecret = (_secret: string): void => {};
  const repos = {
    agent: new AgentRepository(dbHandle.db),
    connections: new AccountConnectionsRepository(dbHandle.db),
    credentials: new CredentialsVaultRepository(dbHandle.db, vault, (s) =>
      registerRedactedSecret(s),
    ),
    settings: new SettingsRepository(dbHandle.db),
    providers: new ProviderRepository(dbHandle.db),
    profile: new ProfileRepository(dbHandle.db),
    jobs: new JobRepository(dbHandle.db),
    approvals: new ApprovalRepository(dbHandle.db),
    applications: new ApplicationRepository(dbHandle.db),
    answers: new AnswerBankRepository(dbHandle.db),
    contacts: new ContactsRepository(dbHandle.db),
    conversation: new ConversationRepository(dbHandle.db),
    digests: new DigestRepository(dbHandle.db),
    mail: new MailRepository(dbHandle.db),
    runs: new RunRepository(dbHandle.db),
    sessions: new SessionRepository(dbHandle.db),
  };
  const permissions = new PermissionLearningRepository(dbHandle.db, repos.settings, repos.profile);
  const fullRepos = { ...repos, permissions };

  seedDefaultProviders(repos.providers, {
    ollamaBaseUrl: config.ollamaBaseUrl,
    ollamaModel: config.ollamaModel,
    ollamaEmbeddingModel: config.ollamaEmbeddingModel,
  });

  const auditLogger = new AuditLogger((entry) => {
    repos.runs.insertAuditLog(entry);
  });
  registerRedactedSecret = (secret: string) => auditLogger.registerSecretForRedaction(secret);

  // Register stored provider keys for redaction across all audit logs
  for (const p of repos.providers.list()) {
    if (p.keySecretRef) {
      const stored = repos.settings.get<{ ciphertext: string }>(p.keySecretRef);
      if (stored?.ciphertext) {
        try {
          auditLogger.registerSecretForRedaction(vault.decrypt(stored.ciphertext));
        } catch {
          // ignore undecryptable legacy entries
        }
      }
    }
  }

  const llm = new LlmService(repos.providers, repos.settings, vault, eventBus);
  const embeddings = new EmbeddingService(repos.providers, repos.settings, vault);
  const factRetriever = new FactRetriever(repos.profile, embeddings);
  const sourceRegistry = createDefaultSourceRegistry(policyGuard);
  const scorer = new JobScorer(repos.jobs, llm, embeddings, factRetriever);
  const tailorService = new TailorService({
    jobRepo: repos.jobs,
    llm,
    factRetriever,
    pdfsDir: config.paths.pdfsDir,
    eventBus,
    auditLogger,
  });

  const approvalManager = new ApprovalManager({
    approvalRepo: repos.approvals,
    jobRepo: repos.jobs,
    eventBus,
    auditLogger,
  });

  const triggerRef: { fn?: () => Promise<string> } = {};
  const getStatusText = () => {
    const pending = repos.approvals.list('pending').length;
    const totalJobs = repos.jobs.list({ page: 1, pageSize: 1 }).total;
    const schedule = repos.profile.getProfile()?.preferences.scheduleCron ?? config.scheduleCron;
    return `jobpilot status: ${totalJobs} discovered jobs, ${pending} pending approval(s), schedule: ${schedule}`;
  };

  const telegramChannel = new TelegramChannel(
    repos.settings,
    vault,
    async (approvalId, decision) => {
      await approvalManager.decideApproval(approvalId, decision);
    },
    {
      onTriggerRun: async () => {
        if (!triggerRef.fn) throw new Error('Pipeline trigger not ready yet');
        return triggerRef.fn();
      },
      onStatus: getStatusText,
      onOutreachDecision: async (outreachId, decision) => {
        const updated = await outreachService.decideOutreach(outreachId, decision);
        if (
          decision === 'approved' &&
          resolveMailPreferences(repos.profile.getProfile()?.preferences).mailSendMode === 'send'
        ) {
          await outreachService.sendOutreach(updated.id).catch((err) => {
            logger.warn(
              { err, outreachId },
              'Outreach send after Telegram approval blocked/failed',
            );
          });
        }
      },
    },
  );
  approvalManager.registerChannel(telegramChannel);

  const inkboxChannel = new InkboxChannel(repos.settings, vault);
  approvalManager.registerChannel(inkboxChannel);

  const pluginRegistry = new PluginRegistry();
  const composioPlugin = new ComposioLoggingPlugin(repos.settings, vault);
  pluginRegistry.register(composioPlugin);

  if (!options?.disableFileLogs) {
    const existingSourcesCfg = repos.settings.get<SourcesConfig>('sources_config');
    const isEmptyCfg =
      !existingSourcesCfg ||
      (existingSourcesCfg.greenhouseBoards.length === 0 &&
        existingSourcesCfg.leverSites.length === 0 &&
        existingSourcesCfg.ashbyBoards.length === 0 &&
        (existingSourcesCfg.adzunaQueries?.length ?? 0) === 0);
    if (isEmptyCfg) {
      const starter: SourcesConfig = {
        greenhouseBoards: [
          'anthropic',
          'stripe',
          'scaleai',
          'databricks',
          'figma',
          'discord',
          'vercel',
        ],
        leverSites: ['palantir', 'zoox'],
        ashbyBoards: ['openai', 'perplexity', 'linear', 'cohere', 'elevenlabs'],
        adzunaQueries: ['ai engineer', 'machine learning engineer'],
        careerUrls: ['https://mistral.ai/careers'],
      };
      repos.settings.set('sources_config', starter);
    }
  }

  const browserManager = new BrowserManager(config.paths.browserProfileDir);
  const browserScraper = new PersistentBrowserJobScraper(browserManager);
  sourceRegistry.register(
    new NaukriSource(
      policyGuard,
      browserScraper,
      () => repos.settings.get<{ enabled?: boolean }>('naukri_enabled')?.enabled ?? false,
    ),
  );
  sourceRegistry.register(
    new NaukriSource(
      policyGuard,
      browserScraper,
      () =>
        repos.settings.get<{ enabled?: boolean }>('naukri_2_enabled')?.enabled ??
        repos.settings.get<{ enabled?: boolean }>('naukri_enabled')?.enabled ??
        false,
      { id: 'naukri_2', name: 'Naukri Account 2 (Optional)' },
    ),
  );
  sourceRegistry.register(new FounditSource(policyGuard, browserScraper));
  sourceRegistry.register(new CuttshortSource(policyGuard, browserScraper));
  sourceRegistry.register(new InstahyreSource(policyGuard, browserScraper));
  sourceRegistry.register(new WellfoundSource(policyGuard, browserScraper));
  sourceRegistry.register(new CompanyCareersSource(policyGuard, browserScraper));
  sourceRegistry.register(
    new LinkedInJobsSource(
      policyGuard,
      () => repos.settings.get<{ enabled?: boolean }>('linkedin_enabled')?.enabled ?? false,
      browserScraper,
    ),
  );

  const answerResolver = new AnswerBankResolver({
    answerRepo: repos.answers,
    embeddings,
    approvalManager,
    batchQuestionDrafter: async ({ questions, job, profile, resume, facts }) => {
      if (questions.length === 0) return {};
      const localOnly = profile?.preferences?.localOnlyMode ?? false;
      const factList = facts.slice(0, 25).map((f) => ({ id: f.id, text: f.text }));
      const skills = (resume?.parsed?.skills ?? []).slice(0, 20);
      const experiences = (resume?.parsed?.experiences ?? []).slice(0, 4).map((e) => ({
        title: e.title,
        company: e.company,
        dates: `${e.startDate ?? ''} - ${e.endDate ?? ''}`.trim(),
      }));
      const prompt = [
        `You are filling a job application form for ${job.title} at ${job.company}.`,
        'Return ONLY JSON mapping each question id to { "answer": string, "factIds": string[] }.',
        'Rules:',
        "- For radio or select fields with options, pick ONLY one exact string from that question's options list.",
        '- Answer ONLY from the verified candidate profile, resume summary, skills, experiences, and confirmed facts below.',
        '- If a required numeric field asks for years of experience with a skill, return an accurate integer/number from the facts/experiences (0 if not used).',
        '- If there is not enough verified information to answer honestly, omit that id from the JSON.',
        `Candidate Profile: ${JSON.stringify({
          fullName: profile?.fullName ?? resume?.parsed?.fullName ?? '',
          location: profile?.location ?? resume?.parsed?.location ?? '',
          yearsOfExperience: profile?.preferences?.yearsOfExperience ?? null,
          locations: profile?.preferences?.locations ?? [],
          remotePreference: profile?.preferences?.remotePreference ?? 'any',
          workAuthorization: profile?.preferences?.workAuthorization ?? '',
        })}`,
        `Skills: ${JSON.stringify(skills)}`,
        `Experiences: ${JSON.stringify(experiences)}`,
        `Confirmed Facts: ${JSON.stringify(factList)}`,
        `Questions: ${JSON.stringify(questions)}`,
      ].join('\n');
      try {
        const res = await llm.complete({
          messages: [
            {
              role: 'system',
              content:
                'You answer job screening questions strictly from verified candidate facts and options. Output valid JSON object only.',
            },
            { role: 'user', content: prompt },
          ],
          temperature: 0.1,
          maxTokens: 900,
          localOnlyMode: localOnly,
          jsonMode: true,
        });
        const cleanJson = res.content
          .trim()
          .replace(/^```json\s*/i, '')
          .replace(/```$/i, '')
          .trim();
        const parsed = JSON.parse(cleanJson) as Record<
          string,
          { answer?: unknown; factIds?: unknown }
        >;
        const out: Record<string, { answer: string; factIds?: string[] }> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v.answer === 'string' && v.answer.trim()) {
            out[k] = {
              answer: v.answer.trim(),
              factIds: Array.isArray(v.factIds)
                ? v.factIds.filter((fid): fid is string => typeof fid === 'string')
                : [],
            };
          }
        }
        return out;
      } catch {
        return {};
      }
    },
  });
  let gmailClientRef: GmailClient | null = null;
  let takeoverManagerRef: TakeoverManager | null = null;

  const narrowGmailOtpReader = async (expectedDomain: string) => {
    if (!gmailClientRef?.isConfigured() || !takeoverManagerRef) return null;
    const activeTakeovers = [
      ...takeoverManagerRef.listTakeovers('waiting_for_human'),
      ...takeoverManagerRef.listTakeovers('human_in_control'),
    ];
    const openTk = activeTakeovers[0];
    if (!openTk) return null;
    const res = await readVerificationCodeFromGmail(gmailClientRef, {
      activeTakeoverId: openTk.id,
      isTakeoverActive: (id) => {
        const cur = takeoverManagerRef?.getTakeover(id);
        return Boolean(
          cur && (cur.status === 'waiting_for_human' || cur.status === 'human_in_control'),
        );
      },
      expectedDomain,
      maxAgeMinutes: 10,
    });
    if (!res.found) return null;
    return { code: res.code, verificationUrl: res.verificationUrl };
  };

  const googleWorker = new GoogleSignInWorker({
    credentialsRepo: repos.credentials,
    auditLogger,
    sessionPolicy: () =>
      repos.profile.getProfile()?.preferences?.googleSessionPolicy ?? 'keep_session',
    shouldAbort: () => fullRepos.permissions.getActiveGrant().grant.paused,
    gmailOtpReader: async (dom) => (await narrowGmailOtpReader(dom))?.code ?? null,
  });

  const credentialBroker = new WebsiteLoginBroker({
    credentialsRepo: repos.credentials,
    browserManager,
    policyGuard,
    auditLogger,
    googleWorker,
    gmailOtpReader: narrowGmailOtpReader,
    shouldAbort: () => fullRepos.permissions.getActiveGrant().grant.paused,
  });
  const applicationRunner = new ApplicationRunner({
    browserManager,
    policyGuard,
    answerResolver,
    jobRepo: repos.jobs,
    profileRepo: repos.profile,
    approvalRepo: repos.approvals,
    applicationRepo: repos.applications,
    screenshotsDir: config.paths.screenshotsDir,
    eventBus,
    auditLogger,
    approvalManager,
    credentialBroker,
  });

  approvalManager.setOnApproved(async (jobId) => {
    void applicationRunner
      .applyToJob(jobId)
      .then(async (application) => {
        const job = repos.jobs.getById(jobId);
        if (job) {
          await pluginRegistry.notifyApplicationRecorded({ application, job });
          if (application.mode === 'dry_run') {
            await approvalManager.notify(
              `Dry-Run preview saved for ${job.title} at ${job.company} (NOT submitted on portal because Live Mode is OFF in Settings).`,
            );
          } else if (application.status === 'submitted') {
            await approvalManager.notify(
              `Submitted application for ${job.title} at ${job.company}!`,
            );
          } else {
            await approvalManager.notify(
              `Application ${application.status} for ${job.title} at ${job.company}: ${application.error ?? 'Check Applications screenshots.'}`,
            );
          }
        }
      })
      .catch((err) => {
        logger.error({ err, jobId }, 'Background applier execution failed');
      });
  });

  const composioGoogleBridge = new ComposioGoogleBridge(composioPlugin, repos.settings);
  const gmailClient = new GmailClient(repos.settings, vault, { proxyBridge: composioGoogleBridge });
  gmailClientRef = gmailClient;
  const calendarClient = new GoogleCalendarClient(gmailClient, (c) => vault.decrypt(c));
  const inboxTriage = new InboxTriageService({ gmailClient, calendarClient });
  sourceRegistry.register(new GmailAlertsSource(gmailClient));

  const connectionManager = new AccountConnectionManager({
    connectionsRepo: repos.connections,
    agentRepo: repos.agent,
    gmailClient,
    composioPlugin,
    auditLogger,
    eventBus,
    browserSessionProbe: async (provider) => {
      const savedState = repos.credentials.loadValidSessionState('owner', provider);
      if (savedState) {
        return { connected: true, label: 'saved_session' };
      }
      const stored = repos.connections.get(provider);
      if (!browserManager.hasPersistedProfileData()) {
        return {
          connected: stored?.status === 'connected',
          label: stored?.accountLabel ?? undefined,
        };
      }
      const cookieCheck = await browserManager.hasPortalSessionCookies(provider);
      if (cookieCheck.locked && stored?.status === 'connected') {
        return { connected: true, label: stored.accountLabel ?? undefined };
      }
      if (cookieCheck.hasAuthCookie) {
        return { connected: true, label: 'browser_profile' };
      }
      return { connected: false };
    },
  });

  const takeoverManager = new TakeoverManager({
    connectionsRepo: repos.connections,
    agentRepo: repos.agent,
    connectionManager,
    browserManager,
    auditLogger,
    eventBus,
  });
  takeoverManagerRef = takeoverManager;

  const proactiveScheduler = new ProactiveAgentScheduler({
    agentRepo: repos.agent,
    jobRepo: repos.jobs,
    approvalRepo: repos.approvals,
    mailRepo: repos.mail,
    auditLogger,
    onCheckTakeovers: (now) => takeoverManager.processPendingVerificationReminders(now),
  });

  const contactDiscovery = new ContactDiscoveryService({
    contactsRepo: repos.contacts,
    profileRepo: repos.profile,
    settingsRepo: repos.settings,
    policyGuard,
    auditLogger,
  });

  const replyTracker = new ReplyTracker({
    gmail: gmailClient,
    mailRepo: repos.mail,
    appRepo: repos.applications,
    jobRepo: repos.jobs,
    approvalRepo: repos.approvals,
    contactsRepo: repos.contacts,
    llm,
    approvalManager,
    eventBus,
    auditLogger,
  });

  const outreachService = new OutreachService({
    mailRepo: repos.mail,
    jobRepo: repos.jobs,
    profileRepo: repos.profile,
    contactsRepo: repos.contacts,
    factRetriever,
    policyGuard,
    auditLogger,
    gmail: gmailClient,
    llm,
    eventBus,
    tailorService,
    pdfsDir: config.paths.pdfsDir,
  });

  const orchestrator = new PipelineOrchestrator({
    runLock,
    eventBus,
    auditLogger,
    runRepo: repos.runs,
    jobRepo: repos.jobs,
    profileRepo: repos.profile,
    settingsRepo: repos.settings,
    sourceRegistry,
    scorer,
    llm,
    embeddings,
    hooks: {
      onBeforeDiscovery: async () => {
        if (gmailClient.isConfigured()) {
          await replyTracker.syncFromGmail(25);
        }
      },
      onJobScored: async (job, _score, resumeId) => {
        if (
          job.status === 'incomplete' ||
          job.status === 'unverified' ||
          job.status === 'rejected_gate' ||
          job.status === 'below_threshold'
        ) {
          return;
        }
        const profile = repos.profile.getProfile();
        const { applyThreshold } = resolveMatchingThresholds(profile?.preferences);
        const latestScore = repos.jobs.getLatestScore(job.id);
        const effectiveScore = latestScore?.score ?? _score;
        // Review-band / unverified / gate-failed scores never enter approval queue
        if (
          latestScore?.gate?.passed === false ||
          effectiveScore < applyThreshold ||
          latestScore?.subScores?.decision === 'review' ||
          latestScore?.subScores?.decision === 'reject'
        ) {
          return;
        }
        const resumes = repos.profile.listResumes();
        const resume =
          (resumeId ? resumes.find((r) => r.id === resumeId) : null) ??
          resumes.find((r) => r.isDefault) ??
          resumes[0];
        if (!resume) return;
        const facts = repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
        const tailored = await tailorService.tailorForJob({
          job,
          resume,
          profile,
          allFacts: facts,
        });
        if (tailored.document.validationStatus === 'passed') {
          await approvalManager.requestApproval({
            job,
            score: latestScore,
            resume,
            notifyChannel: false,
          });
        }
      },
      onPostScoring: async () => {
        const prefs = repos.profile.getProfile()?.preferences;
        approvalManager.expireStaleApprovals(
          prefs?.approvalExpiryHours ?? config.approvalExpiryHours,
        );
      },
      onNotifyUser: async (message) => {
        if (/session|login|challenge/i.test(message)) {
          repos.agent.enqueueNotification({
            eventType: 'session_needed',
            dedupeKey: `session_notice:${message.slice(0, 80)}:${new Date().toISOString().slice(0, 13)}`,
            verbatimText: message,
            metadata: { source: 'orchestrator_hook' },
          });
          return;
        }
        await approvalManager.notify(message);
      },
      onTrack: async () => {
        if (gmailClient.isConfigured()) {
          await replyTracker.syncFromGmail(25);
        }
      },
    },
  });

  // Persist durable agent_notifications for key background lifecycle events so MyPiAgent
  // picks them up proactively without per-job approval flooding.
  const hybridSearch = new HybridSearchService({
    jobs: repos.jobs,
    profile: repos.profile,
    contacts: repos.contacts,
    settings: repos.settings,
    policyGuard,
    agentRepo: repos.agent,
  });

  const longRunProgressTimers = new Map<string, ReturnType<typeof setTimeout>>();

  eventBus.subscribe((ev) => {
    try {
      if (ev.type === 'run.started') {
        const timer = setTimeout(() => {
          longRunProgressTimers.delete(ev.runId);
          repos.agent.enqueueNotification({
            eventType: 'task_progress',
            dedupeKey: `run_progress:${ev.runId}`,
            verbatimText:
              'Still searching job boards and checking matches. I will send your summary once the run finishes.',
            metadata: { runId: ev.runId },
          });
        }, 90_000);
        timer.unref?.();
        longRunProgressTimers.set(ev.runId, timer);
      } else if (ev.type === 'run.finished') {
        const pendingTimer = longRunProgressTimers.get(ev.runId);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          longRunProgressTimers.delete(ev.runId);
        }
        const stats = (ev.stats ?? {}) as Record<string, unknown>;
        const sources = (stats.sources ?? {}) as Record<string, { stopReason?: string }>;
        const sessionNeeded = Object.entries(sources)
          .filter(([, s]) => s?.stopReason === 'session_expired' || s?.stopReason === 'challenge')
          .map(([name]) => name);

        if (ev.status === 'failed') {
          repos.agent.enqueueNotification({
            eventType: 'task_failed',
            dedupeKey: `run_failed:${ev.runId}`,
            verbatimText: `Job search run failed: ${String(stats.error ?? 'Unknown error')}`,
            metadata: { runId: ev.runId },
          });
        } else if (sessionNeeded.length > 0 && Number(stats.discovered ?? 0) === 0) {
          repos.agent.enqueueNotification({
            eventType: 'session_needed',
            dedupeKey: `session_needed:${ev.runId}`,
            verbatimText: `Browser login/session needed for: ${sessionNeeded.join(', ')}. Open Settings -> Connections -> Open Browser Login on desktop.`,
            metadata: { runId: ev.runId, sources: sessionNeeded },
          });
        } else if (ev.status === 'completed') {
          const { digest, messages } = buildAndPersistRunDigest({
            repos,
            runId: ev.runId,
            kind: 'run',
            stats,
          });
          repos.agent.enqueueNotification({
            eventType: 'task_completed',
            dedupeKey: `run_completed:${ev.runId}`,
            verbatimText: messages.join('\n\n'),
            metadata: {
              runId: ev.runId,
              digestId: digest.id,
              digestParts: messages,
              discovered: digest.summary.found,
              aboveThreshold: digest.summary.aboveThreshold,
            },
          });
        }
      } else if (ev.type === 'outreach.updated' && ev.status === 'replied') {
        const outreach = repos.mail.getOutreach(ev.outreachId);
        const job = repos.jobs.getById(ev.jobId);
        repos.agent.enqueueNotification({
          eventType: 'reply_received',
          dedupeKey: `reply_received:${ev.outreachId}`,
          verbatimText: job
            ? `Recruiter reply received for ${job.title} at ${job.company} from ${outreach?.toEmail ?? 'contact'}.`
            : 'Recruiter reply received. Open Dashboard -> Outreach to view.',
          metadata: { outreachId: ev.outreachId, jobId: ev.jobId },
        });
      }
      // Note: per-job approval.requested events are intentionally NOT pushed to iMessage (Phase 2).
      // Approvals live in the Dashboard and are presented in run digests and detail replies.
    } catch (err) {
      logger.warn({ err }, 'Failed to enqueue agent notification from EventBus');
    }
  });

  let activeRunPromise: Promise<string> | null = null;

  const startRun = (
    trigger: 'manual' | 'schedule',
    options?: {
      sourcesOverride?: string[];
      visibleBrowser?: boolean;
      maxAgeDays?: number | null;
      yearsOfExperience?: number | null;
      seniorityOverride?: string[];
    },
  ): { runId: string; promise: Promise<string> } => {
    const existingRunId = runLock.getActiveRunId();
    if (existingRunId !== null) {
      throw new ConflictError(`Pipeline run ${existingRunId} is already in progress`, {
        activeRunId: existingRunId,
      });
    }
    const p = orchestrator
      .runOnce(trigger, options)
      .then((res) => res.runId)
      .catch((err) => {
        logger.error({ err }, 'Pipeline run failed');
        throw err;
      })
      .finally(() => {
        activeRunPromise = null;
      });
    // Prevent unhandled rejection when caller fires startRun in background
    p.catch(() => undefined);
    activeRunPromise = p;
    const runId = runLock.getActiveRunId() ?? '';
    return { runId, promise: p };
  };

  const ctx: ServerContext = {
    config,
    logger,
    dbHandle,
    vault,
    eventBus,
    runLock,
    policyGuard,
    scheduler,
    auditLogger,
    llm,
    embeddings,
    factRetriever,
    sourceRegistry,
    scorer,
    tailorService,
    approvalManager,
    telegramChannel,
    inkboxChannel,
    pluginRegistry,
    composioPlugin,
    browserManager,
    answerResolver,
    credentialBroker,
    applicationRunner,
    gmailClient,
    calendarClient,
    inboxTriage,
    contactDiscovery,
    replyTracker,
    outreachService,
    orchestrator,
    hybridSearch,
    connectionManager,
    takeoverManager,
    proactiveScheduler,
    repos: fullRepos,
    startRun,
    stopRun: (runId?: string) => orchestrator.requestStop(runId),
    waitForActiveRun: async () => {
      if (activeRunPromise) {
        await activeRunPromise.catch(() => undefined);
      }
    },
    triggerRun: async (trigger, options) => startRun(trigger, options).promise,
  };

  triggerRef.fn = () => ctx.triggerRun!('manual');

  return ctx;
}
