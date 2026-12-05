import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError, emailTemplateInputSchema } from '@jobpilot/shared';
import type { ServerContext } from '../context.js';
import { parseBody } from '../middleware.js';

export function createMailAndOutreachRouter(ctx: ServerContext): Router {
  const router = Router();

  router.post('/connections/gmail/test', async (req, res) => {
    const body = parseBody(
      z.object({
        user: z.string().email().optional(),
        appPassword: z.string().min(4).max(200).optional(),
      }),
      req.body ?? {},
    );

    if (body.user && body.appPassword) {
      ctx.auditLogger.registerSecretForRedaction(body.appPassword);
      const test = await ctx.gmailClient.testConnection({
        user: body.user,
        appPassword: body.appPassword,
      });
      if (test.ok) {
        ctx.gmailClient.saveCredentials(body.user, body.appPassword);
        await ctx.auditLogger.log({
          actor: 'user',
          action: 'gmail.connect',
          target: body.user,
        });
      }
      res.json(test);
      return;
    }

    const test = await ctx.gmailClient.testConnection();
    res.json(test);
  });

  // Email templates CRUD
  router.get('/templates', (_req, res) => {
    res.json({ templates: ctx.repos.mail.listTemplates() });
  });

  router.post('/templates', (req, res) => {
    const input = parseBody(emailTemplateInputSchema, req.body);
    const created = ctx.repos.mail.createTemplate(input);
    res.status(201).json({ template: created });
  });

  router.patch('/templates/:id', (req, res) => {
    const patch = parseBody(emailTemplateInputSchema.partial(), req.body);
    const updated = ctx.repos.mail.updateTemplate(String(req.params.id), patch);
    if (!updated) throw new NotFoundError('Email template not found');
    res.json({ template: updated });
  });

  router.delete('/templates/:id', (req, res) => {
    const ok = ctx.repos.mail.deleteTemplate(String(req.params.id));
    if (!ok) throw new NotFoundError('Email template not found');
    res.json({ deleted: true });
  });

  // Outreach drafts
  router.get('/outreach', (_req, res) => {
    const items = ctx.repos.mail.listOutreach().map((o) => ({
      ...o,
      job: ctx.repos.jobs.getById(o.jobId),
    }));
    res.json({ outreach: items });
  });

  router.post('/jobs/:id/outreach', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const body = parseBody(
      z.object({
        toEmail: z.string().email(),
        templateId: z.string().optional(),
      }),
      req.body,
    );
    const drafted = await ctx.outreachService.draftRecruiterOutreach({
      job,
      toEmail: body.toEmail,
      templateId: body.templateId,
    });
    res.status(201).json(drafted);
  });

  router.post('/outreach/:id/decide', async (req, res) => {
    const body = parseBody(z.object({ decision: z.enum(['approved', 'discarded']) }), req.body);
    const updated = await ctx.outreachService.decideOutreach(String(req.params.id), body.decision);
    res.json({ outreach: updated });
  });

  // Tracked emails
  router.get('/emails', (_req, res) => {
    res.json({
      emails: ctx.repos.mail.listEmails(50),
      dailySummary: ctx.replyTracker.buildDailySummary(),
    });
  });

  router.post('/emails/sync', async (_req, res) => {
    const synced = await ctx.replyTracker.syncFromGmail(25);
    res.json({ synced: synced.length, emails: synced });
  });

  return router;
}
