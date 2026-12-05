import { Router } from 'express';
import { z } from 'zod';
import {
  APPROVAL_STATUSES,
  NotFoundError,
  ValidationError,
  approvalDecisionInputSchema,
  approvalStatusSchema,
} from '@jobpilot/shared';
import type { ServerContext } from '../context.js';
import { parseBody } from '../middleware.js';

export function createApprovalsAndConnectionsRouter(ctx: ServerContext): Router {
  const router = Router();

  router.get('/approvals', (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
    const status =
      statusParam && APPROVAL_STATUSES.includes(statusParam as (typeof APPROVAL_STATUSES)[number])
        ? approvalStatusSchema.parse(statusParam)
        : undefined;

    const rows = ctx.repos.approvals.list(status).map((a) => {
      const job = ctx.repos.jobs.getById(a.jobId);
      const score = ctx.repos.jobs.getLatestScore(a.jobId);
      return { ...a, job, score };
    });
    res.json({ approvals: rows });
  });

  router.post('/approvals/:id/decide', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(approvalDecisionInputSchema, req.body);
    const approval = await ctx.approvalManager.decideApproval(id, body.decision);
    res.json({ approval });
  });

  router.post('/jobs/:id/request-approval', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const score = ctx.repos.jobs.getLatestScore(id);
    const resume = score?.resumeId ? ctx.repos.profile.getResume(score.resumeId) : null;
    const approval = await ctx.approvalManager.requestApproval({ job, score, resume });
    res.status(201).json({ approval });
  });

  router.get('/connections', (_req, res) => {
    const tg = ctx.telegramChannel.getStatus();
    const gmailCfg = ctx.repos.settings.get<{ user?: string }>('gmail_config');
    const linkedinEnabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('linkedin_enabled')?.enabled ?? false;
    const inkboxEnabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('inkbox_enabled')?.enabled ?? false;
    const composioEnabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('composio_enabled')?.enabled ?? false;

    res.json({
      telegram: tg,
      gmail: {
        configured: Boolean(gmailCfg?.user || process.env.GMAIL_USER),
        user: gmailCfg?.user ?? process.env.GMAIL_USER ?? null,
      },
      linkedin: { enabled: linkedinEnabled },
      inkbox: { enabled: inkboxEnabled },
      composio: { enabled: composioEnabled },
    });
  });

  router.post('/connections/telegram/link', async (req, res) => {
    const body = parseBody(
      z.object({
        botToken: z.string().min(10).max(200),
        chatId: z.string().max(64).optional(),
      }),
      req.body,
    );

    ctx.auditLogger.registerSecretForRedaction(body.botToken);
    const test = await ctx.telegramChannel.testConnection(body.botToken);
    if (!test.ok) {
      throw new ValidationError(`Telegram bot token check failed: ${test.error}`);
    }

    ctx.telegramChannel.saveCredentials(body.botToken, body.chatId);
    await ctx.telegramChannel.start();
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'telegram.link',
      target: test.username ?? 'bot',
      payload: { hasChatId: Boolean(body.chatId) },
    });

    res.json({
      ok: true,
      botUsername: test.username,
      status: ctx.telegramChannel.getStatus(),
    });
  });

  router.put('/connections/linkedin', async (req, res) => {
    const body = parseBody(z.object({ enabled: z.boolean() }), req.body);
    ctx.repos.settings.set('linkedin_enabled', { enabled: body.enabled });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'linkedin.toggle',
      target: 'linkedin',
      payload: { enabled: body.enabled },
    });
    res.json({ enabled: body.enabled });
  });

  router.put('/connections/plugins', async (req, res) => {
    const body = parseBody(
      z.object({
        plugin: z.enum(['inkbox', 'composio']),
        enabled: z.boolean(),
        apiKey: z.string().max(300).optional(),
        agentHandle: z.string().max(120).optional(),
        recipientEmail: z.string().email().optional(),
        toolSlug: z.string().max(120).optional(),
      }),
      req.body,
    );
    if (body.apiKey) ctx.auditLogger.registerSecretForRedaction(body.apiKey);

    if (body.plugin === 'inkbox') {
      ctx.inkboxChannel.saveConfig({
        enabled: body.enabled,
        apiKey: body.apiKey,
        agentHandle: body.agentHandle,
        recipientEmail: body.recipientEmail,
      });
    } else {
      ctx.composioPlugin.saveConfig({
        enabled: body.enabled,
        apiKey: body.apiKey,
        toolSlug: body.toolSlug,
      });
    }

    await ctx.auditLogger.log({
      actor: 'user',
      action: 'plugin.configure',
      target: body.plugin,
      payload: { enabled: body.enabled },
    });

    res.json({ plugin: body.plugin, enabled: body.enabled });
  });

  return router;
}
