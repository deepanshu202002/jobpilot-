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
  AnswerBankRepository,
  ApplicationRepository,
  ApprovalRepository,
  type DatabaseHandle,
  JobRepository,
  MailRepository,
  ProfileRepository,
  ProviderRepository,
  RunRepository,
  SessionRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { LlmService, seedDefaultProviders } from '@jobpilot/llm';
import { GmailAlertsSource, GmailClient, OutreachService, ReplyTracker } from '@jobpilot/mail';
import { JobScorer } from '@jobpilot/matching';
import { EmbeddingService, FactRetriever } from '@jobpilot/rag';
import { ChatAssistant, PipelineOrchestrator } from '@jobpilot/agents';
import {
  AnswerBankResolver,
  ApplicationRunner,
  BrowserManager,
  PersistentBrowserJobScraper,
} from '@jobpilot/apply';
import { ApprovalManager, InkboxChannel, TelegramChannel } from '@jobpilot/channels';
import { ComposioLoggingPlugin, PluginRegistry } from '@jobpilot/plugins';
import {
  CompanyCareersSource,
  CuttshortSource,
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
  applicationRunner: ApplicationRunner;
  gmailClient: GmailClient;
  replyTracker: ReplyTracker;
  outreachService: OutreachService;
  orchestrator: PipelineOrchestrator;
  chatAssistant?: ChatAssistant;
  repos: {
    settings: SettingsRepository;
    providers: ProviderRepository;
    profile: ProfileRepository;
    jobs: JobRepository;
    approvals: ApprovalRepository;
    applications: ApplicationRepository;
    answers: AnswerBankRepository;
    mail: MailRepository;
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

  const repos = {
    settings: new SettingsRepository(dbHandle.db),
    providers: new ProviderRepository(dbHandle.db),
    profile: new ProfileRepository(dbHandle.db),
    jobs: new JobRepository(dbHandle.db),
    approvals: new ApprovalRepository(dbHandle.db),
    applications: new ApplicationRepository(dbHandle.db),
    answers: new AnswerBankRepository(dbHandle.db),
    mail: new MailRepository(dbHandle.db),
    runs: new RunRepository(dbHandle.db),
    sessions: new SessionRepository(dbHandle.db),
  };

  seedDefaultProviders(repos.providers, {
    ollamaBaseUrl: config.ollamaBaseUrl,
    ollamaModel: config.ollamaModel,
    ollamaEmbeddingModel: config.ollamaEmbeddingModel,
  });

  const auditLogger = new AuditLogger((entry) => {
    repos.runs.insertAuditLog(entry);
  });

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
  const chatRef: { fn?: (text: string, sessionId: string) => Promise<string> } = {};
  const chatAssistantRef: { instance?: ChatAssistant } = {};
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
      onMessage: async (text, sessionId) => {
        if (!chatRef.fn) throw new Error('Chat assistant not ready yet');
        return chatRef.fn(text, sessionId);
      },
    },
  );
  approvalManager.registerChannel(telegramChannel);

  const inkboxChannel = new InkboxChannel(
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
      onMessage: async (text, sessionId) => {
        if (!chatRef.fn) throw new Error('Chat assistant not ready yet');
        return chatRef.fn(text, sessionId);
      },
    },
  );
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

  const gmailClient = new GmailClient(repos.settings, vault);
  sourceRegistry.register(new GmailAlertsSource(gmailClient));

  const replyTracker = new ReplyTracker({
    gmail: gmailClient,
    mailRepo: repos.mail,
    appRepo: repos.applications,
    jobRepo: repos.jobs,
    approvalRepo: repos.approvals,
    llm,
    approvalManager,
  });

  const outreachService = new OutreachService({
    mailRepo: repos.mail,
    jobRepo: repos.jobs,
    profileRepo: repos.profile,
    factRetriever,
    policyGuard,
    auditLogger,
    gmail: gmailClient,
    llm,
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
    hooks: {
      onJobScored: async (job, _score, resumeId) => {
        const resumes = repos.profile.listResumes();
        const resume =
          (resumeId ? resumes.find((r) => r.id === resumeId) : null) ??
          resumes.find((r) => r.isDefault) ??
          resumes[0];
        if (!resume) return;
        const facts = repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
        const profile = repos.profile.getProfile();
        const tailored = await tailorService.tailorForJob({
          job,
          resume,
          profile,
          allFacts: facts,
        });
        if (tailored.document.validationStatus === 'passed') {
          const latestScore = repos.jobs.getLatestScore(job.id);
          await approvalManager.requestApproval({
            job,
            score: latestScore,
            resume,
          });
          chatAssistantRef.instance?.recordShownJob(job.id, 'dashboard');
          const tgChat = telegramChannel.getStatus().chatId;
          if (tgChat) chatAssistantRef.instance?.recordShownJob(job.id, `telegram:${tgChat}`);
          const ibPhone = inkboxChannel.getStatus().recipientPhone?.replace(/\D+/g, '').slice(-10);
          if (ibPhone) chatAssistantRef.instance?.recordShownJob(job.id, `imessage:${ibPhone}`);
        }
      },
      onPostScoring: async () => {
        const prefs = repos.profile.getProfile()?.preferences;
        approvalManager.expireStaleApprovals(
          prefs?.approvalExpiryHours ?? config.approvalExpiryHours,
        );
      },
      onNotifyUser: async (message) => {
        await approvalManager.notify(message);
      },
      onTrack: async () => {
        if (gmailClient.isConfigured()) {
          await replyTracker.syncFromGmail(25);
        }
      },
    },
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
    applicationRunner,
    gmailClient,
    replyTracker,
    outreachService,
    orchestrator,
    repos,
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

  const chatAssistant = new ChatAssistant({
    llm,
    approvalRepo: repos.approvals,
    jobRepo: repos.jobs,
    profileRepo: repos.profile,
    answerRepo: repos.answers,
    settingsRepo: repos.settings,
    auditLogger,
    decideApproval: (approvalId, decision) => approvalManager.decideApproval(approvalId, decision),
    requestApprovalForJob: async (jobId) => {
      const job = repos.jobs.getById(jobId);
      if (!job) throw new Error('Job not found');
      const score = repos.jobs.getLatestScore(jobId);
      const resume = score?.resumeId ? repos.profile.getResume(score.resumeId) : null;
      return approvalManager.requestApproval({ job, score, resume });
    },
    triggerRun: async (opts) => {
      const { runId } = await orchestrator.runOnce('manual', opts);
      return runId;
    },
    stopRun: () => orchestrator.requestStop(),
    getStatusSummary: getStatusText,
    draftCompanyEmail: async ({ jobId, toEmail }) => {
      const job = repos.jobs.getById(jobId);
      if (!job) throw new Error('Job not found');
      const fallbackDomain = job.company.toLowerCase().replace(/[^a-z0-9]/g, '') || 'company';
      const draft = await outreachService.draftRecruiterOutreach({
        job,
        toEmail: toEmail || `careers@${fallbackDomain}.com`,
      });
      return {
        subject: draft.subject,
        body: draft.body,
        savedToGmail: gmailClient.isConfigured(),
      };
    },
    embedText: async (q, localOnlyMode) => {
      const res = await embeddings.embed(q, { localOnlyMode });
      return res.vector;
    },
    embedAnswer: async (q) => {
      const res = await embeddings.embed(q, {
        localOnlyMode: repos.profile.getProfile()?.preferences.localOnlyMode,
      });
      return Buffer.from(new Float32Array(res.vector).buffer);
    },
  });
  chatAssistantRef.instance = chatAssistant;
  ctx.chatAssistant = chatAssistant;
  chatRef.fn = (text, sessionId) => chatAssistant.handleMessage(text, sessionId);

  return ctx;
}
