#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { ensureDataDirs, loadConfig } from '@jobpilot/core';
import { exportAllData } from '@jobpilot/db';
import {
  createServerContext,
  ensurePasscodeInitialized,
  resetPasscode,
  startServer,
} from '@jobpilot/server';
import { runEvalSuite } from '@jobpilot/tailor';

export function buildCli(): Command {
  const program = new Command();

  program
    .name('jobpilot')
    .description('Local-first autonomous job-application agent')
    .version('0.1.0');

  program
    .command('init')
    .description('Initialize ~/.jobpilot data directory, database, and one-time passcode')
    .action(async () => {
      const config = loadConfig();
      ensureDataDirs(config.paths);
      const ctx = await createServerContext(config);
      try {
        const passcode = ensurePasscodeInitialized(ctx.repos.settings);
        console.log(`Initialized jobpilot home at: ${config.paths.home}`);
        console.log(`Database ready at: ${config.paths.dbPath}`);
        if (passcode) {
          console.log('');
          console.log('====================================================');
          console.log(`ONE-TIME DASHBOARD PASSCODE: ${passcode}`);
          console.log('Save this passcode now; it will not be shown again.');
          console.log('To reset later, run: jobpilot reset-passcode');
          console.log('====================================================');
        } else {
          console.log('Passcode already initialized. Use "jobpilot reset-passcode" to rotate.');
        }
      } finally {
        ctx.dbHandle.close();
      }
    });

  program
    .command('start')
    .description('Start the jobpilot web dashboard, API server, and scheduler')
    .option('--host <host>', 'Bind host')
    .option('--port <port>', 'Bind port')
    .action(async (opts: { host?: string; port?: string }) => {
      const config = loadConfig();
      ensureDataDirs(config.paths);

      // Ensure passcode exists and print if this is first launch
      const preCtx = await createServerContext(config);
      const firstPasscode = ensurePasscodeInitialized(preCtx.repos.settings);
      preCtx.dbHandle.close();

      if (firstPasscode) {
        console.log('====================================================');
        console.log(`FIRST-RUN DASHBOARD PASSCODE: ${firstPasscode}`);
        console.log('Save this passcode now; it will not be shown again.');
        console.log('====================================================');
      }

      const started = await startServer({
        host: opts.host,
        port: opts.port ? Number(opts.port) : undefined,
      });
      console.log(`jobpilot running at ${started.url}`);
    });

  program
    .command('doctor')
    .description('Check local environment, database integrity, Ollama, and integrations')
    .action(async () => {
      const config = loadConfig();
      const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

      const major = Number(process.versions.node.split('.')[0]);
      checks.push({
        name: 'Node.js (>=22)',
        ok: major >= 22,
        detail: process.version,
      });

      ensureDataDirs(config.paths);
      checks.push({
        name: 'Data directory',
        ok: fs.existsSync(config.paths.home),
        detail: config.paths.home,
      });

      const ctx = await createServerContext(config, { disableFileLogs: true });
      try {
        const dbOk = ctx.dbHandle.checkIntegrity();
        checks.push({
          name: 'SQLite integrity',
          ok: dbOk,
          detail: config.paths.dbPath,
        });

        try {
          const ollamaTagsUrl = config.ollamaBaseUrl.replace(/\/v1\/?$/, '') + '/api/tags';
          const resp = await fetch(ollamaTagsUrl, { signal: AbortSignal.timeout(2500) });
          checks.push({
            name: 'Ollama reachability',
            ok: resp.ok,
            detail: resp.ok ? `Reachable at ${config.ollamaBaseUrl}` : `HTTP ${resp.status}`,
          });
        } catch {
          checks.push({
            name: 'Ollama reachability',
            ok: false,
            detail: `Not reachable at ${config.ollamaBaseUrl} (start with "ollama serve" if using local LLM)`,
          });
        }

        checks.push({
          name: 'Telegram bot token',
          ok: Boolean(process.env.TELEGRAM_BOT_TOKEN || ctx.repos.settings.get('telegram_token')),
          detail: process.env.TELEGRAM_BOT_TOKEN ? 'Configured in env' : 'Not configured yet',
        });

        checks.push({
          name: 'Gmail credentials',
          ok: Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
          detail: process.env.GMAIL_USER ? `User ${process.env.GMAIL_USER}` : 'Not configured yet',
        });
      } finally {
        ctx.dbHandle.close();
      }

      for (const c of checks) {
        const mark = c.ok ? '[PASS]' : '[WARN]';
        console.log(`${mark} ${c.name}: ${c.detail}`);
      }
    });

  program
    .command('backup')
    .description('Create an immediate database backup in ~/.jobpilot/backups')
    .action(async () => {
      const config = loadConfig();
      const ctx = await createServerContext(config, { disableFileLogs: true });
      try {
        const file = await ctx.dbHandle.backup(config.paths.backupsDir, 'manual');
        console.log(`Backup written to: ${file}`);
      } finally {
        ctx.dbHandle.close();
      }
    });

  program
    .command('reset-passcode')
    .description('Generate a new dashboard passcode and revoke existing sessions')
    .action(async () => {
      const config = loadConfig();
      const ctx = await createServerContext(config, { disableFileLogs: true });
      try {
        const passcode = resetPasscode(ctx.repos.settings, ctx.repos.sessions);
        console.log(`NEW DASHBOARD PASSCODE: ${passcode}`);
      } finally {
        ctx.dbHandle.close();
      }
    });

  program
    .command('export-data')
    .description('Export non-secret database records to JSON')
    .option('-o, --out <file>', 'Output JSON file path')
    .action(async (opts: { out?: string }) => {
      const config = loadConfig();
      const ctx = await createServerContext(config, { disableFileLogs: true });
      try {
        const payload = JSON.stringify(exportAllData(ctx.dbHandle.db), null, 2);
        if (opts.out) {
          const outPath = path.resolve(opts.out);
          fs.writeFileSync(outPath, payload, 'utf8');
          console.log(`Exported data to: ${outPath}`);
        } else {
          console.log(payload);
        }
      } finally {
        ctx.dbHandle.close();
      }
    });

  program
    .command('run-once')
    .description('Execute one pipeline cycle immediately')
    .action(async () => {
      const config = loadConfig();
      const ctx = await createServerContext(config);
      try {
        const { runId, stats } = await ctx.orchestrator.runOnce('manual');
        console.log(`Run ${runId} completed:`, JSON.stringify(stats));
      } finally {
        ctx.dbHandle.close();
      }
    });

  program
    .command('eval')
    .description('Run prompt and grounding evaluation suite against fixtures/')
    .option('-f, --file <path>', 'Eval fixture JSON path')
    .action(async (opts: { file?: string }) => {
      const __dirname = path.dirname(fileURLToPath(import.meta.url));
      const defaultPath = path.resolve(__dirname, '../../../fixtures/eval/eval-cases.json');
      const target = opts.file ? path.resolve(opts.file) : defaultPath;
      const result = await runEvalSuite(target);
      for (const d of result.details) {
        console.log(`${d.ok ? '[PASS]' : '[FAIL]'} ${d.id}: ${d.note}`);
      }
      console.log(`Eval summary: ${result.passed}/${result.total} passed`);
      if (result.failed > 0) {
        process.exitCode = 1;
      }
    });

  return program;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  void buildCli().parseAsync(process.argv);
}
