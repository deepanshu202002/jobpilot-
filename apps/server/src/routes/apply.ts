import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError, answerBankInputSchema } from '@jobpilot/shared';
import { encodeVector } from '@jobpilot/rag';
import type { ServerContext } from '../context.js';
import { parseBody } from '../middleware.js';

export function createApplyAndAnswersRouter(ctx: ServerContext): Router {
  const router = Router();

  router.get('/applications', (_req, res) => {
    const items = ctx.repos.applications.list().map((app) => ({
      ...app,
      job: ctx.repos.jobs.getById(app.jobId),
    }));
    res.json({ applications: items });
  });

  router.get('/applications/:id', (req, res) => {
    const app = ctx.repos.applications.getById(String(req.params.id));
    if (!app) throw new NotFoundError('Application not found');
    res.json({
      application: app,
      job: ctx.repos.jobs.getById(app.jobId),
    });
  });

  router.post('/jobs/:id/apply', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const application = await ctx.applicationRunner.applyToJob(id);
    res.json({ application });
  });

  // Answer Bank CRUD
  router.get('/answers', (_req, res) => {
    const answers = ctx.repos.answers.list().map(({ embedding: _e, ...rest }) => rest);
    res.json({ answers });
  });

  router.post('/answers', async (req, res) => {
    const input = parseBody(answerBankInputSchema, req.body);
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const emb = await ctx.embeddings.embed(input.questionText, {
      localOnlyMode: prefs?.localOnlyMode,
    });
    const created = ctx.repos.answers.create({
      ...input,
      embedding: encodeVector(emb.vector),
    });
    res.status(201).json({ answer: created });
  });

  router.patch('/answers/:id', (req, res) => {
    const patch = parseBody(answerBankInputSchema.partial(), req.body);
    const updated = ctx.repos.answers.update(String(req.params.id), patch);
    if (!updated) throw new NotFoundError('Answer entry not found');
    res.json({ answer: updated });
  });

  router.delete('/answers/:id', (req, res) => {
    const ok = ctx.repos.answers.delete(String(req.params.id));
    if (!ok) throw new NotFoundError('Answer entry not found');
    res.json({ deleted: true });
  });

  // Open persistent browser profile for one-time manual site login
  router.post('/connections/browser/open-login', async (req, res) => {
    const body = parseBody(
      z.object({
        url: z.string().url().default('https://www.linkedin.com/login'),
      }),
      req.body ?? {},
    );
    ctx.policyGuard.assertAllowedUrl(body.url);
    void ctx.browserManager
      .openInteractiveLogin(body.url, 180_000)
      .then(async () => {
        const host = new URL(body.url).hostname.toLowerCase();
        const provider = host.includes('linkedin.com')
          ? 'linkedin'
          : host.includes('naukri.com')
            ? 'naukri'
            : host.includes('cutshort.io')
              ? 'cuttshort'
              : host.includes('instahyre.com')
                ? 'instahyre'
                : host.includes('wellfound.com')
                  ? 'wellfound'
                  : null;
        if (provider) {
          await ctx.connectionManager.checkStatus(provider).catch(() => undefined);
        }
      })
      .catch((err) => {
        ctx.logger.warn({ err }, 'Interactive browser login window closed or failed');
      });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'browser.open_login',
      target: body.url,
    });
    res.status(202).json({ opened: true, url: body.url });
  });

  return router;
}
