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
  collectGroundingFromBackendPayloads,
  compactJobSummarySchema,
  formatFriendlyPostedDate,
  jobQuerySchema,
  renderJobDetailCard,
  resolveMatchingThresholds,
  sanitizePlainPhoneText,
} from '@jobpilot/shared';
import { wrapUntrustedData } from '@jobpilot/core';
import { stableJsonHash } from '@jobpilot/db';
import { retrieveCandidateJobs } from '@jobpilot/matching';
import { buildIntelligentCandidateProfile } from '@jobpilot/rag';
import {
  agentApiRateLimiter,
  createRequireAgentAuth,
  createRequireHumanDecisionAuth,
  provisionHumanDecisionCredential,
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

  router.post('/agent-tokens/human-decision', async (req, res) => {
    const { plaintextHumanToken } = provisionHumanDecisionCredential(ctx.repos.settings);
    ctx.auditLogger.registerSecretForRedaction(plaintextHumanToken);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'human_decision_credential.rotated',
      target: 'human_decision_token_hash',
      payload: { source: req.path },
    });
    res.status(201).json({
      plaintextHumanToken,
      warning: 'Store in gateway config as jobpilotHumanApprovalToken; never give to AI prompts.',
    });
  });

  return router;
}

function buildDetailCardForJob(
  ctx: ServerContext,
  job: Job,
  itemNumber?: number | null,
  postedFriendlyOverride?: string | null,
): string {
  const score = ctx.repos.jobs.getLatestScore(job.id);
  const resumes = ctx.repos.profile.listResumes();
  const chosenResume =
    (score?.resumeId ? resumes.find((r) => r.id === score.resumeId) : null) ??
    resumes.find((r) => r.isDefault) ??
    resumes[0] ??
    null;

  const expl = score?.matchExplanation;
  const reqTable = score?.requirementTable ?? [];
  const directSkills = expl?.directMatchedSkills?.slice(0, 4) ?? [];
  const matchedReqs = reqTable
    .filter((r) => r.status === 'matched')
    .map((r) => r.requirement)
    .slice(0, 3);
  const matchesLine =
    directSkills.length > 0
      ? directSkills.join(', ')
      : matchedReqs.length > 0
        ? matchedReqs.join(', ')
        : 'Role alignment noted';

  const missingList =
    expl?.missingRequirements && expl.missingRequirements.length > 0
      ? expl.missingRequirements.slice(0, 3)
      : reqTable
          .filter((r) => r.status === 'missing')
          .map((r) => r.requirement)
          .slice(0, 3);
  const missingLine = missingList.length > 0 ? missingList.join(', ') : 'None noted';

  const workType = job.remote
    ? 'Remote'
    : score?.requirements?.remote === 'hybrid'
      ? 'Hybrid'
      : 'On-site';

  const friendlyDate =
    postedFriendlyOverride || formatFriendlyPostedDate(job.postedAt, job.sourcePostedText);

  return renderJobDetailCard({
    itemNumber,
    title: job.title,
    company: job.company,
    location: job.location,
    workType,
    postedFriendly: friendlyDate,
    source: job.source,
    score: score?.score ?? null,
    band: score?.subScores?.decision ?? null,
    reasons: score?.reasons ?? [],
    matchesLine,
    missingLine,
    resumeName: chosenResume?.label ?? chosenResume?.filename ?? 'Default Resume',
    url: job.url,
  });
}

