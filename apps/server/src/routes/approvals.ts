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

  return router;
}
