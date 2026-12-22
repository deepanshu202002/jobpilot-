import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import {
  NotFoundError,
  ValidationError,
  isLocationRejectedJob,
  jobMatchFeedbackSchema,
  jobQuerySchema,
  profilePreferencesSchema,
} from '@jobpilot/shared';
import { DEFAULT_SOURCES_CONFIG, STARTER_SOURCES_CONFIG } from '@jobpilot/agents';
import type { SourcesConfig } from '@jobpilot/sources';
import {
  formatAtsFilename,
  renderTailoredDocumentHtml,
  resolveSafePdfPath,
  validateTailoredContent,
} from '@jobpilot/tailor';
import type { ServerContext } from '../context.js';
import { parseBody, parseQuery } from '../middleware.js';

const sourcesConfigSchema = z.object({
  greenhouseBoards: z.array(z.string()).default([]),
  leverSites: z.array(z.string()).default([]),
  ashbyBoards: z.array(z.string()).default([]),
  adzunaCountry: z.string().optional(),
  adzunaQueries: z.array(z.string()).default([]),
  careerUrls: z.array(z.string()).default([]),
  enabledSources: z.array(z.string()).optional(),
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
    const body = parseBody(
      z.object({
        reasonTag: z.string().max(80).optional(),
      }),
      req.body ?? {},
    );
    const job = ctx.repos.jobs.updateStatus(id, 'skipped');
    if (!job) throw new NotFoundError('Job not found');

    const latestScore = ctx.repos.jobs.getLatestScore(id);
    ctx.repos.permissions.recordDecision({
      jobId: job.id,
      kind: 'job_skip',
      outcome: 'skipped',
      reasonTag: body.reasonTag ?? null,
      roleFamily: latestScore?.requirements?.roleFamily ?? 'unknown',
      seniority: latestScore?.requirements?.seniority ?? 'unknown',
      score: latestScore?.score ?? null,
      source: job.source,
      remote: job.remote,
    });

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
      payload: body.reasonTag ? { reasonTag: body.reasonTag } : undefined,
    });

    res.json({ job });
  });

  router.post('/jobs/:id/feedback', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const body = parseBody(jobMatchFeedbackSchema.pick({ label: true, reason: true }), req.body);
    const updatedScore = ctx.repos.jobs.setScoreFeedback(id, {
      label: body.label,
      reason: body.reason,
      updatedAt: new Date().toISOString(),
    });
    if (!updatedScore) {
      throw new ValidationError('Score the job before adding match feedback.');
    }
    ctx.repos.permissions.recordDecision({
      jobId: job.id,
      kind: 'job_feedback',
      outcome: body.label === 'good_match' ? 'approved' : 'rejected',
      reasonTag: body.reason?.trim() || (body.label === 'wrong_match' ? 'wrong_field' : 'good_fit'),
      roleFamily: updatedScore.requirements?.roleFamily ?? 'unknown',
      seniority: updatedScore.requirements?.seniority ?? 'unknown',
      score: updatedScore.score,
      source: job.source,
      remote: job.remote,
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'job.feedback',
      target: id,
      payload: { label: body.label, reason: body.reason },
    });
    res.json({ job: ctx.repos.jobs.getById(id), score: updatedScore });
  });

  router.get('/runs/query-stats', (_req, res) => {
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const stats = ctx.repos.jobs.getQueryPrecisionStats(prefs?.scoreThreshold ?? 75);
    res.json({ queryPrecision: stats });
  });

  router.post('/jobs/:id/tailor', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({ allowLocationOverride: z.boolean().optional() }),
      req.body ?? {},
    );
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const latestScore = ctx.repos.jobs.getLatestScore(id);
    const locationOverrideAllowed =
      Boolean(body.allowLocationOverride) && isLocationRejectedJob(job.status, latestScore);
    if (job.status === 'rejected_gate' && !locationOverrideAllowed) {
      throw new ValidationError('Job was rejected by a hard gate and cannot be tailored.');
    }

    const resumes = ctx.repos.profile.listResumes();
    if (resumes.length === 0) {
      throw new ValidationError('Upload at least one base resume before tailoring.');
    }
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

  router.get('/documents/:id/preview', (req, res) => {
    const id = String(req.params.id);
    const docKind =
      req.query.doc === 'cover_letter' || req.query.doc === 'cover-letter'
        ? 'cover_letter'
        : 'resume';
    const format = req.query.format === 'html' ? 'html' : 'pdf';
    const doc = ctx.repos.jobs.getTailoredDocumentById(id);
    if (!doc) throw new NotFoundError('Tailored document not found');
    const job = ctx.repos.jobs.getById(doc.jobId);
    if (!job) throw new NotFoundError('Job not found');
    const profile = ctx.repos.profile.getProfile();

    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'self' blob:; frame-src 'self' blob:; frame-ancestors 'self'",
    );

    if (format === 'html') {
      const html = renderTailoredDocumentHtml(docKind, doc.content, profile, job);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
      return;
    }

    const storedPath = docKind === 'cover_letter' ? doc.coverLetterPdfPath : doc.resumePdfPath;
    const safePath = resolveSafePdfPath(storedPath, ctx.config.paths.pdfsDir);
    if (!safePath) {
      throw new NotFoundError(`${docKind} PDF is not available yet`);
    }
    const filename = formatAtsFilename(profile?.fullName, job.title, docKind);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.sendFile(safePath);
  });

  router.patch('/documents/:id', async (req, res) => {
    const id = String(req.params.id);
    const doc = ctx.repos.jobs.getTailoredDocumentById(id);
    if (!doc) throw new NotFoundError('Tailored document not found');
    const job = ctx.repos.jobs.getById(doc.jobId);
    if (!job) throw new NotFoundError('Job not found');

    const body = parseBody(
      z.object({
        summary: z.string().min(5).max(3000).optional(),
        summaryFactIds: z.array(z.string()).min(1).optional(),
        coverLetterParagraphs: z
          .array(
            z.object({
              text: z.string().min(1).max(3000),
              factIds: z.array(z.string()),
            }),
          )
          .optional(),
      }),
      req.body ?? {},
    );

    const facts = ctx.repos.profile
      .listFacts(undefined, { confirmedOnly: true })
      .map(({ embedding: _e, ...rest }) => rest);

    const existingSummaryFactIds =
      body.summaryFactIds && body.summaryFactIds.length > 0
        ? body.summaryFactIds
        : doc.content.summary[0]?.factIds && doc.content.summary[0].factIds.length > 0
          ? doc.content.summary[0].factIds
          : doc.factIds;

    const nextContent = {
      ...doc.content,
      ...(body.summary !== undefined
        ? {
            summary: [
              {
                text: body.summary.trim(),
                factIds: existingSummaryFactIds,
              },
            ],
          }
        : {}),
      ...(body.coverLetterParagraphs !== undefined
        ? { coverLetterParagraphs: body.coverLetterParagraphs }
        : {}),
    };

    const validation = validateTailoredContent(nextContent, facts, {
      company: job.company,
      title: job.title,
    });

    const updated = ctx.repos.jobs.updateTailoredDocument(id, {
      content: nextContent,
      validationStatus: validation.valid ? 'passed' : 'failed',
      violations: validation.violations,
    });

    await ctx.auditLogger.log({
      actor: 'user',
      action: 'tailor.edit',
      target: id,
      payload: {
        jobId: job.id,
        valid: validation.valid,
        violationCount: validation.violations.length,
      },
    });

    res.json({
      tailoredDocument: updated,
      violations: validation.violations,
    });
  });

  router.post('/documents/:id/decide', async (req, res) => {
    const id = String(req.params.id);
    const doc = ctx.repos.jobs.getTailoredDocumentById(id);
    if (!doc) throw new NotFoundError('Tailored document not found');
    const body = parseBody(
      z.object({ decision: z.enum(['accepted', 'rejected']) }),
      req.body ?? {},
    );
    const map =
      ctx.repos.settings.get<Record<string, 'accepted' | 'rejected'>>(
        'tailored_document_decisions',
      ) ?? {};
    map[id] = body.decision;
    ctx.repos.settings.set('tailored_document_decisions', map);

    const updated =
      body.decision === 'rejected'
        ? ctx.repos.jobs.updateTailoredDocument(id, {
            status: 'failed',
            errorMessage: 'Rejected by user review',
          })
        : doc;

    await ctx.auditLogger.log({
      actor: 'user',
      action: `tailor.${body.decision}`,
      target: id,
      payload: { jobId: doc.jobId },
    });

    res.json({
      decision: body.decision,
      tailoredDocument: updated,
    });
  });

  router.get('/documents/:id/download', (req, res) => {
    const id = String(req.params.id);
    const docKind =
      req.query.doc === 'cover_letter' || req.query.doc === 'cover-letter'
        ? 'cover_letter'
        : 'resume';
    const doc = ctx.repos.jobs.getTailoredDocumentById(id);
    if (!doc) throw new NotFoundError('Tailored document not found');
    const job = ctx.repos.jobs.getById(doc.jobId);
    if (!job) throw new NotFoundError('Job not found');
    const profile = ctx.repos.profile.getProfile();

    const storedPath = docKind === 'cover_letter' ? doc.coverLetterPdfPath : doc.resumePdfPath;
    const safePath = resolveSafePdfPath(storedPath, ctx.config.paths.pdfsDir);
    if (!safePath) {
      throw new NotFoundError(`${docKind} PDF is not available yet`);
    }
    const filename = formatAtsFilename(profile?.fullName, job.title, docKind);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.sendFile(safePath);
  });

  router.get('/outputs/:kind/:filename', (req, res) => {
    const kind = String(req.params.kind);
    const rawFilename = String(req.params.filename);
    if (
      rawFilename.includes('..') ||
      rawFilename.includes('/') ||
      rawFilename.includes('\\') ||
      rawFilename.includes('\0')
    ) {
      throw new ValidationError('Invalid filename');
    }
    const filename = path.basename(rawFilename);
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
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(targetPath);
  });

  router.get('/sources', (_req, res) => {
    const profile = ctx.repos.profile.getProfile();
    const config =
      ctx.repos.settings.get<SourcesConfig>('sources_config') ?? DEFAULT_SOURCES_CONFIG;
    res.json({
      sources: ctx.sourceRegistry.list(),
      enabledSources: profile?.preferences.enabledSources ?? [
        'remotive',
        'greenhouse',
        'lever',
        'ashby',
        'arbeitnow',
        'himalayas',
        'jobicy',
        'remoteok',
      ],
      starterConfig: STARTER_SOURCES_CONFIG,
      config,
    });
  });

  router.put('/sources/config', async (req, res) => {
    const { enabledSources, ...cfg } = parseBody(sourcesConfigSchema, req.body);
    ctx.repos.settings.set('sources_config', cfg);
    if (enabledSources) {
      const existing = ctx.repos.profile.getProfile();
      const basePrefs = existing?.preferences ?? profilePreferencesSchema.parse({});
      ctx.repos.profile.upsertProfile({
        fullName: existing?.fullName ?? '',
        email: existing?.email ?? '',
        phone: existing?.phone ?? '',
        location: existing?.location ?? '',
        links: existing?.links ?? {},
        preferences: {
          ...basePrefs,
          enabledSources,
        },
      });
    }
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'sources.config_update',
      target: 'sources_config',
      payload: { enabledSources },
    });
    res.json({ config: cfg, enabledSources });
  });

  return router;
}
