import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const envSchema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  JOBPILOT_HOME: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  JOBPILOT_MASTER_KEY: z.string().optional(),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  OLLAMA_BASE_URL: z.string().default('http://127.0.0.1:11434/v1'),
  OLLAMA_MODEL: z.string().default('llama3.1:8b'),
  OLLAMA_EMBEDDING_MODEL: z.string().default('nomic-embed-text'),
  DRY_RUN_DEFAULT: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  DAILY_APPLICATION_CAP: z.coerce.number().int().min(1).max(100).default(10),
  DAILY_OUTREACH_CAP: z.coerce.number().int().min(0).max(50).default(5),
  APPROVAL_EXPIRY_HOURS: z.coerce.number().int().min(1).max(168).default(48),
  SCHEDULE_CRON: z.string().default('0 12,17,21 * * *'),
});

export interface DataPaths {
  home: string;
  dbPath: string;
  resumesDir: string;
  outputsDir: string;
  screenshotsDir: string;
  pdfsDir: string;
  browserProfileDir: string;
  logsDir: string;
  backupsDir: string;
}

export interface AppConfig {
  host: string;
  port: number;
  nodeEnv: 'development' | 'production' | 'test';
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  databaseUrl?: string;
  masterKey?: string;
  sessionTtlHours: number;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbeddingModel: string;
  dryRunDefault: boolean;
  dailyApplicationCap: number;
  dailyOutreachCap: number;
  approvalExpiryHours: number;
  scheduleCron: string;
  paths: DataPaths;
}

export function resolveJobpilotHome(customHome?: string): string {
  const raw = customHome ?? process.env.JOBPILOT_HOME;
  if (!raw || raw.trim() === '') {
    return path.join(os.homedir(), '.jobpilot');
  }
  if (raw.startsWith('~/') || raw === '~') {
    return path.join(os.homedir(), raw.slice(1));
  }
  return path.resolve(raw);
}

export function buildDataPaths(home: string): DataPaths {
  const outputsDir = path.join(home, 'outputs');
  return {
    home,
    dbPath: path.join(home, 'jobpilot.db'),
    resumesDir: path.join(home, 'resumes'),
    outputsDir,
    screenshotsDir: path.join(outputsDir, 'screenshots'),
    pdfsDir: path.join(outputsDir, 'pdfs'),
    browserProfileDir: path.join(home, 'browser-profile'),
    logsDir: path.join(home, 'logs'),
    backupsDir: path.join(home, 'backups'),
  };
}

export function ensureDataDirs(paths: DataPaths): void {
  const dirs = [
    paths.home,
    paths.resumesDir,
    paths.outputsDir,
    paths.screenshotsDir,
    paths.pdfsDir,
    paths.browserProfileDir,
    paths.logsDir,
    paths.backupsDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function loadConfig(options?: { envPath?: string; homeOverride?: string }): AppConfig {
  if (options?.envPath) {
    dotenv.config({ path: options.envPath });
  } else {
    dotenv.config();
  }

  const parsed = envSchema.parse(process.env);
  const home = resolveJobpilotHome(options?.homeOverride ?? parsed.JOBPILOT_HOME);
  const paths = buildDataPaths(home);

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    databaseUrl: parsed.DATABASE_URL || undefined,
    masterKey: parsed.JOBPILOT_MASTER_KEY || undefined,
    sessionTtlHours: parsed.SESSION_TTL_HOURS,
    ollamaBaseUrl: parsed.OLLAMA_BASE_URL,
    ollamaModel: parsed.OLLAMA_MODEL,
    ollamaEmbeddingModel: parsed.OLLAMA_EMBEDDING_MODEL,
    dryRunDefault: parsed.DRY_RUN_DEFAULT,
    dailyApplicationCap: parsed.DAILY_APPLICATION_CAP,
    dailyOutreachCap: parsed.DAILY_OUTREACH_CAP,
    approvalExpiryHours: parsed.APPROVAL_EXPIRY_HOURS,
    scheduleCron: parsed.SCHEDULE_CRON,
    paths,
  };
}