function resolveDigestOrJobRef(
  ctx: ServerContext,
  ref: { itemNumber?: number; jobRef?: string; digestId?: string },
):
  | { ok: true; job: Job; itemNumber: number | null; postedFriendly: string | null }
  | {
      ok: false;
      status: 'no_digest' | 'expired' | 'item_not_found' | 'not_found';
      clarification: string;
    } {
  const numCandidate =
    ref.itemNumber !== undefined
      ? ref.itemNumber
      : ref.jobRef && /^\s*#?(\d{1,3})\s*$/.test(ref.jobRef)
        ? Number(ref.jobRef.replace(/[^\d]/g, ''))
        : undefined;

  if (numCandidate !== undefined && Number.isInteger(numCandidate) && numCandidate > 0) {
    const looked = ctx.repos.digests.resolveItemNumber(numCandidate, { digestId: ref.digestId });
    if (looked.status === 'no_digest') {
      return {
        ok: false,
        status: 'no_digest',
        clarification:
          'You do not have an active job digest yet. Want me to run a quick search or list your recent top matches?',
      };
    }
    if (looked.status === 'expired') {
      return {
        ok: false,
        status: 'expired',
        clarification:
          'That digest has expired. Want me to fetch a fresh summary of your latest matches?',
      };
    }
    if (looked.status === 'item_not_found') {
      return {
        ok: false,
        status: 'item_not_found',
        clarification: `That digest only has ${looked.digest.items.length} numbered items. Which number between 1 and ${looked.digest.items.length} did you mean?`,
      };
    }
    const job = ctx.repos.jobs.getById(looked.item.jobId);
    if (!job) {
      return {
        ok: false,
        status: 'not_found',
        clarification:
          'That job is no longer in your list. Want me to show your current top picks?',
      };
    }
    return {
      ok: true,
      job,
      itemNumber: looked.item.itemNumber,
      postedFriendly: looked.item.postedFriendly,
    };
  }

  if (ref.jobRef) {
    const job = ctx.repos.jobs.resolveRef(ref.jobRef);
    if (job) {
      return { ok: true, job, itemNumber: null, postedFriendly: null };
    }
  }
  return {
    ok: false,
    status: 'not_found',
    clarification:
      'I could not match that job reference. Which number from the latest digest (e.g. 1 or 2) did you mean?',
  };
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

  // Separate human-decision confirmation endpoint (REJECTS agent tokens with 403).
  // Mounted BEFORE createRequireAgentAuth so only JOBPILOT_HUMAN_APPROVAL_TOKEN /
  // human_decision_token_hash may confirm YES <code> actions.
  router.post(
    '/human-confirm',
    createRequireHumanDecisionAuth(ctx.repos.settings, ctx.repos.agent),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          confirmationCode: z.string().min(4).max(32),
          sender: z.string().optional(),
          channel: z.string().optional(),
        }),
        req.body ?? {},
      );
      const check = ctx.repos.approvals.verifyAndConsumeCode({
        code: body.confirmationCode,
      });
      if (!check.ok) {
        throw new PolicyViolationError(check.message, { reason: check.reason });
      }

      const approval = check.approval;
      const payload = check.actionPayload;
      const kind = approval.kind ?? 'application';

      if (kind === 'application') {
        const jobId = String(payload.jobId ?? approval.jobId ?? '');
        const job = ctx.repos.jobs.getById(jobId);
        if (!job) throw new NotFoundError('Job not found for confirmation');
        const expectedPayload = buildCanonicalApplicationAction(
          job,
          (payload.tailoredDocumentId as string | null | undefined) ?? null,
        );
        if (stableJsonHash(expectedPayload) !== approval.actionHash) {
          throw new PolicyViolationError(
            'Application details changed after confirmation was requested; approval is void.',
            { reason: 'hash_mismatch' },
          );
        }
        const existingApp = ctx.repos.applications.getByJobId(job.id);
        if (existingApp && existingApp.status === 'submitted') {
          const replyText = sanitizePlainPhoneText(
            `Already submitted to ${job.company} for ${job.title}.`,
          );
          res.json({ ok: true, kind, alreadySubmitted: true, replyText });
          return;
        }
        ctx.repos.jobs.updateStatus(job.id, 'approved');
        const application = await ctx.applicationRunner.applyToJob(job.id);
        await ctx.auditLogger.log({
          actor: 'user',
          action: 'human_confirm.application',
          target: job.id,
          payload: { approvalId: approval.id, status: application.status, mode: application.mode },
        });
        const replyText = sanitizePlainPhoneText(
          application.mode === 'dry_run'
            ? `Dry-run preview saved for ${job.title} at ${job.company} (not submitted because Live Mode is OFF).`
            : application.status === 'submitted'
              ? `Submitted application to ${job.company} for ${job.title}.`
              : `Application ${application.status} for ${job.title} at ${job.company}: ${application.error ?? 'Check Dashboard Applications.'}`,
        );
        res.json({
          ok: true,
          kind,
          status: application.status,
          mode: application.mode,
          replyText,
          groundedData: collectGroundingFromBackendPayloads([job, application]),
        });
        return;
      }

      if (kind === 'outreach') {
        const outreachId = String(payload.outreachId ?? approval.targetId ?? '');
        const outreach = ctx.repos.mail.getOutreach(outreachId);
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
        if (stableJsonHash(expectedPayload) !== approval.actionHash) {
          throw new PolicyViolationError(
            'Email draft changed after confirmation was requested; approval is void.',
            { reason: 'hash_mismatch' },
          );
        }
        await ctx.outreachService.decideOutreach(outreach.id, 'approved');
        const sent = await ctx.outreachService.sendOutreach(outreach.id);
        await ctx.auditLogger.log({
          actor: 'user',
          action: 'human_confirm.outreach',
          target: outreach.id,
          payload: { approvalId: approval.id, status: sent.status },
        });
        const replyText = sanitizePlainPhoneText(
          sent.status === 'sent'
            ? `Email sent to ${outreach.toEmail} for ${job.title} at ${job.company}.`
            : `Email ready (${sent.status}) for ${outreach.toEmail} (${job.title} at ${job.company}).`,
        );
        res.json({ ok: true, kind, status: sent.status, replyText });
        return;
      }

      if (kind === 'tailor_documents') {
        const jobIds = Array.isArray(payload.jobIds)
          ? (payload.jobIds as unknown[]).filter((x): x is string => typeof x === 'string')
          : [];
        const resumes = ctx.repos.profile.listResumes();
        const facts = ctx.repos.profile
          .listFacts(undefined, { confirmedOnly: true })
          .map(({ embedding: _e, ...rest }) => rest);
        const profile = ctx.repos.profile.getProfile();
        let doneCount = 0;
        const tailoredTitles: string[] = [];
        for (const jobId of jobIds) {
          const job = ctx.repos.jobs.getById(jobId);
          if (!job) continue;
          const score = ctx.repos.jobs.getLatestScore(job.id);
          const resume =
            (score?.resumeId ? resumes.find((r) => r.id === score.resumeId) : null) ??
            resumes.find((r) => r.isDefault) ??
            resumes[0];
          if (!resume) continue;
          await ctx.tailorService.tailorForJob({ job, resume, profile, allFacts: facts });
          doneCount += 1;
          tailoredTitles.push(`${job.title} (${job.company})`);
        }
        await ctx.auditLogger.log({
          actor: 'user',
          action: 'human_confirm.tailor_documents',
          target: approval.id,
          payload: { tailoredCount: doneCount },
        });
        const replyText = sanitizePlainPhoneText(
          `Tailored ${doneCount} resume${doneCount === 1 ? '' : 's'}${tailoredTitles.length > 0 ? `: ${tailoredTitles.join(', ')}` : ''}.`,
        );
        res.json({ ok: true, kind, tailoredCount: doneCount, replyText });
        return;
      }

      if (kind === 'settings_change') {
        const patch = (payload.patch ?? {}) as {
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
        const replyText = sanitizePlainPhoneText('Updated the requested settings.');
        res.json({ ok: true, kind, patch, replyText });
        return;
      }

      res.json({ ok: true, kind, replyText: sanitizePlainPhoneText('Confirmed action.') });
    },
  );

  router.use(createRequireAgentAuth(ctx.repos.agent));
  router.use((req, res, next) =>
    req.method === 'GET' ? requireAgentScope('read')(req, res, next) : next(),
  );

  // -------------------- READ TOOLS --------------------

  router.get('/digest/items', async (req: AgentAuthenticatedRequest, res) => {
    const q = parseQuery(
      z.object({
        digestId: z.string().optional(),
        itemNumbers: z.string().optional(),
        onlyRemote: z.coerce.boolean().optional(),
        role: z.string().optional(),
        company: z.string().optional(),
        offset: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(10).default(5),
        view: z.enum(['cards', 'list', 'why']).default('list'),
        allowMore: z.coerce.boolean().default(false),
      }),
      req.query,
    );

    const digest = q.digestId
      ? ctx.repos.digests.getById(q.digestId)
      : ctx.repos.digests.getLatest({ includeExpired: true });

    if (!digest) {
      res.json({
        status: 'no_digest',
        clarification: 'No digest found yet. Ask me to run a job check or daily summary.',
        cardsText: [],
        listText: '',
        items: [],
      });
      return;
    }

    if (Date.parse(digest.expiresAt) <= Date.now()) {
      res.json({
        status: 'expired',
        digestId: digest.id,
        clarification:
          'That digest has expired. Want me to build a fresh digest of your latest matches?',
        cardsText: [],
        listText: '',
        items: [],
      });
      return;
    }

    let items = [...digest.items];
    if (q.itemNumbers) {
      const requested = q.itemNumbers
        .split(/[,\s]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (requested.length > 0) {
        const missingNums = requested.filter((n) => !items.some((i) => i.itemNumber === n));
        items = requested
          .map((n) => items.find((i) => i.itemNumber === n))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        if (items.length === 0) {
          res.json({
            status: 'item_not_found',
            digestId: digest.id,
            clarification: `That digest only has numbers 1-${digest.items.length}. Which number (${missingNums.join(', ')} unknown) did you want?`,
            cardsText: [],
            listText: '',
            items: [],
          });
          return;
        }
      }
    }
    if (q.onlyRemote) {
      items = items.filter((i) => i.remote || /\bremote\b/i.test(i.location));
    }
    if (q.role && q.role.trim()) {
      const rolePattern = q.role.trim().toLowerCase();
      items = items.filter(
        (i) =>
          i.title.toLowerCase().includes(rolePattern) ||
          i.roleFamily.toLowerCase().includes(rolePattern),
      );
    }
    if (q.company && q.company.trim()) {
      const compPattern = q.company.trim().toLowerCase();
      items = items.filter((i) => i.company.toLowerCase().includes(compPattern));
    }

    const totalMatching = items.length;
    const maxSlice = q.view === 'cards' ? (q.allowMore ? q.limit : Math.min(3, q.limit)) : q.limit;
    const sliced = items.slice(q.offset, q.offset + maxSlice);

    const cardsText: string[] = [];
    const whyLines: string[] = [];
    const listLines: string[] = [];
    const urls: string[] = [];
    const titles: string[] = [];
    const numbers = new Set<string>(['100']);

    for (const item of sliced) {
      const job = ctx.repos.jobs.getById(item.jobId);
      if (!job) continue;
      urls.push(job.url);
      titles.push(job.title);
      numbers.add(String(item.itemNumber));
      if (item.score !== null) numbers.add(String(Math.round(item.score)));

      if (q.view === 'cards') {
        cardsText.push(buildDetailCardForJob(ctx, job, item.itemNumber, item.postedFriendly));
      } else if (q.view === 'why') {
        const sc = ctx.repos.jobs.getLatestScore(job.id);
        const matched = (sc?.requirementTable ?? [])
          .filter((r) => r.status === 'matched')
          .map((r) => r.requirement)
          .slice(0, 4);
        const missing = (sc?.requirementTable ?? [])
          .filter((r) => r.status === 'missing')
          .map((r) => r.requirement)
          .slice(0, 3);
        const caps = sc?.subScores?.capsApplied?.slice(0, 2) ?? [];
        whyLines.push(
          sanitizePlainPhoneText(
            [
              `${item.itemNumber}. ${job.title} at ${job.company} (Score ${sc?.score ?? 'n/a'}/100)`,
              matched.length > 0 ? `Matched: ${matched.join(', ')}` : '',
              missing.length > 0 ? `Missing: ${missing.join(', ')}` : 'Missing: none noted',
              caps.length > 0 ? `Note: ${caps.join('; ')}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
          ),
        );
      } else {
        listLines.push(
          `${item.itemNumber}. ${item.title} - ${item.company}, ${item.remote ? 'Remote' : item.location}, ${item.score ?? 'n/a'}, ${item.postedFriendly}`,
        );
      }
    }

    await auditAgentCall(ctx, req, 'agent_tool.get_digest_items', digest.id, {
      view: q.view,
      returned: sliced.length,
    });

    res.json({
      status: sliced.length > 0 ? 'ok' : 'empty',
      digestId: digest.id,
      totalMatching,
      returnedCount: sliced.length,
      truncatedTo3Cards: q.view === 'cards' && !q.allowMore && items.length > 3,
      items: sliced.map((i) => ({
        itemNumber: i.itemNumber,
        title: i.title,
        company: i.company,
        location: i.location,
        remote: i.remote,
        source: i.source,
        score: i.score,
        band: i.band,
        postedFriendly: i.postedFriendly,
        url: i.url,
      })),
      cardsText,
      listText: sanitizePlainPhoneText(listLines.join('\n')),
      whyText: sanitizePlainPhoneText(whyLines.join('\n\n')),
      groundedData: {
        urls,
        titles,
        numbers: Array.from(numbers),
      },
    });
  });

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

  router.get('/hybrid-search', async (req: AgentAuthenticatedRequest, res) => {
    const q = parseQuery(
      z.object({
        question: z.string().min(2).max(500),
        scope: z.enum(['auto', 'internal', 'company', 'role', 'market']).default('auto'),
        company: z.string().max(120).optional(),
        itemNumber: z.coerce.number().int().positive().optional(),
        jobRef: z.string().optional(),
      }),
      req.query,
    );

    let resolvedJobId: string | undefined;
    let resolvedCompany = q.company;
    if (q.itemNumber !== undefined || q.jobRef) {
      const r = resolveDigestOrJobRef(ctx, { itemNumber: q.itemNumber, jobRef: q.jobRef });
      if (r.ok) {
        resolvedJobId = r.job.id;
        resolvedCompany = resolvedCompany ?? r.job.company;
      }
    }

    const out = await ctx.hybridSearch.search({
      question: q.question,
      scope: q.scope,
      company: resolvedCompany,
      jobId: resolvedJobId,
    });

    await auditAgentCall(ctx, req, 'agent_tool.hybrid_search', q.scope, {
      webStatus: out.webStatus,
      webProviderId: out.webProviderId,
      webHits: out.fromWeb.length,
      companySaved: out.companySaved ?? null,
    });
    res.json(out);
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
    '/jobs/:ref/skip',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          undo: z.boolean().default(false),
          digestId: z.string().optional(),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const refStr = String(req.params.ref);
      const resolved = resolveDigestOrJobRef(ctx, { jobRef: refStr, digestId: body.digestId });
      if (!resolved.ok) {
        res.status(409).json({ status: resolved.status, clarification: resolved.clarification });
        return;
      }
      const { job, itemNumber } = resolved;
      const undoKey = `undo_skip:${job.id}`;

      if (body.undo) {
        const snap = ctx.repos.settings.get<{ previousStatus?: string }>(undoKey);
        const restoredStatus = (snap?.previousStatus ?? 'scored') as Job['status'];
        ctx.repos.jobs.updateStatus(job.id, restoredStatus);
        await auditAgentCall(ctx, req, 'agent_tool.undo_skip_job', job.id, { restoredStatus });
        res.json({
          undone: true,
          itemNumber,
          restoredStatus,
          replyText: sanitizePlainPhoneText(
            `Restored ${itemNumber ? `#${itemNumber}: ` : ''}${job.title} at ${job.company}.`,
          ),
        });
        return;
      }

      ctx.repos.settings.set(undoKey, {
        previousStatus: job.status,
        skippedAt: new Date().toISOString(),
      });
      ctx.repos.jobs.updateStatus(job.id, 'skipped');
      await auditAgentCall(ctx, req, 'agent_tool.skip_job', job.id, { previousStatus: job.status });
      res.json({
        skipped: true,
        itemNumber,
        previousStatus: job.status,
        replyText: sanitizePlainPhoneText(
          `Skipped ${itemNumber ? `#${itemNumber}: ` : ''}${job.title} at ${job.company}. Reply "undo skip ${itemNumber ?? formatShortJobRef(job.id)}" to restore.`,
        ),
      });
    },
  );

  router.post(
    '/preferences/filter',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          remotePreference: z.enum(['any', 'remote_only', 'hybrid', 'onsite']).optional(),
          locations: z.array(z.string()).optional(),
          maxJobAgeDays: z.number().int().min(1).max(365).nullable().optional(),
          undo: z.boolean().default(false),
        }),
        req.body ?? {},
      );
      const profile = ctx.repos.profile.getProfile();
      if (!profile) {
        throw new ValidationError('Create a profile first before updating search filters');
      }
      const undoKey = 'undo_search_filter';

      if (body.undo) {
        const snap = ctx.repos.settings.get<{
          remotePreference: 'any' | 'remote_only' | 'hybrid' | 'onsite';
          locations: string[];
          maxJobAgeDays: number | null;
        }>(undoKey);
        if (!snap) {
          res.json({
            undone: false,
            replyText: 'No recent filter change to undo.',
          });
          return;
        }
        ctx.repos.profile.upsertProfile({
          ...profile,
          preferences: {
            ...profile.preferences,
            remotePreference: snap.remotePreference,
            locations: snap.locations,
            maxJobAgeDays: snap.maxJobAgeDays,
          },
        });
        await auditAgentCall(ctx, req, 'agent_tool.undo_search_filter', 'profile');
        res.json({
          undone: true,
          replyText: sanitizePlainPhoneText(
            `Reverted search filter (work mode: ${snap.remotePreference}, locations: ${snap.locations.join(', ') || 'any'}).`,
          ),
        });
        return;
      }

      ctx.repos.settings.set(undoKey, {
        remotePreference: profile.preferences.remotePreference,
        locations: profile.preferences.locations,
        maxJobAgeDays: profile.preferences.maxJobAgeDays,
      });

      const nextPrefs = {
        ...profile.preferences,
        ...(body.remotePreference !== undefined ? { remotePreference: body.remotePreference } : {}),
        ...(body.locations !== undefined ? { locations: body.locations } : {}),
        ...(body.maxJobAgeDays !== undefined ? { maxJobAgeDays: body.maxJobAgeDays } : {}),
      };
      ctx.repos.profile.upsertProfile({
        ...profile,
        preferences: nextPrefs,
      });
      await auditAgentCall(ctx, req, 'agent_tool.update_search_filter', 'profile', body);
      res.json({
        updated: true,
        remotePreference: nextPrefs.remotePreference,
        locations: nextPrefs.locations,
        maxJobAgeDays: nextPrefs.maxJobAgeDays,
        replyText: sanitizePlainPhoneText(
          `Updated filter: work mode=${nextPrefs.remotePreference}, locations=${nextPrefs.locations.join(', ') || 'any'}. Reply "undo filter" to revert.`,
        ),
      });
    },
  );

  router.post(
    '/tailor/prepare',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          itemNumbers: z.array(z.number().int().positive()).max(5).optional(),
          jobRef: z.string().optional(),
          digestId: z.string().optional(),
        }),
        req.body ?? {},
      );
      const targets: Array<{ job: Job; itemNumber: number | null }> = [];
      if (body.itemNumbers && body.itemNumbers.length > 0) {
        for (const num of body.itemNumbers) {
          const r = resolveDigestOrJobRef(ctx, { itemNumber: num, digestId: body.digestId });
          if (!r.ok) {
            res.status(409).json({ status: r.status, clarification: r.clarification });
            return;
          }
          targets.push({ job: r.job, itemNumber: r.itemNumber });
        }
      } else if (body.jobRef) {
        const r = resolveDigestOrJobRef(ctx, { jobRef: body.jobRef, digestId: body.digestId });
        if (!r.ok) {
          res.status(409).json({ status: r.status, clarification: r.clarification });
          return;
        }
        targets.push({ job: r.job, itemNumber: r.itemNumber });
      }
      if (targets.length === 0) {
        res.status(409).json({
          status: 'item_not_found',
          clarification:
            'Which job numbers from the latest digest would you like tailored (for example "tailor 1 and 2")?',
        });
        return;
      }

      const labelList = targets
        .map((t) => `${t.itemNumber ? `#${t.itemNumber} ` : ''}${t.job.title} at ${t.job.company}`)
        .join(', ');
      const actionPayload = {
        kind: 'tailor_documents' as const,
        jobIds: targets.map((t) => t.job.id),
      };
      const renderedSummary = sanitizePlainPhoneText(`Tailor tailored resumes for ${labelList}?`);
      const approval = ctx.repos.approvals.create({
        jobId: targets[0]!.job.id,
        kind: 'tailor_documents',
        targetId: targets.map((t) => t.job.id).join(','),
        channel: 'agent',
        actionPayload,
        renderedSummary,
      });
      const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
        actionPayload,
        renderedSummary,
        ttlSeconds: 900,
        codeFormat: 'short_numeric',
      });
      const verbatimOutbound = `${renderedSummary} Reply YES ${issued.code} within 15 minutes.`;
      ctx.repos.agent.enqueueNotification({
        eventType: 'approval_needed',
        dedupeKey: `approval_needed:tailor:${issued.approval.id}:${issued.actionHash}`,
        verbatimText: verbatimOutbound,
        metadata: { approvalId: issued.approval.id, kind: 'tailor_documents', confirmCode: true },
      });
      await auditAgentCall(ctx, req, 'agent_tool.tailor_documents', approval.id, {
        count: targets.length,
      });
      res.json({
        status: 'pending_confirmation',
        count: targets.length,
        renderedSummary,
        expiresInMinutes: 15,
      });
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
          jobRef: z.string().min(1).optional(),
          itemNumber: z.number().int().positive().optional(),
          digestId: z.string().optional(),
          resumeId: z.string().optional(),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body,
      );
      const key = extractIdempotencyKey(req, body);
      const resolved = resolveDigestOrJobRef(ctx, {
        itemNumber: body.itemNumber,
        jobRef: body.jobRef,
        digestId: body.digestId,
      });
      if (!resolved.ok) {
        res.status(409).json({ status: resolved.status, clarification: resolved.clarification });
        return;
      }
      const { job, itemNumber } = resolved;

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
            notifyChannel: false,
          });
          const actionPayload = buildCanonicalApplicationAction(job, tailored.document.id);
          const renderedSummary = sanitizePlainPhoneText(
            `Submit to ${job.company} for ${job.title} with ${resume.label || resume.filename}?`,
          );
          const issued = ctx.repos.approvals.issueSingleUseCode(approval.id, {
            actionPayload,
            renderedSummary,
            ttlSeconds: 900,
            codeFormat: 'short_numeric',
          });

          const verbatimOutbound = `${renderedSummary} Reply YES ${issued.code} within 15 minutes.`;
          ctx.repos.agent.enqueueNotification({
            eventType: 'approval_needed',
            dedupeKey: `approval_needed:${issued.approval.id}:${issued.actionHash}`,
            verbatimText: verbatimOutbound,
            metadata: {
              approvalId: issued.approval.id,
              kind: 'application',
              jobId: job.id,
              confirmCode: true,
            },
          });

          await auditAgentCall(ctx, req, 'agent_tool.prepare_application', job.id, {
            approvalId: issued.approval.id,
          });

          // Never return the plaintext confirmation code in the agent tool response!
          return {
            itemNumber,
            shortRef: formatShortJobRef(job.id),
            tailoredDocumentId: tailored.document.id,
            status: 'pending_confirmation',
            renderedSummary,
            expiresInMinutes: 15,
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
          jobRef: z.string().min(1).optional(),
          itemNumber: z.number().int().positive().optional(),
          digestId: z.string().optional(),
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
      const resolved = resolveDigestOrJobRef(ctx, {
        itemNumber: body.itemNumber,
        jobRef: body.jobRef,
        digestId: body.digestId,
      });
      if (!resolved.ok) {
        res.status(409).json({ status: resolved.status, clarification: resolved.clarification });
        return;
      }
      const { job } = resolved;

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
          const renderedSummary = sanitizePlainPhoneText(
            `Send email to ${pending.toEmail} for ${job.title} at ${job.company} (Subject: ${pending.subject})?`,
          );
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
            ttlSeconds: 900,
            codeFormat: 'short_numeric',
          });

          const verbatimOutbound = `${renderedSummary} Reply YES ${issued.code} within 15 minutes.`;
          ctx.repos.agent.enqueueNotification({
            eventType: 'approval_needed',
            dedupeKey: `approval_needed:outreach:${pending.id}:${issued.actionHash}`,
            verbatimText: verbatimOutbound,
            metadata: {
              approvalId: issued.approval.id,
              kind: 'outreach',
              outreachId: pending.id,
              confirmCode: true,
            },
          });

          await auditAgentCall(ctx, req, 'agent_tool.prepare_outreach_email', pending.id, {
            approvalId: issued.approval.id,
          });

          return {
            shortRef: formatShortJobRef(job.id),
            toEmail: pending.toEmail,
            subject: pending.subject,
            attachments,
            validationStatus: pending.validationStatus,
            renderedSummary,
            expiresInMinutes: 15,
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
