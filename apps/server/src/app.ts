import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, Router } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import {
  AuthError,
  ExternalServiceError,
  NotFoundError,
  SENIORITY_LEVELS,
  authLoginInputSchema,
  llmNetworkConfigSchema,
  profileInputSchema,
  profilePreferencesSchema,
  providerConfigInputSchema,
} from '@jobpilot/shared';
import { exportAllData, wipeAllData } from '@jobpilot/db';
import { saveProviderApiKey } from '@jobpilot/llm';
import {
  SESSION_COOKIE_NAME,
  ensurePasscodeInitialized,
  hashSessionToken,
  verifyPasscode,
} from './auth.js';
import type { ServerContext } from './context.js';
import {
  type AuthenticatedRequest,
  createRequireAuth,
  csrfOriginCheck,
  errorMiddleware,
  parseBody,
} from './middleware.js';
import { createApplyAndAnswersRouter } from './routes/apply.js';
import { createAgentApiRouter, createAgentTokenAdminRouter } from './routes/agent.js';
import { createApprovalsAndConnectionsRouter } from './routes/approvals.js';
import { createJobsAndSourcesRouter } from './routes/jobs.js';
import { createMailAndOutreachRouter } from './routes/mail.js';
import { createResumesAndFactsRouter } from './routes/resumes-facts.js';

