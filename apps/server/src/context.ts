import type { Logger } from 'pino';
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
import { PipelineOrchestrator } from '@jobpilot/agents';
import {
  AnswerBankResolver,
  ApplicationRunner,
  BrowserManager,
  PersistentBrowserJobScraper,
} from '@jobpilot/apply';
import { ApprovalManager, InkboxChannel, TelegramChannel } from '@jobpilot/channels';
import { ComposioLoggingPlugin, PluginRegistry } from '@jobpilot/plugins';
import {
  CuttshortSource,
  LinkedInJobsSource,
  NaukriSource,
  type SourceRegistry,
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
  triggerRun?: (trigger: 'manual' | 'schedule') => Promise<string>;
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

  const llm = new LlmService(repos.providers, repos.settings, vault, eventBus);
  const embeddings = new EmbeddingService(repos.providers, repos.settings, vault);
  const factRetriever = new FactRetriever(repos.profile, embeddings);
  const sourceRegistry = createDefaultSourceRegistry(policyGuard);
  const scorer = new JobScorer(repos.jobs, llm, embeddings);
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

  const telegramChannel = new TelegramChannel(
    repos.settings,
    vault,
    async (approvalId, decision) => {
      await approvalManager.decideApproval(approvalId, decision);
    },
  );
  approvalManager.registerChannel(telegramChannel);

  const inkboxChannel = new InkboxChannel(repos.settings, vault);
  approvalManager.registerChannel(inkboxChannel);

  const pluginRegistry = new PluginRegistry();
  const composioPlugin = new ComposioLoggingPlugin(repos.settings, vault);
  pluginRegistry.register(composioPlugin);

  const browserManager = new BrowserManager(config.paths.browserProfileDir);
  const browserScraper = new PersistentBrowserJobScraper(browserManager);
  sourceRegistry.register(new NaukriSource(policyGuard, browserScraper));
  sourceRegistry.register(new CuttshortSource(policyGuard, browserScraper));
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
        }
      },
      onPostScoring: async () => {
        const prefs = repos.profile.getProfile()?.preferences;
        approvalManager.expireStaleApprovals(
          prefs?.approvalExpiryHours ?? config.approvalExpiryHours,
        );
      },
      onTrack: async () => {
        if (gmailClient.isConfigured()) {
          await replyTracker.syncFromGmail(25);
        }
      },
    },
  });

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
    triggerRun: async (trigger) => {
      const { runId } = await orchestrator.runOnce(trigger);
      return runId;
    },
  };

  return ctx;
}
