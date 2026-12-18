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
  AgentRepository,
  AnswerBankRepository,
  ApplicationRepository,
  ApprovalRepository,
  ContactsRepository,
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
import { ContactDiscoveryService } from '@jobpilot/contacts';
import { resolveMailPreferences } from '@jobpilot/shared';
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
  contactDiscovery: ContactDiscoveryService;
  replyTracker: ReplyTracker;
  outreachService: OutreachService;
  orchestrator: PipelineOrchestrator;
  chatAssistant?: ChatAssistant;
  repos: {
    agent: AgentRepository;
    settings: SettingsRepository;
    providers: ProviderRepository;
    profile: ProfileRepository;
    jobs: JobRepository;
    approvals: ApprovalRepository;
    applications: ApplicationRepository;
    answers: AnswerBankRepository;
    contacts: ContactsRepository;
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
    agent: new AgentRepository(dbHandle.db),
    settings: new SettingsRepository(dbHandle.db),
    providers: new ProviderRepository(dbHandle.db),
    profile: new ProfileRepository(dbHandle.db),
    jobs: new JobRepository(dbHandle.db),
    approvals: new ApprovalRepository(dbHandle.db),
    applications: new ApplicationRepository(dbHandle.db),
    answers: new AnswerBankRepository(dbHandle.db),
    contacts: new ContactsRepository(dbHandle.db),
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
        if (/session|login|challenge/i.test(message)) {
          repos.agent.enqueueNotification({
            eventType: 'session_needed',
            dedupeKey: `session_notice:${message.slice(0, 80)}:${new Date().toISOString().slice(0, 13)}`,
            verbatimText: message,
            metadata: { source: 'orchestrator_hook' },
          });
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
  // picks them up proactively even after being offline.
  eventBus.subscribe((ev) => {
    try {
      if (ev.type === 'run.finished') {
        const stats = (ev.stats ?? {}) as Record<string, unknown>;
        const sources = (stats.sources ?? {}) as Record<string, { stopReason?: string }>;
        const sessionNeeded = Object.entries(sources)
          .filter(([, s]) => s?.stopReason === 'session_expired' || s?.stopReason === 'challenge')
          .map(([name]) => name);

        if (sessionNeeded.length > 0) {
          repos.agent.enqueueNotification({
            eventType: 'session_needed',
            dedupeKey: `session_needed:${ev.runId}`,
            verbatimText: `Browser login/session needed for: ${sessionNeeded.join(', ')}. Open Settings -> Connections -> Open Browser Login on desktop.`,
            metadata: { runId: ev.runId, sources: sessionNeeded },
          });
        } else if (ev.status === 'failed') {
          repos.agent.enqueueNotification({
            eventType: 'task_failed',
            dedupeKey: `run_failed:${ev.runId}`,
            verbatimText: `Pipeline run ${ev.runId} failed: ${String(stats.error ?? 'Unknown error')}`,
            metadata: { runId: ev.runId },
          });
        } else if (ev.status === 'completed') {
          const discovered = Number(stats.discovered ?? 0);
          const aboveThreshold = Number(stats.aboveThreshold ?? 0);
          repos.agent.enqueueNotification({
            eventType: 'task_completed',
            dedupeKey: `run_completed:${ev.runId}`,
            verbatimText: `Pipeline run ${ev.runId} finished (${discovered} discovered, ${aboveThreshold} matched).`,
            metadata: { runId: ev.runId, discovered, aboveThreshold },
          });
        }
      } else if (ev.type === 'outreach.updated' && ev.status === 'replied') {
        const outreach = repos.mail.getOutreach(ev.outreachId);
        const job = repos.jobs.getById(ev.jobId);
        repos.agent.enqueueNotification({
          eventType: 'reply_received',
          dedupeKey: `reply_received:${ev.outreachId}`,
          verbatimText: job
            ? `Recruiter reply received for J-${job.id.slice(0, 8)} (${job.title} at ${job.company}) from ${outreach?.toEmail ?? 'contact'}.`
            : `Recruiter reply received for outreach ${ev.outreachId}.`,
          metadata: { outreachId: ev.outreachId, jobId: ev.jobId },
        });
      } else if (ev.type === 'approval.requested') {
        const job = repos.jobs.getById(ev.jobId);
        if (job) {
          const score = repos.jobs.getLatestScore(job.id);
          repos.agent.enqueueNotification({
            eventType: 'approval_needed',
            dedupeKey: `approval_needed:job:${ev.approvalId}`,
            verbatimText: `[Approval Needed: Application] J-${job.id.slice(0, 8)} — ${job.title} at ${job.company} (score=${score?.score ?? 'n/a'}). Reply "approve ${ev.approvalId}" or open Dashboard Approvals.`,
            metadata: { approvalId: ev.approvalId, jobId: job.id },
          });
        }
      }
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
    applicationRunner,
    gmailClient,
    contactDiscovery,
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
    policyGuard,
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
    findCompanyContact: async ({ jobId, forceRefresh }) => {
      const job = repos.jobs.getById(jobId);
      if (!job) throw new Error('Job not found');
      return contactDiscovery.discoverForJob(job, { forceRefresh });
    },
    writeApplicationEmail: async (params) => {
      const job = repos.jobs.getById(params.jobId);
      if (!job) throw new Error('Job not found');
      let contactId = params.contactId;
      let toEmail = params.toEmail;
      if (!contactId && !toEmail) {
        const discovered = await contactDiscovery.discoverForJob(job);
        const top = discovered.eligibleContacts[0];
        if (!top) {
          throw new Error(discovered.message);
        }
        contactId = top.id;
        toEmail = top.email;
      }
      return outreachService.composeOutreachEmail({
        job,
        contactId,
        toEmail,
        tone: params.tone,
        customInstructions: params.customInstructions,
        attachResume: params.attachResume ?? true,
        attachCoverLetter: params.attachCoverLetter ?? false,
        confirmedSensitiveContact: params.confirmedSensitiveContact,
      });
    },
    writeCoverLetter: async ({ jobId, tone }) => {
      const job = repos.jobs.getById(jobId);
      if (!job) throw new Error('Job not found');
      const profile = repos.profile.getProfile();
      const score = repos.jobs.getLatestScore(jobId);
      const resumes = repos.profile.listResumes();
      const resume =
        (score?.resumeId ? resumes.find((r) => r.id === score.resumeId) : null) ??
        resumes.find((r) => r.isDefault) ??
        resumes[0] ??
        null;
      const facts = repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
      const companyFacts = repos.contacts.getCompanyByName(job.company)?.contextFacts ?? [];
      return tailorService.generateCoverLetter({
        job,
        resume,
        profile,
        allFacts: facts,
        requirements: score?.requirements,
        companyContext: companyFacts,
        tone,
      });
    },
    requestEmailApproval: async ({ outreachId }) => {
      const updated = await outreachService.requestApproval(outreachId, 'chat');
      const job = repos.jobs.getById(updated.jobId);
      if (!job) throw new Error('Job not found');
      const contact = updated.contactId ? repos.contacts.getContactById(updated.contactId) : null;
      await approvalManager.requestOutreachApproval({
        outreachId: updated.id,
        job,
        toEmail: updated.toEmail,
        contactType: contact?.type,
        verifiedMx: contact?.verifiedMx,
        subject: updated.subject,
        bodyExcerpt: updated.body,
        attachments: updated.attachments.map((a) => a.filename),
        validationStatus: updated.validationStatus,
        violations: updated.violations,
        approvalHash: updated.approvalHash ?? '',
        previewBaseUrl: process.env.JOBPILOT_PUBLIC_URL ?? null,
      });
      const attStr =
        updated.attachments.length > 0
          ? ` with ${updated.attachments.map((a) => a.filename).join(', ')}`
          : '';
      return {
        outreach: updated,
        readBackSummary: `Send this email to ${updated.toEmail}${attStr} (Subject: "${updated.subject}")?`,
      };
    },
    decideOutreach: async (outreachId, decision) => {
      const updated = await outreachService.decideOutreach(outreachId, decision);
      if (
        decision === 'approved' &&
        resolveMailPreferences(repos.profile.getProfile()?.preferences).mailSendMode === 'send'
      ) {
        return outreachService.sendOutreach(updated.id);
      }
      return updated;
    },
    draftCompanyEmail: async ({ jobId, toEmail, customInstructions }) => {
      const job = repos.jobs.getById(jobId);
      if (!job) throw new Error('Job not found');
      let resolvedEmail = toEmail;
      let contactId: string | undefined;
      if (!resolvedEmail) {
        const discovered = await contactDiscovery.discoverForJob(job);
        const top = discovered.eligibleContacts[0];
        if (!top) {
          throw new Error(discovered.message);
        }
        contactId = top.id;
        resolvedEmail = top.email;
      }
      const draft = await outreachService.composeOutreachEmail({
        job,
        contactId,
        toEmail: resolvedEmail,
        customInstructions,
      });
      return {
        subject: draft.subject,
        body: draft.body,
        savedToGmail: Boolean(draft.gmailDraftId),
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