export function createApp(
  ctx: ServerContext,
  options?: { webDistDir?: string },
): { app: Express; getSseClientCount: () => number } {
  const app = express();
  const startedAtMs = Date.now();
  let sseClientCount = 0;

  ensurePasscodeInitialized(ctx.repos.settings);

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          objectSrc: ["'self'", 'blob:'],
          frameSrc: ["'self'", 'blob:'],
          frameAncestors: ["'self'"],
          connectSrc: ["'self'"],
          upgradeInsecureRequests: null,
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(csrfOriginCheck);

  const api = Router();
  const requireAuth = createRequireAuth(ctx.repos.sessions);

  const loginLimiter = rateLimit({
    windowMs: 60_000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many login attempts; please wait a minute.',
        },
      });
    },
  });

  // Public routes
  api.get('/health', (_req, res) => {
    const dbOk = ctx.dbHandle.checkIntegrity();
    res.json({
      status: dbOk ? 'ok' : 'degraded',
      dbOk,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      runActive: ctx.runLock.isLocked(),
      activeRunId: ctx.runLock.getActiveRunId(),
    });
  });

  api.post('/auth/login', loginLimiter, async (req, res) => {
    const body = parseBody(authLoginInputSchema, req.body);
    if (!verifyPasscode(body.passcode, ctx.repos.settings)) {
      await ctx.auditLogger.log({
        actor: 'user',
        action: 'auth.login_failed',
        target: 'session',
      });
      throw new AuthError('Invalid passcode');
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(token);
    const expiresAt = new Date(Date.now() + ctx.config.sessionTtlHours * 3600 * 1000).toISOString();

    ctx.repos.sessions.create(tokenHash, expiresAt);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'auth.login',
      target: 'session',
    });

    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: ctx.config.nodeEnv === 'production',
      path: '/',
      maxAge: ctx.config.sessionTtlHours * 3600 * 1000,
    });
    res.json({ authenticated: true, expiresAt });
  });

  api.post('/auth/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (req.sessionTokenHash) {
      ctx.repos.sessions.deleteByTokenHash(req.sessionTokenHash);
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  api.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ authenticated: true, expiresAt: req.sessionExpiresAt });
  });

  // Scoped agent tool API (service-token authenticated, separate from dashboard cookie auth)
  api.use('/agent', createAgentApiRouter(ctx));

  // Protected dashboard routes below
  api.use(requireAuth);
  api.use(createAgentTokenAdminRouter(ctx));
  api.use(createResumesAndFactsRouter(ctx));
  api.use(createJobsAndSourcesRouter(ctx));
  api.use(createApprovalsAndConnectionsRouter(ctx));
  api.use(createApplyAndAnswersRouter(ctx));
  api.use(createMailAndOutreachRouter(ctx));

  // Setup status
  api.get('/setup/status', (_req, res) => {
    const completedFlag = ctx.repos.settings.get<{ completed: boolean }>('setup_completed');
    const providers = ctx.repos.providers.list();
    const resumes = ctx.repos.profile.listResumes();
    const profile = ctx.repos.profile.getProfile();
    const facts = ctx.repos.profile.listFacts();

    res.json({
      completed: Boolean(completedFlag?.completed),
      steps: {
        providerConfigured: providers.some((p) => p.enabled),
        resumeUploaded: resumes.length > 0,
        profileReviewed: Boolean(profile && (facts.length > 0 || profile.fullName)),
        preferencesSet: Boolean(profile && profile.preferences.targetRoles.length > 0),
      },
    });
  });

  api.post('/setup/complete', async (_req, res) => {
    ctx.repos.settings.set('setup_completed', {
      completed: true,
      completedAt: new Date().toISOString(),
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'setup.complete',
      target: 'setup',
    });
    res.json({ completed: true });
  });

  // Providers
  api.get('/providers', (_req, res) => {
    res.json({
      providers: ctx.repos.providers.list(),
      health: ctx.llm.getHealthStates(),
      networkConfig: ctx.llm.getNetworkConfig(),
    });
  });

  api.put('/providers/network', async (req, res) => {
    const cfg = parseBody(llmNetworkConfigSchema, req.body);
    if (cfg.proxyUrl) {
      ctx.auditLogger.registerSecretForRedaction(cfg.proxyUrl);
    }
    const saved = ctx.llm.saveNetworkConfig(cfg);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'provider.network.update',
      target: 'llm_network_config',
      payload: {
        hasProxyUrl: Boolean(saved.proxyUrl),
        noProxy: saved.noProxy,
        preferIpv4: saved.preferIpv4,
        connectTimeoutMs: saved.connectTimeoutMs,
        totalTimeoutMs: saved.totalTimeoutMs,
      },
    });
    res.json({ networkConfig: saved });
  });

  api.put('/providers', async (req, res) => {
    const input = parseBody(providerConfigInputSchema, req.body);
    let keySecretRef: string | null | undefined = undefined;
    if (input.apiKey && input.apiKey.trim().length > 0) {
      ctx.auditLogger.registerSecretForRedaction(input.apiKey);
      keySecretRef = saveProviderApiKey(
        input.id,
        input.apiKey.trim(),
        ctx.vault,
        ctx.repos.settings,
      );
    }
    const saved = ctx.repos.providers.upsert({
      id: input.id,
      name: input.name,
      baseUrl: input.baseUrl,
      model: input.model,
      embeddingModel: input.embeddingModel ?? null,
      priority: input.priority,
      enabled: input.enabled,
      localOnly: input.localOnly,
      keySecretRef,
      rpmLimit: input.rpmLimit,
      dailyLimit: input.dailyLimit,
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'provider.upsert',
      target: saved.id,
      payload: { name: saved.name, model: saved.model, localOnly: saved.localOnly },
    });
    res.json({ provider: saved });
  });

  api.post('/providers/:id/test', async (req, res) => {
    const id = String(req.params.id);
    const result = await ctx.llm.testProvider(id);
    res.json(result);
  });

  api.get('/providers/:id/models', async (req, res) => {
    const id = String(req.params.id);
    const result = await ctx.llm.listModels(id);
    res.json(result);
  });

  api.get('/providers/usage', (req, res) => {
    const day = typeof req.query.day === 'string' ? req.query.day : undefined;
    res.json({ usage: ctx.repos.providers.listUsage(day) });
  });

  // Profile & Preferences
  api.get('/profile', (_req, res) => {
    res.json({ profile: ctx.repos.profile.getProfile() });
  });

  api.put('/profile', async (req, res) => {
    const input = parseBody(profileInputSchema, req.body);
    const saved = ctx.repos.profile.upsertProfile(input);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'profile.update',
      target: 'profile',
    });
    res.json({ profile: saved });
  });

  api.get('/preferences', (_req, res) => {
    const profile = ctx.repos.profile.getProfile();
    res.json({
      preferences: profile?.preferences ?? profilePreferencesSchema.parse({}),
    });
  });

  api.put('/preferences', async (req, res) => {
    const prefs = parseBody(profilePreferencesSchema, req.body);
    const saved = ctx.repos.profile.updatePreferences(prefs);
    if (ctx.scheduler.list().some((j) => j.name === 'pipeline')) {
      ctx.scheduler.schedule('pipeline', saved.preferences.scheduleCron, async () => {
        if (ctx.triggerRun) {
          await ctx.triggerRun('schedule');
        }
      });
    }
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'preferences.update',
      target: 'preferences',
      payload: {
        liveMode: saved.preferences.liveMode,
        autoApplyEnabled: saved.preferences.autoApplyEnabled,
        localOnlyMode: saved.preferences.localOnlyMode,
      },
    });
    res.json({ preferences: saved.preferences });
  });

  // Runs & Audit
  api.get('/runs', (_req, res) => {
    res.json({
      runs: ctx.repos.runs.listRuns(50),
      scheduler: ctx.scheduler.list(),
      activeRunId: ctx.runLock.getActiveRunId(),
      cancelling: ctx.runLock.isCancelled(),
    });
  });

  api.get('/runs/scraper-window', (_req, res) => {
    const enabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('scraper_visible_browser')?.enabled ?? true;
    res.json({ visibleBrowser: enabled });
  });

  api.put('/runs/scraper-window', (req, res) => {
    const body = parseBody(z.object({ visibleBrowser: z.boolean() }), req.body ?? {});
    ctx.repos.settings.set('scraper_visible_browser', { enabled: body.visibleBrowser });
    res.json({ visibleBrowser: body.visibleBrowser });
  });

  api.get('/runs/:id', (req, res) => {
    const run = ctx.repos.runs.getRun(String(req.params.id));
    if (!run) throw new NotFoundError('Run not found');
    res.json({ run });
  });

  api.post('/runs', async (req, res) => {
    const body = parseBody(
      z.object({
        sources: z.array(z.string().min(1)).optional(),
        visibleBrowser: z.boolean().optional(),
        maxAgeDays: z.number().int().min(1).max(365).nullable().optional(),
        yearsOfExperience: z.number().min(0).max(50).nullable().optional(),
        seniority: z.array(z.enum(SENIORITY_LEVELS)).optional(),
      }),
      req.body ?? {},
    );
    if (body.visibleBrowser !== undefined) {
      ctx.repos.settings.set('scraper_visible_browser', { enabled: body.visibleBrowser });
    }
    if (body.yearsOfExperience !== undefined || body.seniority !== undefined) {
      const existingProfile = ctx.repos.profile.getProfile();
      if (existingProfile) {
        ctx.repos.profile.updatePreferences({
          ...existingProfile.preferences,
          ...(body.yearsOfExperience !== undefined
            ? { yearsOfExperience: body.yearsOfExperience }
            : {}),
          ...(body.seniority !== undefined
            ? { seniority: body.seniority as typeof existingProfile.preferences.seniority }
            : {}),
        });
      }
    }
    const runOpts =
      (body.sources && body.sources.length > 0) ||
      body.visibleBrowser !== undefined ||
      body.maxAgeDays !== undefined ||
      body.yearsOfExperience !== undefined ||
      body.seniority !== undefined
        ? {
            sourcesOverride: body.sources,
            visibleBrowser: body.visibleBrowser,
            maxAgeDays: body.maxAgeDays,
            yearsOfExperience: body.yearsOfExperience,
            seniorityOverride: body.seniority,
          }
        : undefined;
    if (ctx.startRun) {
      const { runId } = ctx.startRun('manual', runOpts);
      res.status(202).json({ runId, status: 'started', sources: body.sources ?? null });
      return;
    }
    if (ctx.triggerRun) {
      const runId = await ctx.triggerRun('manual', runOpts);
      res.status(202).json({ runId, status: 'started', sources: body.sources ?? null });
      return;
    }
    const run = ctx.repos.runs.createRun('manual');
    ctx.runLock.acquire(run.id);
    try {
      ctx.eventBus.emit({
        type: 'run.started',
        ts: new Date().toISOString(),
        runId: run.id,
        trigger: 'manual',
      });
      ctx.eventBus.emit({
        type: 'run.log',
        ts: new Date().toISOString(),
        runId: run.id,
        level: 'info',
        stage: 'orchestrator',
        message: 'Manual run triggered (pipeline adapters active once configured).',
      });
      const finished = ctx.repos.runs.finishRun(run.id, 'completed', {
        discovered: 0,
        scored: 0,
      });
      ctx.eventBus.emit({
        type: 'run.finished',
        ts: new Date().toISOString(),
        runId: run.id,
        status: 'completed',
        stats: finished?.stats ?? {},
      });
      res.status(202).json({ run: finished });
    } finally {
      ctx.runLock.release(run.id);
    }
  });

  const handleStopRun = async (runIdParam?: string, force = false) => {
    const activeBefore = ctx.runLock.getActiveRunId();
    const targetId = runIdParam ?? activeBefore ?? undefined;
    const alreadyCancelling = ctx.runLock.isCancelled();
    const stoppedRunId = ctx.stopRun ? ctx.stopRun(targetId) : ctx.runLock.requestCancel(targetId);

    if (!stoppedRunId) {
      return { stopped: false, runId: null };
    }

    if (force || alreadyCancelling) {
      ctx.runLock.forceClear();
      ctx.repos.runs.finishRun(stoppedRunId, 'cancelled', { forceCleared: true });
      ctx.eventBus.emit({
        type: 'run.finished',
        ts: new Date().toISOString(),
        runId: stoppedRunId,
        status: 'cancelled',
        stats: { forceCleared: true },
      });
      return { stopped: true, runId: stoppedRunId };
    }

    ctx.eventBus.emit({
      type: 'run.log',
      ts: new Date().toISOString(),
      runId: stoppedRunId,
      level: 'warn',
      stage: 'orchestrator',
      message: 'Stop requested by user — cancelling active pipeline run...',
    });
    await ctx.auditLogger.log({
      runId: stoppedRunId,
      actor: 'user',
      action: 'run.stop_requested',
      target: stoppedRunId,
    });
    return { stopped: true, runId: stoppedRunId };
  };

  api.post('/runs/stop', async (req, res) => {
    res.json(await handleStopRun(undefined, req.query.force === 'true'));
  });

  api.post('/runs/:id/stop', async (req, res) => {
    res.json(await handleStopRun(String(req.params.id), req.query.force === 'true'));
  });

  api.get('/audit', (req, res) => {
    const query = z
      .object({
        runId: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    res.json({ entries: ctx.repos.runs.listAuditLogs(query) });
  });

  api.get('/metrics', (_req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    res.json({
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      jobsByStatus: ctx.repos.jobs.countByStatus(),
      pendingApprovals: ctx.repos.approvals.list('pending').length,
      providerUsageToday: ctx.repos.providers.listUsage(today),
      sseClients: sseClientCount,
      runActive: ctx.runLock.isLocked(),
      activeRunId: ctx.runLock.getActiveRunId(),
      cancelling: ctx.runLock.isCancelled(),
    });
  });

  // SSE stream
  api.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseClientCount += 1;
    res.write(`: connected\n\n`);

    const unsubscribe = ctx.eventBus.subscribe((event) => {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      sseClientCount = Math.max(0, sseClientCount - 1);
    });
  });

  // Dashboard chat routes forward to the locked-down MyPiAgent bridge when configured.
  // Legacy ChatAssistant stays OFF by default (USE_LEGACY_CHAT_ASSISTANT=true temporary rollback only).
  const dashboardChatHistory = new Map<
    string,
    Array<{ role: 'user' | 'assistant'; content: string; ts: string }>
  >();

  api.get('/chat/history', (req, res) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : 'dashboard';
    const bridgeUrl = process.env.MYPI_LOCAL_BRIDGE_URL?.trim();
    if (!bridgeUrl && ctx.chatAssistant && process.env.USE_LEGACY_CHAT_ASSISTANT === 'true') {
      const session = ctx.chatAssistant.getSession(sessionId);
      res.json({
        sessionId,
        history: session.history,
        lastListedJobs: session.lastListedJobs,
      });
      return;
    }
    res.json({
      sessionId,
      history: dashboardChatHistory.get(sessionId) ?? [],
      lastListedJobs: [],
    });
  });

  api.post('/chat', async (req, res) => {
    const body = parseBody(
      z.object({
        message: z.string().min(1).max(2000),
        sessionId: z.string().min(1).max(120).default('dashboard'),
      }),
      req.body,
    );

    const bridgeUrl = process.env.MYPI_LOCAL_BRIDGE_URL?.trim().replace(/\/+$/, '');
    const bridgeToken = process.env.MYPI_LOCAL_BRIDGE_TOKEN?.trim();

    if (bridgeUrl && bridgeToken) {
      let bridgeResp: Response;
      try {
        bridgeResp = await fetch(`${bridgeUrl}/bridge/turn`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({ sessionId: body.sessionId, message: body.message }),
          signal: AbortSignal.timeout(130_000),
        });
      } catch (err) {
        throw new ExternalServiceError(
          `MyPiAgent gateway bridge unreachable at ${bridgeUrl}: ${err instanceof Error ? err.message : String(err)}. Start @jobpilot/mypi-gateway first.`,
        );
      }
      if (!bridgeResp.ok) {
        const text = await bridgeResp.text().catch(() => '');
        throw new ExternalServiceError(
          `MyPiAgent gateway bridge returned HTTP ${bridgeResp.status}: ${text || 'error'}`,
        );
      }
      const data = (await bridgeResp.json()) as { reply: string };
      const now = new Date().toISOString();
      const history = [...(dashboardChatHistory.get(body.sessionId) ?? [])];
      history.push({ role: 'user', content: body.message, ts: now });
      history.push({ role: 'assistant', content: data.reply, ts: new Date().toISOString() });
      const bounded = history.slice(-40);
      dashboardChatHistory.set(body.sessionId, bounded);
      res.json({
        reply: data.reply,
        history: bounded,
        lastListedJobs: [],
      });
      return;
    }

    if (ctx.chatAssistant && process.env.USE_LEGACY_CHAT_ASSISTANT === 'true') {
      const reply = await ctx.chatAssistant.handleMessage(body.message, body.sessionId);
      const session = ctx.chatAssistant.getSession(body.sessionId);
      res.json({
        reply,
        history: session.history,
        lastListedJobs: session.lastListedJobs,
      });
      return;
    }

    throw new ExternalServiceError(
      'Dashboard chat routes through MyPiAgent. Configure MYPI_LOCAL_BRIDGE_URL and MYPI_LOCAL_BRIDGE_TOKEN (or chat with MyPiAgent directly on iMessage).',
    );
  });

  api.delete('/chat/history', async (req, res) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : 'dashboard';
    dashboardChatHistory.delete(sessionId);
    const bridgeUrl = process.env.MYPI_LOCAL_BRIDGE_URL?.trim().replace(/\/+$/, '');
    const bridgeToken = process.env.MYPI_LOCAL_BRIDGE_TOKEN?.trim();
    if (bridgeUrl && bridgeToken) {
      await fetch(`${bridgeUrl}/bridge/reset`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bridgeToken}`,
        },
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    }
    ctx.chatAssistant?.clearSession(sessionId);
    res.json({ cleared: true });
  });

  // Data export / wipe
  api.post('/data/export', async (_req, res) => {
    const exported = exportAllData(ctx.dbHandle.db);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'data.export',
      target: 'database',
    });
    res.json(exported);
  });

  api.post('/data/wipe', async (req, res) => {
    const body = parseBody(z.object({ confirm: z.literal('WIPE_ALL_DATA') }), req.body);
    if (body.confirm === 'WIPE_ALL_DATA') {
      wipeAllData(ctx.dbHandle.db);
      const newPasscode = ensurePasscodeInitialized(ctx.repos.settings);
      res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      res.json({ wiped: true, newPasscode });
    }
  });

  app.use('/api', api);

  // Serve built frontend static assets if present
  if (options?.webDistDir && fs.existsSync(options.webDistDir)) {
    app.use(express.static(options.webDistDir, { index: false }));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(options.webDistDir!, 'index.html'));
    });
  }

  app.use(errorMiddleware);

  return {
    app,
    getSseClientCount: () => sseClientCount,
  };
}
