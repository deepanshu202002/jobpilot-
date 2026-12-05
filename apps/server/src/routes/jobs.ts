import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError, jobQuerySchema } from '@jobpilot/shared';
import { DEFAULT_SOURCES_CONFIG } from '@jobpilot/agents';
import type { SourcesConfig } from '@jobpilot/sources';
import type { ServerContext } from '../context.js';
import { parseBody, parseQuery } from '../middleware.js';

const sourcesConfigSchema = z.object({
  greenhouseBoards: z.array(z.string()).default([]),
  leverSites: z.array(z.string()).default([]),
  ashbyBoards: z.array(z.string()).default([]),
  adzunaCountry: z.string().optional(),
  adzunaQueries: z.array(z.string()).default([]),
});

export function createJobsAndSourcesRouter(ctx: ServerContext): Router {
  const router = Router();

  router.get('/jobs', (req, res) => {
    const query = parseQuery(jobQuerySchema, req.query);
    const result = ctx.repos.jobs.list(query);
    res.json({
      items: result.items,
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  router.get('/jobs/:id', (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');

    const latestScore = ctx.repos.jobs.getLatestScore(id);
    const chosenResume = latestScore?.resumeId
      ? ctx.repos.profile.getResume(latestScore.resumeId)
      : null;
    const tailoredDocument = ctx.repos.jobs.getLatestTailoredDocument(id);
    const approval = ctx.repos.approvals.getLatestByJobId(id);
    const application = ctx.repos.applications.getByJobId(id);

    res.json({
      job,
      latestScore,
      chosenResume,
      tailoredDocument,
      approval,
      application,
    });
  });

  router.post('/jobs/:id/score', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');

    const profile = ctx.repos.profile.getProfile();
    const resumes = ctx.repos.profile.listResumes();
    const facts = ctx.repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);

    const { jobScore, nextStatus } = await ctx.scorer.scoreJob({
      job,
      profile,
      resumes,
      facts,
    });

    ctx.eventBus.emit({
      type: 'job.updated',
      ts: new Date().toISOString(),
      jobId: job.id,
      status: nextStatus,
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'job.score',
      target: job.id,
      payload: { score: jobScore.score, nextStatus },
    });

    res.json({ job: ctx.repos.jobs.getById(id), score: jobScore });
  });

  router.post('/jobs/:id/skip', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.updateStatus(id, 'skipped');
    if (!job) throw new NotFoundError('Job not found');

    ctx.eventBus.emit({
      type: 'job.updated',
      ts: new Date().toISOString(),
      jobId: job.id,
      status: 'skipped',
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'job.skip',
      target: job.id,
    });

    res.json({ job });
  });

  router.get('/sources', (_req, res) => {
    const profile = ctx.repos.profile.getProfile();
    const config =
      ctx.repos.settings.get<SourcesConfig>('sources_config') ?? DEFAULT_SOURCES_CONFIG;
    res.json({
      sources: ctx.sourceRegistry.list(),
      enabledSources: profile?.preferences.enabledSources ?? [],
      config,
    });
  });

  router.put('/sources/config', async (req, res) => {
    const cfg = parseBody(sourcesConfigSchema, req.body);
    ctx.repos.settings.set('sources_config', cfg);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'sources.config_update',
      target: 'sources_config',
    });
    res.json({ config: cfg });
  });

  return router;
}
