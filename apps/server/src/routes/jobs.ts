import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError, ValidationError, jobQuerySchema } from '@jobpilot/shared';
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

  router.post('/jobs/:id/tailor', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');

    const resumes = ctx.repos.profile.listResumes();
    if (resumes.length === 0) {
      throw new ValidationError('Upload at least one base resume before tailoring.');
    }
    const latestScore = ctx.repos.jobs.getLatestScore(id);
    const chosenResume =
      (latestScore?.resumeId ? resumes.find((r) => r.id === latestScore.resumeId) : null) ??
      resumes.find((r) => r.isDefault) ??
      resumes[0]!;

    const facts = ctx.repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const result = await ctx.tailorService.tailorForJob({
      job,
      resume: chosenResume,
      profile: ctx.repos.profile.getProfile(),
      allFacts: facts,
    });

    res.json({
      tailoredDocument: result.document,
      violations: result.violations,
    });
  });

  router.get('/outputs/:kind/:filename', (req, res) => {
    const kind = String(req.params.kind);
    const filename = path.basename(String(req.params.filename));
    const baseDir =
      kind === 'pdfs'
        ? ctx.config.paths.pdfsDir
        : kind === 'screenshots'
          ? ctx.config.paths.screenshotsDir
          : null;
    if (!baseDir) {
      throw new ValidationError('Invalid output kind');
    }
    const resolvedBase = path.resolve(baseDir);
    const targetPath = path.resolve(resolvedBase, filename);
    if (!targetPath.startsWith(resolvedBase + path.sep) || !fs.existsSync(targetPath)) {
      throw new NotFoundError('Output file not found');
    }
    res.sendFile(targetPath);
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
