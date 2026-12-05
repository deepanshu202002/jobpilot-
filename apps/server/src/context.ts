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
import { EmbeddingService, FactRetriever } from '@jobpilot/rag';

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

  return {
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
    repos,
  };
}
