import { Router } from 'express';
import { z } from 'zod';
import type { AgentTokenScope, Job, JobScore, OutreachTone } from '@jobpilot/shared';
import {
  AGENT_TOKEN_SCOPES,
  ConflictError,
  NotFoundError,
  PolicyViolationError,
  ValidationError,
  applicationStatusSchema,
  candidateProfileInsightSchema,
  compactJobSummarySchema,
  jobQuerySchema,
  resolveMatchingThresholds,
} from '@jobpilot/shared';
import { wrapUntrustedData } from '@jobpilot/core';
import { stableJsonHash } from '@jobpilot/db';
import { retrieveCandidateJobs } from '@jobpilot/matching';
import { buildIntelligentCandidateProfile } from '@jobpilot/rag';
import {
  agentApiRateLimiter,
  createRequireAgentAuth,
  requireAgentScope,
  type AgentAuthenticatedRequest,
} from '../agent-auth.js';
import { buildAndPersistRunDigest } from '../digest-service.js';
import type { ServerContext } from '../context.js';
import { parseBody, parseQuery } from '../middleware.js';

const MAX_TOOL_OUTPUT_CHARS = 16_000;

export function formatShortJobRef(jobId: string): string {
  return `J-${jobId.slice(0, 8)}`;
}

function toCompactJob(job: Job, score?: JobScore | null) {
  return compactJobSummarySchema.parse({
    shortRef: formatShortJobRef(job.id),
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    remote: job.remote,
    source: job.source,
    postedAt: job.postedAt,
    score: score?.score ?? null,
    status: job.status,
  });
}

