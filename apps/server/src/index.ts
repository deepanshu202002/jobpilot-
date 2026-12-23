import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { createServerContext } from './context.js';

export * from './app.js';
export * from './agent-auth.js';
export * from './auth.js';
export * from './autonomy-eval.js';
export * from './context.js';
export * from './middleware.js';
export {
  BrowserProfileIsolationError,
  assertDedicatedBrowserProfileDir,
  inspectDedicatedBrowserProfile,
  isBrowserProfileLocked,
  type BrowserLockStatus,
  type DedicatedBrowserInspection,
} from '@jobpilot/apply';

export async function startServer(options?: { host?: string; port?: number }) {
  const config = loadConfig();
  if (options?.host) config.host = options.host;
  if (options?.port) config.port = options.port;

  const ctx = await createServerContext(config);

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const webDistDir = path.resolve(__dirname, '../../web/dist');

  const { app } = createApp(ctx, { webDistDir });

  // Nightly backup at 02:30 local time
  ctx.scheduler.schedule('nightly-backup', '30 2 * * *', async () => {
    try {
      const backupFile = await ctx.dbHandle.backup(ctx.config.paths.backupsDir, 'nightly');
      ctx.logger.info({ backupFile }, 'Nightly SQLite backup completed');
    } catch (err) {
      ctx.logger.error({ err }, 'Nightly backup failed');
    }
  });

  // Pipeline schedule
  const profile = ctx.repos.profile.getProfile();
  const pipelineCron = profile?.preferences.scheduleCron ?? config.scheduleCron;
  ctx.scheduler.schedule(
    'pipeline',
    pipelineCron,
    async () => {
      try {
        await ctx.triggerRun?.('schedule');
      } catch (err) {
        ctx.logger.error({ err }, 'Scheduled pipeline run failed');
      }
    },
    { timeZone: 'Asia/Kolkata' },
  );

  // Daily summary at 19:00 local time
  ctx.scheduler.schedule('daily-summary', '0 19 * * *', async () => {
    try {
      const summary = ctx.replyTracker.buildDailySummary();
      await ctx.approvalManager.notify(summary);
    } catch (err) {
      ctx.logger.error({ err }, 'Daily summary dispatch failed');
    }
  });

  // Periodic Gmail reply/bounce sync (every 30m)
  ctx.scheduler.schedule('mail-reply-sync', 'interval:30m', async () => {
    try {
      if (ctx.gmailClient.isConfigured()) {
        await ctx.replyTracker.syncFromGmail(25);
      }
    } catch (err) {
      ctx.logger.warn({ err }, 'Scheduled Gmail sync failed');
    }
  });

  // Single polite follow-up draft check (every 6h; drafts only, never auto-sends)
  ctx.scheduler.schedule('mail-follow-up-drafts', 'interval:6h', async () => {
    try {
      const drafts = await ctx.outreachService.generateFollowUpDrafts();
      if (drafts.length > 0) {
        await ctx.approvalManager.notify(
          `Drafted ${drafts.length} polite follow-up email(s) awaiting your approval in Outreach & Mail.`,
        );
      }
    } catch (err) {
      ctx.logger.warn({ err }, 'Follow-up draft check failed');
    }
  });

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(config.port, config.host, () => resolve(s));
    s.requestTimeout = 360_000;
  });

  if (ctx.telegramChannel.getStatus().hasToken) {
    await ctx.telegramChannel.start();
  }
  if (ctx.inkboxChannel.isConfigured()) {
    await ctx.inkboxChannel.start();
  }

  ctx.logger.info({ url: `http://${config.host}:${config.port}` }, 'jobpilot server listening');

  const shutdown = async () => {
    ctx.scheduler.stopAll();
    ctx.stopRun?.();
    await ctx.waitForActiveRun?.();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    server.close(() => {
      ctx.dbHandle.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { ctx, server, url: `http://${config.host}:${config.port}` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  void startServer();
}
