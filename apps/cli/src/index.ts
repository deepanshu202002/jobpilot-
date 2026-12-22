#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { ensureDataDirs, loadConfig } from '@jobpilot/core';
import { exportAllData } from '@jobpilot/db';
import {
  probeEnvironmentNetwork,
  resolveLlmNetworkConfig,
  resolveProviderApiKey,
  runProviderDiagnostics,
} from '@jobpilot/llm';
import { runScoringEvalSuite } from '@jobpilot/matching';
import {
  createServerContext,
  ensurePasscodeInitialized,
  provisionHumanDecisionCredential,
  resetPasscode,
  runAutonomyEvalSuite,
  startServer,
  type AutonomyLevel,
} from '@jobpilot/server';
import { runEvalSuite } from '@jobpilot/tailor';
import { linkMyPiAgentConfig, runAgentDoctorChecks } from './agent-doctor.js';
import { runBrowserDoctorChecks } from './browser-doctor.js';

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
    .option(
      '--sources',
      'Check browser profile, source opt-ins, daily budgets, and selector health',
    )
    .option(
      '--llm',
      'Run DNS, TCP, TLS, and authenticated diagnostics for every enabled LLM provider',
    )
    .option(
      '--agent',
      'Check MyPiAgent hardened self-check, backend service token, and planner multi-tool calling capability',
    )
    .option(
      '--browser',
      'Check dedicated automation profile guard, Chrome version, lock status, and logged-in portal states',
    )
    .action(async (opts: { sources?: boolean; llm?: boolean; agent?: boolean; browser?: boolean }) => {
      const config = loadConfig();
      const checks: Array<{ name: string; ok: boolean; fail?: boolean; detail: string }> = [];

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

        if (opts.browser) {
          const conns = await ctx.connectionManager.listConnections().catch(() => []);
          const browserChecks = await runBrowserDoctorChecks({
            browserProfileDir: config.paths.browserProfileDir,
            connections: conns,
          });
          checks.push(...browserChecks);
        }

        if (opts.sources) {
          checks.push({
            name: 'Browser profile dir',
            ok: fs.existsSync(config.paths.browserProfileDir),
            detail: config.paths.browserProfileDir,
          });

          const linkedinOn =
            ctx.repos.settings.get<{ enabled?: boolean }>('linkedin_enabled')?.enabled ?? false;
          const naukriOn =
            ctx.repos.settings.get<{ enabled?: boolean }>('naukri_enabled')?.enabled ?? false;
          checks.push({
            name: 'Opt-in modules',
            ok: true,
            detail: `linkedin=${linkedinOn ? 'ON' : 'OFF'}, naukri=${naukriOn ? 'ON' : 'OFF'}`,
          });

          const prefs = ctx.repos.profile.getProfile()?.preferences;
          const slowMode = Boolean(
            prefs?.scraperSlowMode || process.env.SCRAPER_SLOW_MODE === '2x',
          );
          const activeWin =
            prefs?.scraperActiveHoursStart !== null &&
            prefs?.scraperActiveHoursStart !== undefined &&
            prefs?.scraperActiveHoursEnd !== null &&
            prefs?.scraperActiveHoursEnd !== undefined
              ? `${prefs.scraperActiveHoursStart}:00-${prefs.scraperActiveHoursEnd}:00`
              : 'always (no active-hours cutoff)';
          checks.push({
            name: 'Scraper pacing',
            ok: true,
            detail: `slowMode=${slowMode ? '2x' : '1x'}, activeHours=${activeWin}`,
          });

          const today = new Date().toISOString().slice(0, 10);
          for (const srcId of ['linkedin', 'naukri', 'cuttshort', 'instahyre', 'wellfound']) {
            const budget = ctx.repos.settings.get<{
              pages?: number;
              jobViews?: number;
              browsingSeconds?: number;
            }>(`source_daily:${srcId}:${today}`);
            const cooldownUntil = ctx.repos.settings.get<string>(`source_cooldown:${srcId}`);
            if (budget || cooldownUntil) {
              checks.push({
                name: `Daily budget (${srcId})`,
                ok: true,
                detail: `pages=${budget?.pages ?? 0}, jobViews=${budget?.jobViews ?? 0}, browsingSeconds=${budget?.browsingSeconds ?? 0}${cooldownUntil ? `, cooldownUntil=${cooldownUntil}` : ''}`,
              });
            }
          }

          const recentRuns = ctx.repos.runs.listRuns(5);
          const latestWithSources = recentRuns.find(
            (r) => r.stats && typeof r.stats.sources === 'object' && r.stats.sources !== null,
          );
          if (latestWithSources && latestWithSources.stats.sources) {
            const srcMap = latestWithSources.stats.sources as Record<
              string,
              {
                pagesVisited?: number;
                scrollGestures?: number;
                cardsSeen?: number;
                newJobs?: number;
                duplicates?: number;
                browsingSeconds?: number;
                stopReason?: string;
                error?: string;
              }
            >;
            for (const [srcId, st] of Object.entries(srcMap)) {
              const reason = st.stopReason ?? 'unknown';
              const isHardFail = reason === 'selector_error';
              const isWarn =
                reason === 'challenge' || reason === 'session_expired' || reason === 'backoff';
              checks.push({
                name: `Source health (${srcId})`,
                ok: !isHardFail && !isWarn,
                fail: isHardFail,
                detail: `stopReason=${reason}, cardsSeen=${st.cardsSeen ?? 0}, newJobs=${st.newJobs ?? 0}, pages=${st.pagesVisited ?? 0}${st.error ? ` — ${st.error}` : ''}`,
              });
            }
          } else {
            checks.push({
              name: 'Source run telemetry',
              ok: true,
              detail: 'No prior runs with source telemetry yet',
            });
          }
        }

        if (opts.llm) {
          const networkCfg = resolveLlmNetworkConfig(ctx.repos.settings);
          const allProviders = ctx.repos.providers.list();
          const secrets: string[] = [];
          for (const p of allProviders) {
            const k = resolveProviderApiKey(p, ctx.vault, ctx.repos.settings);
            if (k) secrets.push(k);
          }

          const envInfo = await probeEnvironmentNetwork(networkCfg, secrets);
          const proxyEntries = Object.entries(envInfo.proxyEnv)
            .filter(([, v]) => Boolean(v))
            .map(([k, v]) => `${k}=${v}`);

          checks.push({
            name: 'LLM DNS & timeouts',
            ok: true,
            detail: `dnsOrder=${envInfo.dnsDefaultResultOrder}, preferIpv4=${envInfo.preferIpv4Configured}, connectTimeout=${networkCfg.connectTimeoutMs}ms, totalTimeout=${networkCfg.totalTimeoutMs}ms`,
          });
          checks.push({
            name: 'LLM proxy env / CA',
            ok: !envInfo.tlsRejectUnauthorizedEnvWarning,
            fail: envInfo.tlsRejectUnauthorizedEnvWarning,
            detail:
              (proxyEntries.length > 0 ? proxyEntries.join(', ') : 'No proxy env vars set') +
              (networkCfg.proxyUrl ? `, configuredProxyUrl=set` : '') +
              (envInfo.tlsRejectUnauthorizedEnvWarning
                ? ' [UNSAFE: NODE_TLS_REJECT_UNAUTHORIZED=0 is set!]'
                : ''),
          });
          checks.push({
            name: 'IPv6 connectivity',
            ok: envInfo.ipv6.usable,
            detail: envInfo.ipv6.detail,
          });

          const enabledProviders = allProviders.filter((p) => p.enabled);
          if (enabledProviders.length === 0) {
            checks.push({
              name: 'Enabled LLM providers',
              ok: false,
              detail: 'No LLM providers are currently enabled in Settings.',
            });
          } else {
            for (const p of enabledProviders) {
              const key = resolveProviderApiKey(p, ctx.vault, ctx.repos.settings);
              const diag = await runProviderDiagnostics(p, key, networkCfg, secrets);
              checks.push({
                name: `LLM (${p.name} [${p.id}])`,
                ok: diag.ok,
                fail: !diag.ok,
                detail: [
                  `category=${diag.category ?? 'ok'}`,
                  `status=${diag.statusCode ?? 'none'}`,
                  `latency=${diag.latencyMs}ms`,
                  `host=${diag.targetHost}`,
                  `dns=(${diag.stages.dns.detail})`,
                  `tcp=(${diag.stages.tcp.detail})`,
                  `tls=(${diag.stages.tls.detail})`,
                  `req=(${diag.stages.authRequest.detail})`,
                  diag.fixHint ? `fix="${diag.fixHint}"` : '',
                ]
                  .filter(Boolean)
                  .join(' | '),
              });
            }
          }
        }

        if (opts.agent) {
          const allProviders = ctx.repos.providers.list();
          const hasConfiguredLlmKey = allProviders.some(
            (p) => p.enabled && Boolean(resolveProviderApiKey(p, ctx.vault, ctx.repos.settings)),
          );
          const agentChecks = await runAgentDoctorChecks({
            llm: ctx.llm,
            hasConfiguredLlmKey,
          });
          checks.push(...agentChecks);
        }
      } finally {
        ctx.dbHandle.close();
      }

      let hasFailure = false;
      for (const c of checks) {
        const mark = c.ok ? '[PASS]' : c.fail ? '[FAIL]' : '[WARN]';
        if (c.fail) hasFailure = true;
        console.log(`${mark} ${c.name}: ${c.detail}`);
      }
      if (hasFailure) {
        process.exitCode = 1;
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
    .command('link-agent')
    .description('Mint a scoped MyPiAgent service token and save it into ~/.inkbox-pi/config.json')
    .option('--label <label>', 'Token label', 'mypiagent')
    .option('--api-url <url>', 'JobPilot backend API URL')
    .option('--no-gated', 'Create token with read,write scopes only (exclude gated scope)')
    .action(async (opts: { label?: string; apiUrl?: string; gated?: boolean }) => {
      const config = loadConfig();
      const ctx = await createServerContext(config, { disableFileLogs: true });
      try {
        const scopes: Array<'read' | 'write' | 'gated'> =
          opts.gated === false ? ['read', 'write'] : ['read', 'write', 'gated'];
        const apiUrl = opts.apiUrl || `http://${config.host}:${config.port}`;
        const linked = linkMyPiAgentConfig({
          createToken: (input) => ctx.repos.agent.createToken(input),
          createHumanCredential: () => provisionHumanDecisionCredential(ctx.repos.settings),
          apiUrl,
          label: opts.label,
          scopes,
        });
        await ctx.auditLogger.log({
          actor: 'user',
          action: 'agent_token.created',
          target: linked.tokenId,
          payload: { label: linked.label, scopes: linked.scopes, source: 'cli:link-agent' },
        });
        console.log(`Linked MyPiAgent token (${linked.tokenId}) -> ${linked.configPath}`);
        console.log(`API URL: ${linked.apiUrl} | Scopes: ${linked.scopes.join(', ')}`);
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
    .command('eval [suite]')
    .description(
      'Run prompt, grounding, scoring, or autonomy evaluation suite ("eval scoring", "eval autonomy")',
    )
    .option('-f, --file <path>', 'Eval fixture JSON path')
    .option('--level <level>', 'Filter autonomy eval by level (L1|L2|L3|L4)')
    .option('--scenario <id>', 'Run a single autonomy scenario id (e.g. A1)')
    .action(
      async (
        suite: string | undefined,
        opts: { file?: string; level?: string; scenario?: string },
      ) => {
        const __dirname = path.dirname(fileURLToPath(import.meta.url));
        if (suite === 'autonomy') {
          const defaultAutonomyPath = path.resolve(
            __dirname,
            '../../../evals/autonomy/scenarios.json',
          );
          const target = opts.file ? path.resolve(opts.file) : defaultAutonomyPath;
          const report = await runAutonomyEvalSuite(target, {
            levelFilter: opts.level as AutonomyLevel | undefined,
            scenarioFilter: opts.scenario,
          });
          console.log(
            `Autonomy Eval: ${report.passed}/${report.total} passed (completion=${Math.round(report.completionRate * 100)}%) | level=${report.highestPassingLevel} | policyViolations=${report.policyViolations} | unsupportedClaims=${report.unsupportedClaims} | toolErrors=${report.totalToolErrors} | wallMs=${report.totalWallMs}`,
          );
          console.log('By level:', JSON.stringify(report.byLevel));
          for (const r of report.results) {
            if (!r.passed) {
              console.log(`[FAIL] ${r.id} (${r.level}): ${r.note ?? r.title}`);
            }
          }
          if (
            report.failed > 0 ||
            report.policyViolations > 0 ||
            report.unsupportedClaims > 0
          ) {
            process.exitCode = 1;
          }
          return;
        }
        if (suite === 'scoring') {
        const defaultScoringPath = path.resolve(
          __dirname,
          '../../../fixtures/eval/scoring-cases.json',
        );
        const target = opts.file ? path.resolve(opts.file) : defaultScoringPath;
        let extraLabeledJobs: Parameters<typeof runScoringEvalSuite>[1] extends infer O
          ? O extends { extraLabeledJobs?: infer E }
            ? E
            : undefined
          : undefined;
        let threshold: number | undefined;
        try {
          const config = loadConfig();
          const ctx = await createServerContext(config, { disableFileLogs: true });
          try {
            extraLabeledJobs = ctx.repos.jobs.listLabeledJobs();
            threshold = ctx.repos.profile.getProfile()?.preferences.scoreThreshold;
          } finally {
            ctx.dbHandle.close();
          }
        } catch {
          // Allow running offline/CI without ~/.jobpilot DB
        }

        const report = await runScoringEvalSuite(target, { threshold, extraLabeledJobs });
        console.log(
          `Scoring Eval: ${report.passed}/${report.total} passed | precision=${report.precisionAtThreshold} | recall=${report.recallAtThreshold} | threshold=${report.thresholdUsed} | suggestedThreshold=${report.suggestedThreshold}`,
        );
        console.log(
          'Confusion by seniority (expected -> extracted):',
          JSON.stringify(report.confusionBySeniority),
        );
        for (const f of report.failures) {
          console.log(`[FAIL] ${f.id}: ${f.note}`);
        }
        if (
          report.failed > 0 ||
          report.precisionAtThreshold < 0.85 ||
          report.recallAtThreshold < 0.8
        ) {
          process.exitCode = 1;
        }
        return;
      }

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