function boundText(value: string, maxLen = MAX_TOOL_OUTPUT_CHARS): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen)}\n[truncated ${value.length - maxLen} chars]`;
}

function extractIdempotencyKey(req: AgentAuthenticatedRequest, body: unknown): string {
  const headerKey = req.headers['idempotency-key'];
  if (typeof headerKey === 'string' && headerKey.trim().length >= 4) {
    return headerKey.trim().slice(0, 128);
  }
  if (
    body &&
    typeof body === 'object' &&
    typeof (body as { idempotencyKey?: unknown }).idempotencyKey === 'string'
  ) {
    const k = (body as { idempotencyKey: string }).idempotencyKey.trim();
    if (k.length >= 4) return k.slice(0, 128);
  }
  throw new ValidationError(
    'idempotencyKey (header or body, min 4 chars) is required for mutating agent tools',
  );
}

async function runIdempotent<T>(
  ctx: ServerContext,
  key: string,
  actionName: string,
  requestPayload: unknown,
  fn: () => Promise<T>,
): Promise<{ result: T; replayed: boolean }> {
  const requestHash = stableJsonHash(requestPayload);
  const acquired = ctx.repos.agent.beginIdempotent(key, actionName, requestHash);
  if (acquired.outcome === 'duplicate_completed') {
    return { result: acquired.response as T, replayed: true };
  }
  if (acquired.outcome === 'in_progress') {
    throw new ConflictError(`Request with idempotencyKey "${key}" is currently in progress`);
  }
  if (acquired.outcome === 'hash_mismatch') {
    throw new ConflictError(
      `Idempotency key "${key}" was already used with a different action or payload`,
    );
  }

  try {
    const result = await fn();
    ctx.repos.agent.completeIdempotent(key, result);
    return { result, replayed: false };
  } catch (err) {
    ctx.repos.agent.abortIdempotent(key);
    throw err;
  }
}

async function auditAgentCall(
  ctx: ServerContext,
  req: AgentAuthenticatedRequest,
  action: string,
  target: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await ctx.auditLogger.log({
    actor: 'agent',
    action,
    target,
    payload: {
      requestId: req.agentRequestId ?? null,
      tokenId: req.agentTokenId ?? null,
      ...payload,
    },
  });
}

function buildCanonicalApplicationAction(job: Job, tailoredDocId: string | null) {
  return {
    kind: 'application' as const,
    jobId: job.id,
    shortRef: formatShortJobRef(job.id),
    title: job.title,
    company: job.company,
    url: job.url,
    tailoredDocumentId: tailoredDocId,
  };
}

function renderApplicationSummary(
  action: ReturnType<typeof buildCanonicalApplicationAction>,
): string {
  return [
    `[Approval Needed: Submit Application]`,
    `Job: ${action.shortRef} — ${action.title} at ${action.company}`,
    `URL: ${action.url}`,
    `Tailored Resume Doc: ${action.tailoredDocumentId ?? 'default'}`,
  ].join('\n');
}

function buildCanonicalOutreachAction(params: {
  outreachId: string;
  job: Job;
  toEmail: string;
  subject: string;
  body: string;
  attachments: string[];
}) {
  return {
    kind: 'outreach' as const,
    outreachId: params.outreachId,
    jobId: params.job.id,
    toEmail: params.toEmail,
    subject: params.subject,
    bodyHash: stableJsonHash(params.body),
    attachments: [...params.attachments].sort(),
  };
}

function renderOutreachSummary(params: {
  job: Job;
  toEmail: string;
  subject: string;
  body: string;
  attachments: string[];
}): string {
  const excerpt = params.body.replace(/\s+/g, ' ').trim().slice(0, 220);
  return [
    `[Approval Needed: Send Email]`,
    `Job: ${formatShortJobRef(params.job.id)} — ${params.job.title} at ${params.job.company}`,
    `To: ${params.toEmail}`,
    `Subject: ${params.subject}`,
    `Attachments: ${params.attachments.length > 0 ? params.attachments.join(', ') : 'none'}`,
    `Excerpt: ${excerpt}${params.body.length > 220 ? '...' : ''}`,
  ].join('\n');
}

/**
 * Dashboard-only management routes (protected by user passcode session cookie,
 * NEVER accessible with an agent service token).
 */
export function createAgentTokenAdminRouter(ctx: ServerContext): Router {
  const router = Router();

  router.get('/agent-tokens', (_req, res) => {
    res.json({ tokens: ctx.repos.agent.listTokens() });
  });

  router.post('/agent-tokens', async (req, res) => {
    const body = parseBody(
      z.object({
        label: z.string().min(1).max(80),
        scopes: z.array(z.enum(AGENT_TOKEN_SCOPES)).min(1),
        allowedIps: z.array(z.string().min(1)).default([]),
        expiresInDays: z.number().int().min(1).max(365).optional(),
      }),
      req.body,
    );

    const { record, plaintextToken } = ctx.repos.agent.createToken({
      label: body.label,
      scopes: body.scopes as AgentTokenScope[],
      allowedIps: body.allowedIps,
      expiresInDays: body.expiresInDays,
    });
    ctx.auditLogger.registerSecretForRedaction(plaintextToken);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'agent_token.created',
      target: record.id,
      payload: { label: record.label, scopes: record.scopes },
    });

    res.status(201).json({
      token: record,
      plaintextToken,
      warning: 'Save this service token now; it will not be shown again.',
    });
  });

  router.delete('/agent-tokens/:id', async (req, res) => {
    const id = String(req.params.id);
    const revoked = ctx.repos.agent.revokeToken(id);
    if (!revoked) throw new NotFoundError('Agent service token not found or already revoked');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'agent_token.revoked',
      target: id,
    });
    res.json({ revoked: true, id });
  });

  return router;
}

/**
 * Scoped agent backend tool API (/api/agent/*).
 * Enforces service token scopes (read / write / gated), IP allowlist, rate limits,
 * idempotency keys, untrusted data wrapping, and backend-verified approval codes.
 * Intentionally exposes NO endpoint to self-approve or mint confirmation codes to callers.
 */
export function createAgentApiRouter(ctx: ServerContext): Router {
  const router = Router();
  router.use(agentApiRateLimiter);
  router.use(createRequireAgentAuth(ctx.repos.agent));
  router.use((req, res, next) =>
    req.method === 'GET' ? requireAgentScope('read')(req, res, next) : next(),
  );

  // -------------------- READ TOOLS --------------------

  router.get('/status', async (req: AgentAuthenticatedRequest, res) => {
    const dbOk = ctx.dbHandle.checkIntegrity();
    const pendingApprovals = ctx.repos.approvals.list('pending').length;
    const totalJobs = ctx.repos.jobs.list({ page: 1, pageSize: 1 }).total;
    const activeRunId = ctx.runLock.getActiveRunId();
    const providers = ctx.repos.providers.list().filter((p) => p.enabled);
    const dueNotifications = ctx.repos.agent.listDueNotifications(20).length;
    await auditAgentCall(ctx, req, 'agent_tool.get_system_status', 'system');
    res.json({
      dbOk,
      activeRunId,
      pendingApprovals,
      totalJobs,
      dueNotifications,
      enabledProviders: providers.map((p) => ({ id: p.id, name: p.name, model: p.model })),
    });
  });

  router.get('/jobs', async (req: AgentAuthenticatedRequest, res) => {
    const query = parseQuery(
      jobQuerySchema.extend({
        pageSize: z.coerce.number().int().min(1).max(25).default(10),
      }),
      req.query,
    );
    const result = ctx.repos.jobs.list(query);
    await auditAgentCall(ctx, req, 'agent_tool.search_jobs', 'jobs', {
      total: result.total,
      page: query.page,
    });
    res.json({
      items: result.items.map((j) => toCompactJob(j, j.latestScore)),
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  router.get('/jobs/:ref', async (req: AgentAuthenticatedRequest, res) => {
    const job = ctx.repos.jobs.resolveRef(String(req.params.ref));
    if (!job) throw new NotFoundError('Job not found');
    const latestScore = ctx.repos.jobs.getLatestScore(job.id);
    const approval = ctx.repos.approvals.getLatestByJobId(job.id);
    const application = ctx.repos.applications.getByJobId(job.id);
    await auditAgentCall(ctx, req, 'agent_tool.get_job', job.id);
    res.json({
      shortRef: formatShortJobRef(job.id),
      id: job.id,
      source: job.source,
      title: job.title,
      company: job.company,
      location: job.location,
      remote: job.remote,
      url: job.url,
      salaryText: job.salaryText,
      postedAt: job.postedAt,
      fetchedAt: job.fetchedAt,
      status: job.status,
      untrusted: true,
      descriptionWrapped: wrapUntrustedData('job_description', boundText(job.description, 6000)),
      scoreSummary: latestScore
        ? {
            score: latestScore.score,
            reasons: latestScore.reasons.slice(0, 6),
            hardMismatches: latestScore.hardMismatches.slice(0, 6),
            matchTier: latestScore.matchExplanation?.matchTier ?? null,
          }
        : null,
      approvalStatus: approval?.status ?? null,
      applicationStatus: application?.status ?? null,
    });
  });

  router.get('/jobs/:ref/explain', async (req: AgentAuthenticatedRequest, res) => {
    const job = ctx.repos.jobs.resolveRef(String(req.params.ref));
    if (!job) throw new NotFoundError('Job not found');
    const score = ctx.repos.jobs.getLatestScore(job.id);
    await auditAgentCall(ctx, req, 'agent_tool.explain_job_match', job.id);
    res.json({
      shortRef: formatShortJobRef(job.id),
      jobId: job.id,
      title: job.title,
      company: job.company,
      status: job.status,
      score: score?.score ?? null,
      reasons: score?.reasons ?? [],
      hardMismatches: score?.hardMismatches ?? [],
      gate: score?.gate ?? null,
      subScores: score?.subScores ?? null,
      requirements: score?.requirements ?? null,
      requirementTable: (score?.requirementTable ?? []).slice(0, 15),
      matchExplanation: score?.matchExplanation ?? null,
    });
  });

  router.get('/scraping/status', async (req: AgentAuthenticatedRequest, res) => {
    const activeRunId = ctx.runLock.getActiveRunId();
    const recentRuns = ctx.repos.runs.listRuns(5);
    const sessionNeededSources: string[] = [];
    for (const run of recentRuns.slice(0, 1)) {
      const sources = (run.stats as { sources?: Record<string, { stopReason?: string }> })?.sources;
      if (sources) {
        for (const [src, stat] of Object.entries(sources)) {
          if (stat?.stopReason === 'session_expired' || stat?.stopReason === 'challenge') {
            sessionNeededSources.push(src);
          }
        }
      }
    }
    await auditAgentCall(ctx, req, 'agent_tool.get_scraping_status', 'runs');
    res.json({
      activeRunId,
      sessionNeededSources,
      recentRuns: recentRuns.map((r) => ({
        id: r.id,
        trigger: r.trigger,
        status: r.status,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        stats: r.stats,
      })),
    });
  });

  router.get('/tasks/:taskId', async (req: AgentAuthenticatedRequest, res) => {
    const taskId = String(req.params.taskId);
    const task = ctx.repos.agent.getTask(taskId) ?? ctx.repos.agent.getTaskByRunId(taskId);
    if (!task) throw new NotFoundError('Agent task not found');
    await auditAgentCall(ctx, req, 'agent_tool.get_task_status', task.id);
    res.json({ task });
  });

  router.get('/resumes', async (req: AgentAuthenticatedRequest, res) => {
    const resumes = ctx.repos.profile.listResumes().map((r) => ({
      id: r.id,
      roleTag: r.roleTag,
      label: r.label,
      filename: r.filename,
      isDefault: r.isDefault,
      skillsCount: r.parsed?.skills.length ?? 0,
      createdAt: r.createdAt,
    }));
    await auditAgentCall(ctx, req, 'agent_tool.list_resumes', 'resumes');
    res.json({ resumes });
  });

  router.get('/resumes/:id', async (req: AgentAuthenticatedRequest, res) => {
    const resume = ctx.repos.profile.getResume(String(req.params.id));
    if (!resume) throw new NotFoundError('Resume not found');
    const factsCount = ctx.repos.profile
      .listFacts(undefined, { confirmedOnly: true })
      .filter((f) => f.sourceResumeId === resume.id).length;
    await auditAgentCall(ctx, req, 'agent_tool.get_resume', resume.id);
    res.json({
      id: resume.id,
      roleTag: resume.roleTag,
      label: resume.label,
      filename: resume.filename,
      isDefault: resume.isDefault,
      summary: boundText(resume.parsed?.summary ?? '', 1000),
      skills: (resume.parsed?.skills ?? []).slice(0, 40),
      confirmedFactsCount: factsCount,
      createdAt: resume.createdAt,
    });
  });

  router.get('/companies/:ref', async (req: AgentAuthenticatedRequest, res) => {
    const raw = String(req.params.ref);
    const maybeJob = ctx.repos.jobs.resolveRef(raw);
    const companyName = maybeJob ? maybeJob.company : raw;
    const company = ctx.repos.contacts.getCompanyByName(companyName);
    const contacts = maybeJob
      ? ctx.repos.contacts.listContactsForJob(maybeJob.id)
      : company
        ? ctx.repos.contacts.listContactsByCompany(company.name)
        : [];
    await auditAgentCall(ctx, req, 'agent_tool.get_company_context', companyName);
    res.json({
      companyName,
      untrusted: true,
      domain: company?.domain ?? null,
      careersUrl: company?.careersUrl ?? null,
      contextFactsWrapped: wrapUntrustedData(
        'company_context',
        boundText(JSON.stringify(company?.contextFacts ?? []), 3000),
      ),
      contacts: contacts.slice(0, 10).map((c) => ({
        id: c.id,
        type: c.type,
        email: c.email,
        confidence: c.confidence,
        verifiedMx: c.verifiedMx,
        status: c.status,
      })),
    });
  });

  router.get('/applications', async (req: AgentAuthenticatedRequest, res) => {
    const limit = Math.min(25, Math.max(1, Number(req.query.limit ?? 10) || 10));
    const apps = ctx.repos.applications
      .list()
      .slice(0, limit)
      .map((a) => {
        const job = ctx.repos.jobs.getById(a.jobId);
        return {
          id: a.id,
          jobId: a.jobId,
          shortRef: formatShortJobRef(a.jobId),
          jobTitle: job?.title ?? 'Unknown',
          company: job?.company ?? 'Unknown',
          mode: a.mode,
          status: a.status,
          submittedAt: a.submittedAt,
          error: a.error,
        };
      });
    await auditAgentCall(ctx, req, 'agent_tool.get_application_status', 'applications');
    res.json({ applications: apps });
  });

  router.get('/reports/daily', async (req: AgentAuthenticatedRequest, res) => {
    const { digest, messages } = buildAndPersistRunDigest({
      repos: ctx.repos,
      kind: 'daily',
    });
    const pendingApprovals = ctx.repos.approvals.list('pending').length;
    const totalApplications = ctx.repos.applications.list().length;
    await auditAgentCall(ctx, req, 'agent_tool.generate_daily_report', 'report', {
      digestId: digest.id,
    });
    res.json({
      digestId: digest.id,
      digestText: messages.join('\n\n'),
      digestMessages: messages,
      summary: boundText(messages.join('\n\n'), 3000),
      digestSummary: digest.summary,
      topPicks: digest.items.slice(0, 5),
      pendingApprovals,
      totalApplications,
    });
  });

  router.get('/notifications', async (req: AgentAuthenticatedRequest, res) => {
    const limit = Math.min(20, Math.max(1, Number(req.query.limit ?? 10) || 10));
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const { dailyProactiveCap } = resolveMatchingThresholds(prefs);
    const proactiveTypes = [
      'task_completed',
      'task_progress',
      'task_failed',
      'session_needed',
      'reply_received',
    ] as const;
    const since24hIso = new Date(Date.now() - 86_400_000).toISOString();
    const deliveredLast24h = ctx.repos.agent.countDeliveredNotificationsSince(since24hIso, {
      eventTypes: proactiveTypes,
    });
    const capReached = deliveredLast24h >= dailyProactiveCap;
    const notifications = ctx.repos.agent.listDueNotifications(
      limit,
      new Date().toISOString(),
      capReached ? { excludeEventTypes: proactiveTypes } : undefined,
    );
    await auditAgentCall(ctx, req, 'agent_tool.get_notifications', 'notifications', {
      count: notifications.length,
      deliveredLast24h,
      dailyProactiveCap,
      capReached,
    });
    res.json({ notifications, dailyProactiveCap, deliveredLast24h, capReached });
  });

  // Apply explicit read scope guard cleanly on all GET routes above if not manually asserted:
  // (Adding route-level middleware for GET routes ensures uniform enforcement)

  // -------------------- WRITE TOOLS --------------------

  router.post(
    '/notifications/ack',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          deliveredIds: z.array(z.string()).default([]),
          retryIds: z
            .array(
              z.object({
                id: z.string(),
                nextAttemptIso: z.string(),
                rateLimited: z.boolean().default(false),
              }),
            )
            .default([]),
        }),
        req.body,
      );
      const delivered = ctx.repos.agent.markNotificationsDelivered(body.deliveredIds);
      for (const r of body.retryIds) {
        ctx.repos.agent.markNotificationRetry(r.id, r.nextAttemptIso, r.rateLimited);
      }
      await auditAgentCall(ctx, req, 'agent_tool.ack_notifications', 'notifications', {
        delivered,
        retried: body.retryIds.length,
      });
      res.json({ delivered, retried: body.retryIds.length });
    },
  );

  router.post(
    '/scraping/start',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          keywords: z.array(z.string().min(1)).optional(),
          sources: z.array(z.string().min(1)).optional(),
          maxAgeDays: z.number().int().min(1).max(90).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'scraping.start',
        body,
        async () => {
          const existingRun = ctx.runLock.getActiveRunId();
          if (existingRun) {
            throw new ConflictError(`Scraping run ${existingRun} is already in progress`, {
              activeRunId: existingRun,
            });
          }

          const task = ctx.repos.agent.createTask({
            kind: 'scraping',
            status: 'running',
            idempotencyKey: key,
            progress: { stage: 'starting', sources: body.sources ?? [] },
          });

          if (!ctx.startRun) {
            throw new ValidationError('Pipeline startRun is not initialized');
          }
          const { runId, promise } = ctx.startRun('manual', {
            sourcesOverride: body.sources,
            maxAgeDays: body.maxAgeDays,
          });

          ctx.repos.agent.updateTask(task.id, { runId, status: 'running' });

          void promise
            .then(() => {
              const run = ctx.repos.runs.getRun(runId);
              const stats = (run?.stats ?? {}) as Record<string, unknown>;
              const sources = (stats.sources ?? {}) as Record<string, { stopReason?: string }>;
              const sessionNeeded = Object.entries(sources)
                .filter(
                  ([, s]) => s?.stopReason === 'session_expired' || s?.stopReason === 'challenge',
                )
                .map(([name]) => name);

              const finalStatus =
                sessionNeeded.length > 0
                  ? 'session_needed'
                  : run?.status === 'cancelled'
                    ? 'cancelled'
                    : 'completed';

              ctx.repos.agent.updateTask(task.id, {
                status: finalStatus,
                resultSummary: stats,
                finishedAt: new Date().toISOString(),
              });

              if (sessionNeeded.length > 0 && Number(stats.discovered ?? 0) === 0) {
                ctx.repos.agent.enqueueNotification({
                  eventType: 'session_needed',
                  dedupeKey: `session_needed:${runId}`,
                  verbatimText: `Browser login/session needed for: ${sessionNeeded.join(', ')}. Open Settings -> Connections -> Open Browser Login on desktop.`,
                  metadata: { runId, taskId: task.id, sources: sessionNeeded },
                });
              } else {
                const { digest, messages } = buildAndPersistRunDigest({
                  repos: ctx.repos,
                  runId,
                  kind: 'run',
                  stats,
                });
                ctx.repos.agent.enqueueNotification({
                  eventType: 'task_completed',
                  dedupeKey: `run_completed:${runId}`,
                  verbatimText: messages.join('\n\n'),
                  metadata: {
                    runId,
                    taskId: task.id,
                    digestId: digest.id,
                    digestParts: messages,
                    discovered: digest.summary.found,
                    aboveThreshold: digest.summary.aboveThreshold,
                  },
                });
              }
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.repos.agent.updateTask(task.id, {
                status: 'failed',
                error: msg,
                finishedAt: new Date().toISOString(),
              });
              ctx.repos.agent.enqueueNotification({
                eventType: 'task_failed',
                dedupeKey: `run_failed:${runId}`,
                verbatimText: `Job search failed: ${msg}`,
                metadata: { runId, taskId: task.id },
              });
            });

          await auditAgentCall(ctx, req, 'agent_tool.start_job_scraping', runId, {
            taskId: task.id,
          });
          return { taskId: task.id, runId, status: 'running' as const };
        },
      );

      res.status(replayed ? 200 : 202).json({ ...result, replayed });
    },
  );

  router.post(
    '/scraping/stop',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const stoppedRunId = ctx.stopRun?.() ?? null;
      if (stoppedRunId) {
        const task = ctx.repos.agent.getTaskByRunId(stoppedRunId);
        if (task) {
          ctx.repos.agent.updateTask(task.id, {
            status: 'cancelled',
            finishedAt: new Date().toISOString(),
          });
        }
      }
      await auditAgentCall(ctx, req, 'agent_tool.stop_scraping', stoppedRunId ?? 'none');
      res.json({ stoppedRunId });
    },
  );

  router.post(
    '/matching/run',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          limit: z.number().int().min(1).max(50).default(20),
          query: z.string().optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(ctx, key, 'matching.run', body, async () => {
        const task = ctx.repos.agent.createTask({
          kind: 'matching',
          status: 'running',
          idempotencyKey: key,
          progress: { limit: body.limit },
        });

        void (async () => {
          try {
            const profile = ctx.repos.profile.getProfile();
            const resumes = ctx.repos.profile.listResumes();
            const facts = ctx.repos.profile
              .listFacts(undefined, { confirmedOnly: true })
              .map(({ embedding: _e, ...rest }) => rest);
            const cachedInsightRaw = ctx.repos.settings.get('candidate_profile_insight');
            const parsedCached = cachedInsightRaw
              ? candidateProfileInsightSchema.safeParse(cachedInsightRaw)
              : null;
            const candidateInsight = parsedCached?.success
              ? parsedCached.data
              : await buildIntelligentCandidateProfile({
                  resumes,
                  facts,
                  profile,
                  llm: ctx.llm,
                  localOnlyMode: profile?.preferences.localOnlyMode,
                });

            const pool = ctx.repos.jobs.list({ page: 1, pageSize: 200 }).items;
            const jobById = new Map(pool.map((j) => [j.id, j]));
            const retrieval = await retrieveCandidateJobs({
              jobs: pool,
              profile,
              facts,
              resumes,
              insight: candidateInsight,
              embeddings: ctx.embeddings,
            });
            const candidateIds = Array.from(retrieval.signalsByJobId.keys()).slice(0, body.limit);
            let scored = 0;
            let matched = 0;
            for (const jobId of candidateIds) {
              const candidateJob = jobById.get(jobId);
              if (!candidateJob) continue;
              const resScore = await ctx.scorer.scoreJob({
                job: candidateJob,
                profile,
                resumes,
                facts,
              });
              scored += 1;
              if (resScore.nextStatus === 'scored') matched += 1;
            }
            ctx.repos.agent.updateTask(task.id, {
              status: 'completed',
              resultSummary: {
                retrieved: retrieval.retrievedCount,
                scored,
                matched,
              },
              finishedAt: new Date().toISOString(),
            });
            ctx.repos.agent.enqueueNotification({
              eventType: 'task_completed',
              dedupeKey: `task_completed:${task.id}`,
              verbatimText: `CV matching finished (${scored} scored, ${matched} above apply threshold).`,
              metadata: { taskId: task.id, scored, matched },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.repos.agent.updateTask(task.id, {
              status: 'failed',
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        await auditAgentCall(ctx, req, 'agent_tool.match_jobs_with_cv', task.id);
        return { taskId: task.id, status: 'running' as const };
      });

      res.status(replayed ? 200 : 202).json({ ...result, replayed });
    },
  );

  router.post(
    '/jobs/:ref/save',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({ idempotencyKey: z.string().min(4).optional() }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);
      const job = ctx.repos.jobs.resolveRef(String(req.params.ref));
      if (!job) throw new NotFoundError('Job not found');

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'jobs.save',
        { id: job.id },
        async () => {
          ctx.repos.settings.set(`saved_job:${job.id}`, {
            jobId: job.id,
            shortRef: formatShortJobRef(job.id),
            savedAt: new Date().toISOString(),
          });
          await auditAgentCall(ctx, req, 'agent_tool.save_job', job.id);
          return { saved: true, job: toCompactJob(job, ctx.repos.jobs.getLatestScore(job.id)) };
        },
      );
      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/contacts/discover',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          jobRef: z.string().min(1),
          forceRefresh: z.boolean().optional(),
        }),
        req.body,
      );
      const job = ctx.repos.jobs.resolveRef(body.jobRef);
      if (!job) throw new NotFoundError('Job not found');
      const result = await ctx.contactDiscovery.discoverForJob(job, {
        forceRefresh: body.forceRefresh,
      });
      await auditAgentCall(ctx, req, 'agent_tool.find_company_contact', job.id, {
        found: result.contacts.length,
      });
      res.json({
        shortRef: formatShortJobRef(job.id),
        eligibleContacts: result.eligibleContacts,
        confirmationRequiredContacts: result.confirmationRequiredContacts,
        recommendation: result.recommendation,
        message: result.message,
      });
    },
  );

  router.post(
    '/applications/prepare',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          jobRef: z.string().min(1),
          resumeId: z.string().optional(),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);
      const job = ctx.repos.jobs.resolveRef(body.jobRef);
      if (!job) throw new NotFoundError('Job not found');

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'applications.prepare',
        { jobId: job.id, resumeId: body.resumeId ?? null },
        async () => {
          const resumes = ctx.repos.profile.listResumes();
          const resume =
            (body.resumeId ? resumes.find((r) => r.id === body.resumeId) : null) ??
            resumes.find((r) => r.isDefault) ??
            resumes[0];
          if (!resume) throw new ValidationError('Upload a resume before preparing an application');

          const facts = ctx.repos.profile
            .listFacts(undefined, { confirmedOnly: true })
            .map(({ embedding: _e, ...rest }) => rest);
          const profile = ctx.repos.profile.getProfile();
          const tailored = await ctx.tailorService.tailorForJob({
            job,
            resume,
            profile,
            allFacts: facts,
          });
          if (tailored.document.validationStatus !== 'passed') {
            throw new ValidationError(
              `Resume validation failed (${(tailored.document.violations ?? []).join('; ')})`,
            );
          }

          const latestScore = ctx.repos.jobs.getLatestScore(job.id);
          const approval = await ctx.approvalManager.requestApproval({
            job,
            score: latestScore,
            resume,
          });
          const actionPayload = buildCanonicalApplicationAction(job, tailored.document.id);
          const renderedSummary = renderApplicationSummary(actionPayload);
          const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
            actionPayload,
            renderedSummary,
          });

          const verbatimOutbound = `${renderedSummary}\nReply with code ${issued.code} (or approve in Dashboard) to submit.`;
          await ctx.approvalManager.notify(verbatimOutbound);
          ctx.repos.agent.enqueueNotification({
            eventType: 'approval_needed',
            dedupeKey: `approval_needed:${issued.approval.id}:${issued.actionHash}`,
            verbatimText: verbatimOutbound,
            metadata: { approvalId: issued.approval.id, kind: 'application', jobId: job.id },
          });

          await auditAgentCall(ctx, req, 'agent_tool.prepare_application', job.id, {
            approvalId: issued.approval.id,
          });

          // Never return the plaintext confirmation code in the agent tool response!
          return {
            approvalId: issued.approval.id,
            shortRef: formatShortJobRef(job.id),
            tailoredDocumentId: tailored.document.id,
            status: 'pending_approval',
            renderedSummary,
            actionHash: issued.actionHash,
          };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/outreach/prepare',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          jobRef: z.string().min(1),
          contactId: z.string().optional(),
          toEmail: z.string().email().optional(),
          tone: z.enum(['formal', 'friendly', 'concise']).optional(),
          customInstructions: z.string().max(600).optional(),
          attachResume: z.boolean().default(true),
          attachCoverLetter: z.boolean().default(false),
          confirmedSensitiveContact: z.boolean().default(false),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);
      const job = ctx.repos.jobs.resolveRef(body.jobRef);
      if (!job) throw new NotFoundError('Job not found');

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'outreach.prepare',
        { jobId: job.id, toEmail: body.toEmail ?? null, contactId: body.contactId ?? null },
        async () => {
          let contactId = body.contactId;
          let toEmail = body.toEmail;
          if (!contactId && !toEmail) {
            const discovered = await ctx.contactDiscovery.discoverForJob(job);
            const top = discovered.eligibleContacts[0];
            if (!top) throw new ValidationError(discovered.message);
            contactId = top.id;
            toEmail = top.email;
          }

          const draft = await ctx.outreachService.composeOutreachEmail({
            job,
            contactId,
            toEmail,
            tone: body.tone as OutreachTone | undefined,
            customInstructions: body.customInstructions,
            attachResume: body.attachResume,
            attachCoverLetter: body.attachCoverLetter,
            confirmedSensitiveContact: body.confirmedSensitiveContact,
          });
          const pending = await ctx.outreachService.requestApproval(draft.id, 'agent');
          const attachments = pending.attachments.map((a) => a.filename);
          const actionPayload = buildCanonicalOutreachAction({
            outreachId: pending.id,
            job,
            toEmail: pending.toEmail,
            subject: pending.subject,
            body: pending.body,
            attachments,
          });
          const renderedSummary = renderOutreachSummary({
            job,
            toEmail: pending.toEmail,
            subject: pending.subject,
            body: pending.body,
            attachments,
          });
          const approval = ctx.repos.approvals.create({
            jobId: job.id,
            kind: 'outreach',
            targetId: pending.id,
            channel: 'agent',
            actionPayload,
            renderedSummary,
          });
          const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
            actionPayload,
            renderedSummary,
          });

          const verbatimOutbound = `${renderedSummary}\nReply with code ${issued.code} (or approve in Dashboard) to send.`;
          await ctx.approvalManager.notify(verbatimOutbound);
          ctx.repos.agent.enqueueNotification({
            eventType: 'approval_needed',
            dedupeKey: `approval_needed:outreach:${pending.id}:${issued.actionHash}`,
            verbatimText: verbatimOutbound,
            metadata: { approvalId: issued.approval.id, kind: 'outreach', outreachId: pending.id },
          });

          await auditAgentCall(ctx, req, 'agent_tool.prepare_outreach_email', pending.id, {
            approvalId: issued.approval.id,
          });

          return {
            approvalId: issued.approval.id,
            outreachId: pending.id,
            shortRef: formatShortJobRef(job.id),
            toEmail: pending.toEmail,
            subject: pending.subject,
            attachments,
            validationStatus: pending.validationStatus,
            renderedSummary,
            actionHash: issued.actionHash,
          };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/applications/:id/track',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const appId = String(req.params.id);
      const body = parseBody(
        z.object({
          status: applicationStatusSchema,
          note: z.string().max(500).optional(),
        }),
        req.body,
      );
      const existing = ctx.repos.applications.getById(appId);
      if (!existing) throw new NotFoundError('Application not found');
      const updated = ctx.repos.applications.upsert({
        jobId: existing.jobId,
        tailoredDocumentId: existing.tailoredDocumentId,
        mode: existing.mode,
        status: body.status,
        submittedAt: existing.submittedAt,
        screenshotPath: existing.screenshotPath,
        error: body.note ?? existing.error,
      });
      await auditAgentCall(ctx, req, 'agent_tool.track_application', appId, {
        status: body.status,
      });
      res.json({ application: updated });
    },
  );

  router.post(
    '/companies/:name/block',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const company = String(req.params.name).trim();
      if (!company) throw new ValidationError('Company name is required');
      const profile = ctx.repos.profile.getProfile();
      if (!profile) throw new ValidationError('Profile is not initialized');
      const excluded = Array.from(new Set([...profile.preferences.blockedCompanies, company]));
      ctx.repos.profile.updatePreferences({ ...profile.preferences, blockedCompanies: excluded });
      const matching = ctx.repos.jobs.list({ search: company, page: 1, pageSize: 100 }).items;
      let skipped = 0;
      for (const j of matching) {
        if (j.company.toLowerCase().includes(company.toLowerCase())) {
          ctx.repos.jobs.updateStatus(j.id, 'skipped');
          skipped += 1;
        }
      }
      await auditAgentCall(ctx, req, 'agent_tool.block_company', company, { skipped });
      res.json({ blocked: true, company, skippedJobs: skipped });
    },
  );

  // -------------------- STAGING ENDPOINTS FOR GATED ACTIONS --------------------

  router.post(
    '/facts/stage',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Facts cannot be created or staged from scraped/emailed untrusted content.',
        );
      }
      const body = parseBody(
        z.object({
          kind: z.enum([
            'skill',
            'experience',
            'project',
            'education',
            'preference',
            'metric',
            'answer',
          ]),
          text: z.string().min(1).max(2000),
          structured: z.record(z.unknown()).default({}),
          channel: z.string().min(1).default('imessage'),
          resumeUpdate: z
            .object({
              resumeId: z.string(),
              roleTag: z.string().optional(),
              label: z.string().optional(),
            })
            .optional(),
        }),
        req.body,
      );

      const approvalKind = body.resumeUpdate ? 'resume_update' : 'fact_confirm';
      const actionPayload = {
        kind: approvalKind,
        factKind: body.kind,
        text: body.text,
        structured: body.structured,
        channel: body.channel,
        resumeUpdate: body.resumeUpdate ?? null,
      };
      const renderedSummary = body.resumeUpdate
        ? `[Approval Needed: Update Resume Metadata]\nResume: ${body.resumeUpdate.resumeId}\nRoleTag: ${body.resumeUpdate.roleTag ?? '(unchanged)'}\nLabel: ${body.resumeUpdate.label ?? '(unchanged)'}\nConfirmed Fact: ${body.text}`
        : `[Approval Needed: Save Confirmed Candidate Fact]\nCategory: ${body.kind}\nFact: ${body.text}`;

      const approval = ctx.repos.approvals.create({
        jobId: null,
        kind: approvalKind,
        targetId: body.resumeUpdate?.resumeId ?? 'fact_store',
        channel: body.channel,
        actionPayload,
        renderedSummary,
      });
      const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
        actionPayload,
        renderedSummary,
      });

      const verbatim = `${renderedSummary}\nReply with code ${issued.code} to confirm this exact fact.`;
      await ctx.approvalManager.notify(verbatim);
      ctx.repos.agent.enqueueNotification({
        eventType: 'approval_needed',
        dedupeKey: `approval_needed:fact:${issued.approval.id}`,
        verbatimText: verbatim,
        metadata: { approvalId: issued.approval.id, kind: approvalKind },
      });

      await auditAgentCall(ctx, req, 'agent_tool.stage_fact', issued.approval.id);
      res.json({
        approvalId: issued.approval.id,
        kind: approvalKind,
        status: 'pending_confirmation',
        renderedSummary,
        actionHash: issued.actionHash,
      });
    },
  );

  router.post(
    '/settings/stage',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError('Settings cannot be staged from untrusted triggers.');
      }
      const body = parseBody(
        z.object({
          dryRunDefault: z.boolean().optional(),
          autoApplyEnabled: z.boolean().optional(),
          linkedinEnabled: z.boolean().optional(),
          naukriEnabled: z.boolean().optional(),
        }),
        req.body,
      );
      const renderedSummary = [
        `[Approval Needed: Change Sensitive Settings]`,
        ...(body.dryRunDefault !== undefined
          ? [`dryRunDefault -> ${String(body.dryRunDefault)}`]
          : []),
        ...(body.autoApplyEnabled !== undefined
          ? [`autoApplyEnabled -> ${String(body.autoApplyEnabled)}`]
          : []),
        ...(body.linkedinEnabled !== undefined
          ? [`linkedinEnabled -> ${String(body.linkedinEnabled)}`]
          : []),
        ...(body.naukriEnabled !== undefined
          ? [`naukriEnabled -> ${String(body.naukriEnabled)}`]
          : []),
      ].join('\n');

      const actionPayload = { kind: 'settings_change', patch: body };
      const approval = ctx.repos.approvals.create({
        jobId: null,
        kind: 'settings_change',
        targetId: 'settings',
        channel: 'agent',
        actionPayload,
        renderedSummary,
      });
      const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
        actionPayload,
        renderedSummary,
      });

      const verbatim = `${renderedSummary}\nReply with code ${issued.code} to confirm.`;
      await ctx.approvalManager.notify(verbatim);
      ctx.repos.agent.enqueueNotification({
        eventType: 'approval_needed',
        dedupeKey: `approval_needed:settings:${issued.approval.id}`,
        verbatimText: verbatim,
        metadata: { approvalId: issued.approval.id, kind: 'settings_change' },
      });

      await auditAgentCall(ctx, req, 'agent_tool.stage_settings', issued.approval.id);
      res.json({
        approvalId: issued.approval.id,
        kind: 'settings_change',
        status: 'pending_confirmation',
        renderedSummary,
        actionHash: issued.actionHash,
      });
    },
  );

  router.post(
    '/delete/stage',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          targetType: z.enum(['resume', 'fact', 'job']),
          targetId: z.string().min(1),
        }),
        req.body,
      );
      const renderedSummary = `[Approval Needed: Delete ${body.targetType}]\nTarget ID: ${body.targetId}`;
      const actionPayload = { kind: 'delete_record', ...body };
      const approval = ctx.repos.approvals.create({
        jobId: body.targetType === 'job' ? body.targetId : null,
        kind: 'delete_record',
        targetId: body.targetId,
        channel: 'agent',
        actionPayload,
        renderedSummary,
      });
      const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
        actionPayload,
        renderedSummary,
      });
      const verbatim = `${renderedSummary}\nReply with code ${issued.code} to confirm deletion.`;
      await ctx.approvalManager.notify(verbatim);
      await auditAgentCall(ctx, req, 'agent_tool.stage_delete', body.targetId);
      res.json({
        approvalId: issued.approval.id,
        kind: 'delete_record',
        status: 'pending_confirmation',
        renderedSummary,
        actionHash: issued.actionHash,
      });
    },
  );

  // -------------------- GATED EXECUTION TOOLS --------------------
  // All gated routes verify: (1) 'gated' scope, (2) !untrustedTrigger,
  // (3) valid single-use confirmationCode bound to unchanged actionHash,
  // (4) idempotencyKey.

  router.post(
    '/gated/submit-application',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          approvalId: z.string().optional(),
          jobRef: z.string().min(1),
          confirmationCode: z.string().min(4),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);
      const job = ctx.repos.jobs.resolveRef(body.jobRef);
      if (!job) throw new NotFoundError('Job not found');
      const latestDoc = ctx.repos.jobs.getLatestTailoredDocument(job.id);
      const expectedPayload = buildCanonicalApplicationAction(job, latestDoc?.id ?? null);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.submit_application',
        { jobId: job.id, code: body.confirmationCode },
        async () => {
          const check = ctx.repos.approvals.verifyAndConsumeCode({
            approvalId: body.approvalId,
            code: body.confirmationCode,
            expectedActionPayload: expectedPayload,
            kind: 'application',
          });
          if (!check.ok) {
            throw new PolicyViolationError(check.message, { reason: check.reason });
          }
          ctx.repos.jobs.updateStatus(job.id, 'approved');
          const application = await ctx.applicationRunner.applyToJob(job.id);
          await auditAgentCall(ctx, req, 'agent_tool.submit_application', job.id, {
            approvalId: check.approval.id,
            mode: application.mode,
            status: application.status,
          });
          return {
            shortRef: formatShortJobRef(job.id),
            applicationId: application.id,
            mode: application.mode,
            status: application.status,
            error: application.error,
          };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/gated/send-email',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          approvalId: z.string().optional(),
          outreachId: z.string().min(1),
          confirmationCode: z.string().min(4),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);
      const outreach = ctx.repos.mail.getOutreach(body.outreachId);
      if (!outreach) throw new NotFoundError('Outreach draft not found');
      const job = ctx.repos.jobs.getById(outreach.jobId);
      if (!job) throw new NotFoundError('Job not found');

      const expectedPayload = buildCanonicalOutreachAction({
        outreachId: outreach.id,
        job,
        toEmail: outreach.toEmail,
        subject: outreach.subject,
        body: outreach.body,
        attachments: outreach.attachments.map((a) => a.filename),
      });

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.send_email',
        { outreachId: outreach.id, code: body.confirmationCode },
        async () => {
          const check = ctx.repos.approvals.verifyAndConsumeCode({
            approvalId: body.approvalId,
            code: body.confirmationCode,
            expectedActionPayload: expectedPayload,
            kind: 'outreach',
          });
          if (!check.ok) {
            throw new PolicyViolationError(check.message, { reason: check.reason });
          }
          await ctx.outreachService.decideOutreach(outreach.id, 'approved');
          const sent = await ctx.outreachService.sendOutreach(outreach.id);
          await auditAgentCall(ctx, req, 'agent_tool.send_email', outreach.id, {
            approvalId: check.approval.id,
            status: sent.status,
          });
          return {
            outreachId: sent.id,
            status: sent.status,
            gmailMessageId: sent.gmailMessageId,
          };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/gated/confirm-fact',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          approvalId: z.string().optional(),
          confirmationCode: z.string().min(4),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.confirm_fact',
        { approvalId: body.approvalId ?? null, code: body.confirmationCode },
        async () => {
          const check = ctx.repos.approvals.verifyAndConsumeCode({
            approvalId: body.approvalId,
            code: body.confirmationCode,
          });
          if (!check.ok) {
            throw new PolicyViolationError(check.message, { reason: check.reason });
          }
          const payload = check.actionPayload as {
            kind?: string;
            factKind?: string;
            text?: string;
            structured?: Record<string, unknown>;
            channel?: string;
            resumeUpdate?: { resumeId: string; roleTag?: string; label?: string } | null;
          };
          if (payload.kind !== 'fact_confirm' && payload.kind !== 'resume_update') {
            throw new PolicyViolationError(
              'Approval code does not belong to a fact/resume confirmation',
            );
          }

          let updatedResumeId: string | null = null;
          if (payload.resumeUpdate?.resumeId) {
            const updatedResume = ctx.repos.profile.updateResume(payload.resumeUpdate.resumeId, {
              ...(payload.resumeUpdate.roleTag !== undefined
                ? { roleTag: payload.resumeUpdate.roleTag }
                : {}),
              ...(payload.resumeUpdate.label !== undefined
                ? { label: payload.resumeUpdate.label }
                : {}),
            });
            updatedResumeId = updatedResume?.id ?? null;
          }

          const fact = ctx.repos.profile.createFact({
            kind: (payload.factKind ?? 'experience') as 'experience',
            text: payload.text ?? '',
            structured: payload.structured ?? {},
            sourceResumeId: updatedResumeId,
            provenanceSource: 'user_confirmed',
            provenanceChannel: payload.channel ?? 'imessage',
            provenanceActor: 'user',
          });

          await auditAgentCall(ctx, req, 'agent_tool.confirm_fact', fact.id, {
            approvalId: check.approval.id,
            version: fact.version,
          });
          return {
            factId: fact.id,
            version: fact.version,
            provenanceSource: fact.provenanceSource,
            updatedResumeId,
          };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/gated/apply-settings',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          approvalId: z.string().optional(),
          confirmationCode: z.string().min(4),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.apply_settings',
        { approvalId: body.approvalId ?? null, code: body.confirmationCode },
        async () => {
          const check = ctx.repos.approvals.verifyAndConsumeCode({
            approvalId: body.approvalId,
            code: body.confirmationCode,
            kind: 'settings_change',
          });
          if (!check.ok) {
            throw new PolicyViolationError(check.message, { reason: check.reason });
          }
          const patch = (check.actionPayload.patch ?? {}) as {
            dryRunDefault?: boolean;
            autoApplyEnabled?: boolean;
            linkedinEnabled?: boolean;
            naukriEnabled?: boolean;
          };
          if (patch.linkedinEnabled !== undefined) {
            ctx.repos.settings.set('linkedin_enabled', { enabled: patch.linkedinEnabled });
          }
          if (patch.naukriEnabled !== undefined) {
            ctx.repos.settings.set('naukri_enabled', { enabled: patch.naukriEnabled });
          }
          if (patch.dryRunDefault !== undefined) {
            ctx.repos.settings.set('dry_run_default', { enabled: patch.dryRunDefault });
          }
          if (patch.autoApplyEnabled !== undefined) {
            ctx.repos.settings.set('auto_apply_enabled', { enabled: patch.autoApplyEnabled });
          }
          await auditAgentCall(ctx, req, 'agent_tool.update_live_settings', 'settings', patch);
          return { applied: true, patch };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/gated/delete',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          approvalId: z.string().optional(),
          confirmationCode: z.string().min(4),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.delete',
        { approvalId: body.approvalId ?? null, code: body.confirmationCode },
        async () => {
          const check = ctx.repos.approvals.verifyAndConsumeCode({
            approvalId: body.approvalId,
            code: body.confirmationCode,
            kind: 'delete_record',
          });
          if (!check.ok) {
            throw new PolicyViolationError(check.message, { reason: check.reason });
          }
          const payload = check.actionPayload as {
            targetType: 'resume' | 'fact' | 'job';
            targetId: string;
          };
          let deleted = false;
          if (payload.targetType === 'resume') {
            deleted = ctx.repos.profile.deleteResume(payload.targetId);
          } else if (payload.targetType === 'fact') {
            deleted = ctx.repos.profile.deleteFact(payload.targetId);
          } else if (payload.targetType === 'job') {
            const job = ctx.repos.jobs.resolveRef(payload.targetId);
            if (job) {
              ctx.repos.jobs.updateStatus(job.id, 'skipped');
              deleted = true;
            }
          }
          await auditAgentCall(ctx, req, 'agent_tool.delete_record', payload.targetId, {
            targetType: payload.targetType,
            deleted,
          });
          return { deleted, targetType: payload.targetType, targetId: payload.targetId };
        },
      );

      res.json({ ...result, replayed });
    },
  );

  return router;
}
