import { Router } from 'express';
import { z } from 'zod';
import { encodeVector } from '@jobpilot/rag';
import type { AgentTokenScope, Job, JobScore, OutreachTone } from '@jobpilot/shared';
import {
  AGENT_MEMORY_KINDS,
  AGENT_TOKEN_SCOPES,
  ConflictError,
  NotFoundError,
  PolicyViolationError,
  SCHEDULED_TASK_KINDS,
  STANDING_HARD_CAPS,
  ValidationError,
  VoiceFallbackPool,
  agentMemoryInputSchema,
  agentTaskBudgetSchema,
  agentTaskKindSchema,
  agentTaskStatusSchema,
  agentTaskUsageSchema,
  applicationStatusSchema,
  TAKEOVER_REASONS,
  TAKEOVER_STATUSES,
  candidateProfileInsightSchema,
  collectGroundingFromBackendPayloads,
  compactJobSummarySchema,
  composeAssistantMessage,
  formatFriendlyPostedDate,
  jobQuerySchema,
  renderJobDetailCard,
  resolveMatchingThresholds,
  sanitizePlainPhoneText,
  formatPermissionModeLabel,
  permissionCapabilitySchema,
  proposalActionKindSchema,
  shownListItemSchema,
  standingActionScopeSchema,
  type VoiceSlot,
} from '@jobpilot/shared';
import { wrapUntrustedData } from '@jobpilot/core';
import { stableJsonHash } from '@jobpilot/db';
import { GuardedBrowserToolbox } from '@jobpilot/apply';
import { readVerificationCodeFromGmail } from '@jobpilot/mail';
import { retrieveCandidateJobs } from '@jobpilot/matching';
import { buildIntelligentCandidateProfile } from '@jobpilot/rag';
import { isBareAffirmative, isPurePraiseOrSmallTalk } from '../conversation-flow.js';
import { answerJobOrCompanyQuestion, applyProposalEdit } from '../edit-and-qa.js';
import {
  agentApiRateLimiter,
  createRequireAgentAuth,
  createRequireHumanDecisionAuth,
  provisionHumanDecisionCredential,
  requireAgentScope,
  type AgentAuthenticatedRequest,
} from '../agent-auth.js';
import {
  applySearchProfilePatch,
  classifySearchProfilePatchRisk,
  computeOnboardingStatus,
  createLearningProposal,
  decideLearningProposal,
  getSearchProfileUndoStack,
  listLearningProposals,
  undoSearchProfilePatch,
} from '../search-profile-learning.js';
import { parseAndStoreResumeBuffer } from './resumes-facts.js';
import { buildAndPersistRunDigest } from '../digest-service.js';
import { classifyUserMessageIntents, resolveProposalReferences } from '../conversation-flow.js';
import { clampHoldSeconds, executeApplyWithHoldWindow, getActiveHolds } from '../apply-hold.js';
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

  // Append-only verified inbound message log endpoint (REJECTS agent tokens with 403).
  // Only the gateway holding JOBPILOT_HUMAN_APPROVAL_TOKEN may record signature-verified
  // webhook messages from the allow-listed sender as potential approval evidence.
  router.post(
    '/evidence/record',
    createRequireHumanDecisionAuth(ctx.repos.settings, ctx.repos.agent),
    (req, res) => {
      const body = parseBody(
        z.object({
          messageId: z.string().min(1).max(200),
          threadKey: z.string().min(1).max(200).default('imessage:primary'),
          sender: z.string().min(1).max(100),
          channel: z.string().min(1).max(40).default('imessage'),
          text: z.string().min(1).max(4000),
          webhookVerified: z.boolean(),
          allowlistedSender: z.boolean(),
          receivedAt: z.string().optional(),
        }),
        req.body ?? {},
      );
      if (!body.webhookVerified || !body.allowlistedSender) {
        throw new PolicyViolationError(
          'Only signature-verified webhook messages from allow-listed senders can be recorded as evidence.',
          { reason: 'unverified_or_unlisted' },
        );
      }
      const evidence = ctx.repos.conversation.recordInboundEvidence({
        id: body.messageId,
        threadKey: body.threadKey,
        sender: body.sender,
        channel: body.channel,
        text: body.text,
        webhookVerified: true,
        allowlistedSender: true,
        sourceKind: 'webhook',
        receivedAt: body.receivedAt,
      });
      res.status(201).json({ recorded: true, evidenceId: evidence.id });
    },
  );

  // Separate human-decision endpoint for relaying a one-time verification/OTP code or RETRY LOGIN
  // directly to the waiting login worker (REJECTS agent tokens with 403; NEVER stores/logs the code).
  router.post(
    '/otp-submit',
    createRequireHumanDecisionAuth(ctx.repos.settings, ctx.repos.agent),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          takeoverId: z.string().min(4).max(64).optional(),
          action: z.enum(['submit_code', 'retry_login']).default('submit_code'),
          code: z.string().min(4).max(16).optional(),
          providerHint: z.string().max(64).optional(),
          sender: z.string().optional(),
          channel: z.string().optional(),
        }),
        req.body ?? {},
      );

      const isVerificationReason = (reason: string) =>
        reason === 'otp' || reason === 'mfa' || reason === 'google_approval';

      let targetTakeover = body.takeoverId
        ? ctx.takeoverManager.getTakeover(body.takeoverId)
        : null;
      if (!targetTakeover) {
        const active = [
          ...ctx.takeoverManager.listTakeovers('waiting_for_human'),
          ...ctx.takeoverManager.listTakeovers('human_in_control'),
        ].filter((t) => isVerificationReason(t.reason));
        targetTakeover =
          (body.providerHint
            ? active.find((t) => t.provider.toLowerCase() === body.providerHint!.toLowerCase())
            : undefined) ??
          active[0] ??
          null;

        if (!targetTakeover && body.action === 'retry_login') {
          const paused = ctx.takeoverManager
            .listTakeovers('failed')
            .filter((t) => isVerificationReason(t.reason));
          targetTakeover =
            (body.providerHint
              ? paused.find((t) => t.provider.toLowerCase() === body.providerHint!.toLowerCase())
              : undefined) ??
            paused[0] ??
            null;
        }
      }

      if (!targetTakeover) {
        throw new NotFoundError('No active verification or login challenge is waiting right now.');
      }

      if (body.action === 'retry_login') {
        const loginRes = await ctx.credentialBroker.login({
          userId: 'owner',
          siteOrUrl: targetTakeover.provider,
          targetUrl: targetTakeover.targetUrl,
          headless: true,
        });

        if (loginRes.outcome === 'login_successful') {
          if (
            targetTakeover.status === 'waiting_for_human' ||
            targetTakeover.status === 'human_in_control'
          ) {
            await ctx.takeoverManager.completeTakeover(
              targetTakeover.id,
              'completed',
              'Completed after retry login',
            );
          } else {
            await ctx.connectionManager
              .markConnected(loginRes.siteKey, { connectionType: 'browser_session' })
              .catch(() => undefined);
          }
          res.json({
            ok: true,
            action: 'retry_login',
            status: 'login_successful',
            replyText: sanitizePlainPhoneText(`Signed in to ${loginRes.siteKey}.`),
          });
          return;
        }

        if (loginRes.outcome === 'additional_verification_required') {
          const nextTakeover = await ctx.takeoverManager.requestTakeover({
            provider: loginRes.siteKey,
            reason: loginRes.verificationKind ?? 'google_approval',
            targetUrl: targetTakeover.targetUrl,
            taskId: targetTakeover.taskId,
            detail: loginRes.message,
            promptNumber: loginRes.promptNumber ?? null,
          });
          const replyText =
            loginRes.verificationKind === 'google_approval' && loginRes.promptNumber
              ? `Google asked to verify sign-in for ${loginRes.siteKey}: tap ${loginRes.promptNumber} on your phone now.`
              : loginRes.message;
          res.json({
            ok: true,
            action: 'retry_login',
            status: 'additional_verification_required',
            takeoverId: nextTakeover.id,
            promptNumber: loginRes.promptNumber ?? null,
            replyText: sanitizePlainPhoneText(replyText),
          });
          return;
        }

        res.json({
          ok: false,
          action: 'retry_login',
          status: loginRes.outcome,
          replyText: sanitizePlainPhoneText(loginRes.message),
        });
        return;
      }

      const cleanCode = body.code?.trim() ?? '';
      if (!cleanCode) {
        throw new ValidationError('Verification code is required.');
      }

      const verifyRes = await ctx.credentialBroker.submitVerificationCode({
        userId: 'owner',
        siteOrUrl: targetTakeover.provider,
        targetUrl: targetTakeover.targetUrl,
        headless: true,
        otpCode: cleanCode,
      });

      if (verifyRes.outcome === 'login_successful') {
        const done = await ctx.takeoverManager.completeTakeover(
          targetTakeover.id,
          'completed',
          'Verified via one-time verification code',
        );
        await ctx.auditLogger.log({
          actor: 'user',
          action: 'human_confirm.otp_verified',
          target: targetTakeover.id,
          payload: {
            provider: targetTakeover.provider,
            channel: body.channel ?? 'imessage',
            resumedTaskIds: done.resumedTaskIds,
          },
        });
        res.json({
          ok: true,
          action: 'submit_code',
          status: 'login_successful',
          resumedTaskIds: done.resumedTaskIds,
          replyText: sanitizePlainPhoneText(verifyRes.message),
        });
        return;
      }

      if (verifyRes.promptNumber) {
        ctx.takeoverManager.setPromptNumber(targetTakeover.id, verifyRes.promptNumber);
      }

      res.json({
        ok: false,
        action: 'submit_code',
        status: verifyRes.outcome,
        takeoverId: targetTakeover.id,
        replyText: sanitizePlainPhoneText(verifyRes.message),
      });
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
    const profile = ctx.repos.profile.getProfile();
    const { applyThreshold, reviewThreshold } = resolveMatchingThresholds(profile?.preferences);
    const decisionBand =
      score?.subScores?.decision ??
      (score === null
        ? null
        : score.score >= applyThreshold
          ? 'apply'
          : score.score >= reviewThreshold
            ? 'review'
            : 'reject');
    const matchedRequirements = (score?.requirementTable ?? [])
      .filter((r) => r.status === 'matched')
      .map((r) => r.requirement);
    const missingRequirements = (score?.requirementTable ?? [])
      .filter((r) => r.status === 'missing')
      .map((r) => r.requirement);
    await auditAgentCall(ctx, req, 'agent_tool.explain_job_match', job.id);
    res.json({
      shortRef: formatShortJobRef(job.id),
      jobId: job.id,
      title: job.title,
      company: job.company,
      status: job.status,
      score: score?.score ?? null,
      decisionBand,
      thresholds: { applyThreshold, reviewThreshold },
      matchedRequirements: matchedRequirements.slice(0, 10),
      missingRequirements: missingRequirements.slice(0, 10),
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

  router.get('/connections', async (req: AgentAuthenticatedRequest, res) => {
    const connections = await ctx.connectionManager.listConnections();
    await auditAgentCall(ctx, req, 'agent_tool.list_connections', 'connections', {
      count: connections.length,
    });
    res.json({ connections });
  });

  router.post('/connections/:provider/check', async (req: AgentAuthenticatedRequest, res) => {
    const provider = String(req.params.provider);
    const connection = await ctx.connectionManager.checkStatus(provider);
    await auditAgentCall(ctx, req, 'agent_tool.check_connection', provider, {
      status: connection.status,
    });
    res.json({ connection });
  });

  router.post(
    '/connections/:provider/connect',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const provider = String(req.params.provider);
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          resumeTaskId: z.string().min(4).optional(),
          redirectUri: z.string().url().optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, { ...body, provider });
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'connection.start',
        { provider, resumeTaskId: body.resumeTaskId ?? null },
        async () => {
          const started = await ctx.connectionManager.startConnect(provider, {
            resumeTaskId: body.resumeTaskId,
            redirectUri: body.redirectUri,
          });
          if (started.authUrl && started.record.status === 'pending') {
            ctx.connectionManager.watchUntilConnected(provider, body.resumeTaskId ?? '', {
              intervalMs: 4_000,
              maxChecks: 75,
            });
          }
          await auditAgentCall(ctx, req, 'agent_tool.start_connect', provider, {
            status: started.record.status,
            resumeTaskId: body.resumeTaskId ?? null,
          });
          return started;
        },
      );
      res.json({ ...result, replayed });
    },
  );

  // Zero-exposure credential metadata check & Playwright login broker routes (NEVER returns secrets)
  router.get('/credentials/check', async (req: AgentAuthenticatedRequest, res) => {
    const site = typeof req.query.site === 'string' ? req.query.site.trim() : '';
    if (!site) {
      throw new ValidationError('Query parameter "site" is required');
    }
    const summary = ctx.credentialBroker.checkCredentials('owner', site);
    await auditAgentCall(ctx, req, 'agent_tool.check_site_credentials', site, {
      hasCredentials: Boolean(summary),
    });
    if (!summary) {
      const normalized = site.toLowerCase();
      const portalKey = normalized.includes('linkedin')
        ? 'linkedin'
        : normalized.includes('naukri')
          ? 'naukri'
          : normalized.includes('cutshort') || normalized.includes('cuttshort')
            ? 'cuttshort'
            : normalized.includes('instahyre')
              ? 'instahyre'
              : normalized.includes('wellfound')
                ? 'wellfound'
                : null;
      const conn = portalKey
        ? await ctx.connectionManager.checkStatus(portalKey).catch(() => null)
        : null;
      const googleSaved = Boolean(ctx.repos.credentials.getGoogleAccountSummary('owner')?.saved);
      if (conn?.status === 'connected') {
        res.json({
          hasCredentials: false,
          hasActiveSession: true,
          connected: true,
          siteKey: conn.provider,
          hasGoogleAccount: googleSaved,
          message: `Active ${conn.provider} browser session is ALREADY connected in JobPilot Chrome profile (${conn.accountLabel ?? 'browser_profile'}). No password entry needed.`,
        });
        return;
      }
      res.json({
        hasCredentials: false,
        hasActiveSession: false,
        connected: false,
        hasGoogleAccount: googleSaved,
        site,
        message: googleSaved
          ? `No separate site password saved for "${site}", but your global Google account IS saved for Sign in with Google (or use Open Browser for Login in Settings -> Portal Login & Session Control).`
          : `No saved credentials or active browser session found for "${site}". Add your Google login in Settings -> Google account or use Open Browser for Login (NEVER paste passwords in chat).`,
      });
      return;
    }
    res.json({
      hasCredentials: true,
      siteKey: summary.siteKey,
      label: summary.label,
      domain: summary.domain,
      authType: summary.authType,
      hasPassword: summary.hasPassword,
      hasActiveSession: summary.hasActiveSession,
      sessionExpiresAt: summary.sessionExpiresAt,
      lastLoginStatus: summary.lastLoginStatus,
      message: `Saved ${summary.authType} credentials exist for ${summary.label} (${summary.domain}).`,
    });
  });

  router.post(
    '/credentials/login',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          siteOrUrl: z.string().min(1).max(400),
          targetUrl: z.string().url().optional(),
          taskId: z.string().min(4).optional(),
          headless: z.boolean().optional(),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'credential_login',
        { siteOrUrl: body.siteOrUrl, targetUrl: body.targetUrl ?? null },
        async () => {
          const loginRes = await ctx.credentialBroker.login({
            userId: 'owner',
            siteOrUrl: body.siteOrUrl,
            targetUrl: body.targetUrl,
            headless: body.headless ?? true,
          });

          if (loginRes.outcome === 'additional_verification_required') {
            const cred = ctx.credentialBroker.checkCredentials('owner', body.siteOrUrl);
            const targetLoginUrl =
              body.targetUrl ?? cred?.loginUrl ?? `https://${loginRes.domain || body.siteOrUrl}`;
            const takeover = await ctx.takeoverManager.requestTakeover({
              provider: loginRes.siteKey,
              reason: loginRes.verificationKind ?? 'otp',
              targetUrl: targetLoginUrl,
              taskId: body.taskId ?? null,
              detail: loginRes.message,
              promptNumber: loginRes.promptNumber ?? null,
            });
            loginRes.takeoverId = takeover.id;

            // Narrow Gmail verification check: only when an OTP takeover is open, only from expectedDomain
            if (
              (loginRes.verificationKind === 'otp' || loginRes.verificationKind === 'mfa') &&
              loginRes.domain
            ) {
              const lookup = await readVerificationCodeFromGmail(ctx.gmailClient, {
                activeTakeoverId: takeover.id,
                isTakeoverActive: (id) => {
                  const tk = ctx.takeoverManager.getTakeover(id);
                  return Boolean(
                    tk && (tk.status === 'waiting_for_human' || tk.status === 'human_in_control'),
                  );
                },
                expectedDomain: loginRes.domain,
                maxAgeMinutes: 10,
              });
              if (lookup.found && lookup.code) {
                const autoVerify = await ctx.credentialBroker.submitVerificationCode({
                  userId: 'owner',
                  siteOrUrl: loginRes.siteKey,
                  targetUrl: targetLoginUrl,
                  headless: body.headless ?? true,
                  otpCode: lookup.code,
                });
                if (autoVerify.outcome === 'login_successful') {
                  await ctx.takeoverManager.completeTakeover(
                    takeover.id,
                    'completed',
                    'Verified automatically using narrow Gmail code lookup',
                  );
                  await auditAgentCall(
                    ctx,
                    req,
                    'credential_login.gmail_otp_auto_verified',
                    loginRes.siteKey,
                    {
                      senderDomain: lookup.senderDomain,
                    },
                  );
                  return autoVerify;
                }
              }
            }
          } else if (loginRes.outcome === 'login_successful') {
            await ctx.connectionManager
              .markConnected(loginRes.siteKey, { connectionType: 'browser_session' })
              .catch(() => undefined);
          }

          await auditAgentCall(ctx, req, 'agent_tool.login_website', loginRes.siteKey, {
            outcome: loginRes.outcome,
            takeoverId: loginRes.takeoverId ?? null,
          });
          return loginRes;
        },
      );
      res.json({ ...result, replayed });
    },
  );

  router.post(
    '/credentials/forget-google',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.headers['x-untrusted-trigger'] === 'true') {
        throw new PolicyViolationError(
          'Untrusted external content cannot remove stored credentials.',
        );
      }
      const body = parseBody(
        z.object({ idempotencyKey: z.string().min(4).optional() }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'credential.forget_google',
        {},
        async () => {
          const removed = ctx.repos.credentials.removeGoogleAccount('owner');
          await ctx.auditLogger.log({
            actor: 'user',
            action: 'credential.google_removed',
            target: 'google_account',
            payload: { removed, via: 'agent_command' },
          });
          return {
            removed,
            replyText: removed
              ? 'Removed your stored Google email and password from JobPilot vault.'
              : 'No saved Google password was stored.',
          };
        },
      );
      res.json({ ...result, replayed });
    },
  );

  router.post('/browser/inspect', async (req: AgentAuthenticatedRequest, res) => {
    const body = parseBody(
      z.object({
        url: z.string().url(),
        siteId: z.string().min(1).max(40).optional(),
        allowedHosts: z.array(z.string().min(1)).optional(),
      }),
      req.body ?? {},
    );
    const toolbox = new GuardedBrowserToolbox({
      browserManager: ctx.browserManager,
      policyGuard: ctx.policyGuard,
      siteId: body.siteId,
      allowedHosts: body.allowedHosts,
    });
    const snapshot = await toolbox.inspectPage(body.url, { headless: true });
    await auditAgentCall(ctx, req, 'agent_tool.browser_inspect', body.url, {
      elementsCount: snapshot.elements.length,
      securityWall: snapshot.securityWall.kind,
    });
    res.json({ snapshot });
  });

  router.get('/otp-pending', async (req: AgentAuthenticatedRequest, res) => {
    const active = [
      ...ctx.takeoverManager.listTakeovers('waiting_for_human'),
      ...ctx.takeoverManager.listTakeovers('human_in_control'),
    ].filter((t) => t.reason === 'otp' || t.reason === 'mfa' || t.reason === 'google_approval');
    const first = active[0] ?? null;
    await auditAgentCall(ctx, req, 'agent_tool.check_otp_pending', 'takeovers', {
      pending: Boolean(first),
    });
    if (!first) {
      res.json({ pending: false });
      return;
    }
    res.json({
      pending: true,
      takeoverId: first.id,
      provider: first.provider,
      reason: first.reason,
      promptNumber: ctx.takeoverManager.getPromptNumber(first.id),
      targetUrl: first.targetUrl,
    });
  });

  router.get('/takeovers', async (req: AgentAuthenticatedRequest, res) => {
    const rawStatus = typeof req.query.status === 'string' ? req.query.status : undefined;
    const status = rawStatus
      ? parseQuery(z.object({ status: z.enum(TAKEOVER_STATUSES) }), { status: rawStatus }).status
      : undefined;
    const takeovers = ctx.takeoverManager.listTakeovers(status);
    await auditAgentCall(ctx, req, 'agent_tool.list_takeovers', 'takeovers', {
      count: takeovers.length,
    });
    res.json({ takeovers });
  });

  router.post(
    '/takeovers',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          provider: z.string().min(1).max(60),
          reason: z.enum(TAKEOVER_REASONS),
          targetUrl: z.string().url(),
          taskId: z.string().min(4).optional(),
          jobId: z.string().min(1).optional(),
          detail: z.string().max(1000).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'takeover.request',
        { provider: body.provider, reason: body.reason, taskId: body.taskId ?? null },
        async () => {
          const session = await ctx.takeoverManager.requestTakeover(body);
          return { session };
        },
      );
      res.status(replayed ? 200 : 201).json({ ...result, replayed });
    },
  );

  router.get('/memory', async (req: AgentAuthenticatedRequest, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const kind =
      typeof req.query.kind === 'string' &&
      (AGENT_MEMORY_KINDS as readonly string[]).includes(req.query.kind)
        ? (req.query.kind as (typeof AGENT_MEMORY_KINDS)[number])
        : undefined;
    const maxChars = Math.max(400, Math.min(4000, Number(req.query.maxChars ?? 2400) || 2400));
    const items = query
      ? ctx.repos.agent.searchMemory(query, kind ? [kind] : undefined, 20)
      : ctx.repos.agent.listMemory(kind, 20);
    const digest = ctx.repos.agent.buildMemoryDigest(maxChars);
    await auditAgentCall(ctx, req, 'agent_tool.read_memory', 'agent_memory', {
      count: items.length,
    });
    res.json({ items, digest });
  });

  router.post(
    '/memory',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        agentMemoryInputSchema.extend({
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const untrustedTrigger = req.headers['x-untrusted-trigger'] === 'true';
      const entry = ctx.repos.agent.remember({
        kind: body.kind,
        memoryKey: body.memoryKey,
        summary: body.summary,
        source: untrustedTrigger ? 'untrusted_external' : body.source,
        untrusted: untrustedTrigger || body.untrusted,
      });
      await auditAgentCall(
        ctx,
        req,
        'agent_tool.write_memory',
        `${entry.kind}:${entry.memoryKey}`,
        {
          source: entry.source,
          untrusted: entry.untrusted,
        },
      );
      res.status(201).json({ entry });
    },
  );

  router.get('/schedules', async (req: AgentAuthenticatedRequest, res) => {
    const schedules = ctx.repos.agent.listSchedules();
    await auditAgentCall(ctx, req, 'agent_tool.list_schedules', 'schedules', {
      count: schedules.length,
    });
    res.json({ schedules });
  });

  router.post(
    '/schedules',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          name: z.string().min(1).max(160),
          kind: z.enum(SCHEDULED_TASK_KINDS).default('reminder'),
          prompt: z.string().min(1).max(2000),
          cron: z.string().min(5).max(100).optional(),
          tz: z.string().min(1).max(80).default('Asia/Kolkata'),
          atIso: z.string().min(10).max(80).optional(),
          quietStartHour: z.number().int().min(0).max(23).optional(),
          quietEndHour: z.number().int().min(0).max(23).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'schedule.create',
        { name: body.name, cron: body.cron ?? null, atIso: body.atIso ?? null },
        async () => {
          const schedule = ctx.proactiveScheduler.scheduleTask(body);
          await auditAgentCall(ctx, req, 'agent_tool.create_schedule', schedule.id, {
            kind: schedule.kind,
            tz: schedule.tz,
          });
          return { schedule };
        },
      );
      res.status(replayed ? 200 : 201).json({ ...result, replayed });
    },
  );

  router.delete(
    '/schedules/:id',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const id = String(req.params.id);
      const deleted = ctx.repos.agent.deleteSchedule(id);
      if (!deleted) throw new NotFoundError('Scheduled task not found');
      await auditAgentCall(ctx, req, 'agent_tool.delete_schedule', id);
      res.json({ deleted: true, id });
    },
  );

  router.get('/tasks/resumable', async (req: AgentAuthenticatedRequest, res) => {
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 25;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 25;
    const tasks = ctx.repos.agent.listResumableTasks(limit);
    await auditAgentCall(ctx, req, 'agent_tool.list_resumable_tasks', 'tasks', {
      count: tasks.length,
    });
    res.json({ tasks });
  });

  router.get('/tasks/:taskId', async (req: AgentAuthenticatedRequest, res) => {
    const taskId = String(req.params.taskId);
    const task = ctx.repos.agent.getTask(taskId) ?? ctx.repos.agent.getTaskByRunId(taskId);
    if (!task) throw new NotFoundError('Agent task not found');
    await auditAgentCall(ctx, req, 'agent_tool.get_task_status', task.id);
    res.json({ task });
  });

  router.post('/tasks', requireAgentScope('write'), async (req: AgentAuthenticatedRequest, res) => {
    const body = parseBody(
      z.object({
        idempotencyKey: z.string().min(4).optional(),
        kind: agentTaskKindSchema.default('goal'),
        goalText: z.string().min(1).max(2000).optional(),
        conversationKey: z.string().min(1).max(200).optional(),
        budget: agentTaskBudgetSchema.optional(),
        progress: z.record(z.unknown()).optional(),
        cursor: z.record(z.unknown()).optional(),
      }),
      req.body ?? {},
    );
    const key = extractIdempotencyKey(req, body);
    const { result, replayed } = await runIdempotent(
      ctx,
      key,
      'task.create',
      {
        kind: body.kind,
        goalText: body.goalText ?? null,
        conversationKey: body.conversationKey ?? null,
        budget: body.budget ?? null,
      },
      async () => {
        const task = ctx.repos.agent.createTask({
          kind: body.kind,
          status: 'running',
          idempotencyKey: key,
          goalText: body.goalText ?? null,
          conversationKey: body.conversationKey ?? null,
          budget: body.budget ?? null,
          progress: body.progress ?? {},
          cursor: body.cursor ?? null,
        });
        await auditAgentCall(ctx, req, 'agent_tool.create_task', task.id, { kind: body.kind });
        return { task };
      },
    );
    res.status(replayed ? 200 : 201).json({ ...result, replayed });
  });

  router.post(
    '/tasks/:taskId/checkpoint',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const taskId = String(req.params.taskId);
      const body = parseBody(
        z.object({
          stepIndex: z.number().int().min(0).optional(),
          cursor: z.record(z.unknown()).nullable().optional(),
          blockedReason: z.string().max(1000).nullable().optional(),
          status: agentTaskStatusSchema.optional(),
          progress: z.record(z.unknown()).optional(),
          usageDelta: agentTaskUsageSchema.partial().optional(),
        }),
        req.body ?? {},
      );
      const updated = ctx.repos.agent.checkpointTask(taskId, body);
      if (!updated) throw new NotFoundError('Agent task not found');
      await auditAgentCall(ctx, req, 'agent_tool.checkpoint_task', updated.id, {
        stepIndex: updated.stepIndex,
        status: updated.status,
      });
      res.json({ task: updated });
    },
  );

  router.post(
    '/tasks/:taskId/resume',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const taskId = String(req.params.taskId);
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          nextStatus: z.enum(['queued', 'running']).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, { ...body, taskId });
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'task.resume',
        { taskId, nextStatus: body.nextStatus ?? 'running' },
        async () => {
          const existing = ctx.repos.agent.getTask(taskId);
          if (!existing) throw new NotFoundError('Agent task not found');
          if (
            existing.status === 'completed' ||
            existing.status === 'cancelled' ||
            existing.status === 'failed'
          ) {
            throw new ConflictError(`Cannot resume task in terminal status "${existing.status}"`);
          }
          const resumed = ctx.repos.agent.resumeTask(taskId, body.nextStatus ?? 'running');
          await auditAgentCall(ctx, req, 'agent_tool.resume_task', taskId, {
            resumes: resumed?.usage?.resumes ?? 1,
          });
          return { task: resumed };
        },
      );
      res.json({ ...result, replayed });
    },
  );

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

  router.post('/research', async (req: AgentAuthenticatedRequest, res) => {
    const body = parseBody(
      z.object({
        objective: z.string().min(2).max(500),
        company: z.string().max(120).optional(),
        seedUrls: z.array(z.string().url()).max(4).optional(),
        maxPages: z.number().int().min(1).max(4).optional(),
      }),
      req.body ?? {},
    );
    const result = await ctx.hybridSearch.deepResearchTopic(body);
    await auditAgentCall(ctx, req, 'agent_tool.research_topic', body.objective.slice(0, 80), {
      pagesFetched: result.pagesFetched.length,
      detectedAts: result.detectedAts?.provider ?? null,
    });
    res.json(result);
  });

  router.get('/inbox/triage', async (req: AgentAuthenticatedRequest, res) => {
    const limit = Math.max(1, Math.min(50, Number(req.query.limit ?? 20) || 20));
    const triage = await ctx.inboxTriage.triageInbox({ limit });
    await auditAgentCall(ctx, req, 'agent_tool.inbox_triage', 'gmail', {
      scannedCount: triage.scannedCount,
      interviews: triage.counts.interview,
      assessments: triage.counts.assessment,
    });
    res.json(triage);
  });

  router.get('/calendar/events', async (req: AgentAuthenticatedRequest, res) => {
    const timeMinIso = typeof req.query.timeMin === 'string' ? req.query.timeMin : undefined;
    const timeMaxIso = typeof req.query.timeMax === 'string' ? req.query.timeMax : undefined;
    const events = await ctx.calendarClient.listEvents({ timeMinIso, timeMaxIso });
    await auditAgentCall(ctx, req, 'agent_tool.list_calendar_events', 'calendar', {
      count: events.length,
    });
    res.json({ events });
  });

  router.post(
    '/calendar/events',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          idempotencyKey: z.string().min(4).optional(),
          summary: z.string().min(1).max(200),
          description: z.string().max(1000).optional(),
          startIso: z.string().min(10),
          endIso: z.string().min(10),
          timeZone: z.string().default('Asia/Kolkata'),
          attendees: z.array(z.string().email()).max(10).optional(),
        }),
        req.body ?? {},
      );
      const profile = ctx.repos.profile.getProfile();
      const trustProfile = profile?.preferences.trustProfile ?? 'guarded';
      const hasExternal = Boolean(body.attendees && body.attendees.length > 0);
      const untrustedTrigger = req.headers['x-untrusted-trigger'] === 'true';
      const policy = ctx.policyGuard.evaluateTrustAction(
        trustProfile,
        hasExternal ? 'calendar_external_invite' : 'calendar_write',
        { untrustedTrigger },
      );

      if (policy.decision !== 'auto') {
        throw new PolicyViolationError(policy.reason, { decision: policy.decision, trustProfile });
      }

      const key = extractIdempotencyKey(req, body);
      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'calendar.create',
        { summary: body.summary, startIso: body.startIso, endIso: body.endIso },
        async () => {
          const event = await ctx.calendarClient.createEvent({
            ...body,
            policyAllowed: true,
            policyReason: policy.reason,
          });
          await auditAgentCall(ctx, req, 'agent_tool.create_calendar_event', event.id, {
            startIso: event.startIso,
            trustProfile,
          });
          return { event };
        },
      );
      res.status(replayed ? 200 : 201).json({ ...result, replayed });
    },
  );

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
            const activeTasks = ctx.repos.agent.listResumableTasks(10);
            const activeTask =
              activeTasks.find((t) => t.runId === existingRun || t.kind === 'scraping') ?? null;
            return {
              task: activeTask,
              alreadyRunning: true,
              message:
                "A job search run is already in progress. I'll send the summary as soon as it finishes.",
            };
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

  router.get('/permissions', async (req: AgentAuthenticatedRequest, res) => {
    const state = ctx.repos.permissions.getActiveGrant();
    const rules = ctx.repos.permissions.listRules();
    const label = formatPermissionModeLabel(state.effectiveGrant);
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const appliedToday = ctx.repos.applications.countSince(dayStart.toISOString());
    await auditAgentCall(ctx, req, 'agent_tool.get_permission_status', 'permissions', {
      mode: state.effectiveGrant.mode,
      paused: state.effectiveGrant.paused,
    });
    res.json({
      grant: state.effectiveGrant,
      modeLabel: label,
      appliedToday,
      remainingDailyCap: Math.max(0, state.effectiveGrant.dailyApplicationCap - appliedToday),
      proposedRules: rules.filter((r) => r.status === 'proposed'),
      acceptedRules: rules.filter((r) => r.status === 'accepted'),
      replyText: sanitizePlainPhoneText(`Mode: ${label}.`),
    });
  });

  router.post(
    '/jobs/:ref/skip',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          undo: z.boolean().default(false),
          reasonTag: z.string().max(80).optional(),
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
      const latestScore = ctx.repos.jobs.getLatestScore(job.id);
      ctx.repos.permissions.recordDecision({
        jobId: job.id,
        kind: 'agent_skip',
        outcome: 'skipped',
        reasonTag: body.reasonTag ?? null,
        roleFamily: latestScore?.requirements?.roleFamily ?? 'unknown',
        seniority: latestScore?.requirements?.seniority ?? 'unknown',
        score: latestScore?.score ?? null,
        source: job.source,
        remote: job.remote,
      });
      await auditAgentCall(ctx, req, 'agent_tool.skip_job', job.id, {
        previousStatus: job.status,
        reasonTag: body.reasonTag ?? null,
      });
      res.json({
        skipped: true,
        itemNumber,
        previousStatus: job.status,
        reasonTag: body.reasonTag ?? null,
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

  // -------------------- SEARCH PROFILE, ONBOARDING & INBOUND RESUME (F9 & F10) --------------------

  router.get(
    '/onboarding/status',
    requireAgentScope('read'),
    async (req: AgentAuthenticatedRequest, res) => {
      const status = computeOnboardingStatus(ctx);
      await auditAgentCall(ctx, req, 'agent_tool.onboarding_status', 'profile', {
        readyCount: status.readyCount,
      });
      res.json(status);
    },
  );

  router.get(
    '/search-profile',
    requireAgentScope('read'),
    async (req: AgentAuthenticatedRequest, res) => {
      const profile = ctx.repos.profile.getProfile();
      const proposals = listLearningProposals(ctx);
      const undoCount = getSearchProfileUndoStack(ctx).length;
      await auditAgentCall(ctx, req, 'agent_tool.get_search_profile', 'profile');
      res.json({
        profile: profile
          ? {
              fullName: profile.fullName,
              email: profile.email,
              location: profile.location,
              preferences: profile.preferences,
            }
          : null,
        undoAvailable: undoCount,
        pendingProposals: proposals.filter((p) => p.status === 'proposed').slice(0, 10),
      });
    },
  );

  router.post(
    '/search-profile/update',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Search Profile settings cannot be changed from untrusted content.',
        );
      }
      const patch = parseBody(
        z.object({
          targetRoles: z.array(z.string().min(1).max(120)).max(25).optional(),
          locations: z.array(z.string().min(1).max(120)).max(30).optional(),
          remotePreference: z.enum(['any', 'remote_only', 'hybrid', 'onsite']).optional(),
          seniority: z.array(z.string().min(1).max(80)).max(10).optional(),
          yearsOfExperience: z.number().min(0).max(50).nullable().optional(),
          maxYearsGap: z.number().min(0).max(10).optional(),
          countInternshipsAsExperience: z.boolean().optional(),
          countProjectsAsExperience: z.boolean().optional(),
          excludedTitleKeywords: z.array(z.string().min(1).max(80)).max(40).optional(),
          employmentTypes: z.array(z.string().min(1).max(40)).max(10).optional(),
          maxJobAgeDays: z.number().int().min(1).max(365).nullable().optional(),
          minSalary: z.number().int().nonnegative().nullable().optional(),
          salaryCurrency: z.string().min(1).max(12).optional(),
          dealBreakers: z.array(z.string().min(1).max(120)).max(25).optional(),
          blockedCompanies: z.array(z.string().min(1).max(120)).max(50).optional(),
          workAuthorization: z.string().max(120).optional(),
          scoreThreshold: z.number().int().min(0).max(100).optional(),
          reviewThreshold: z.number().int().min(0).max(100).optional(),
          borderlineBand: z.number().int().min(0).max(25).optional(),
          dailyProactiveCap: z.number().int().min(1).max(30).optional(),
          highRecallMode: z.boolean().optional(),
        }),
        req.body ?? {},
      );

      const risk = classifySearchProfilePatchRisk(patch);
      if (risk.risk === 'high') {
        const renderedSummary = [
          'Confirm high-impact Search Profile change:',
          ...risk.reasons,
          `Fields: ${Object.keys(patch).join(', ')}`,
        ].join('\n');
        const actionPayload = {
          kind: 'settings_change',
          subtype: 'search_profile_update',
          patch,
        };
        const approval = ctx.repos.approvals.create({
          jobId: null,
          kind: 'settings_change',
          targetId: 'search_profile_update',
          channel: 'agent',
          actionPayload,
          renderedSummary,
        });
        await auditAgentCall(ctx, req, 'agent_tool.stage_search_profile_update', approval.id, {
          reasons: risk.reasons,
        });
        res.json({
          status: 'pending_approval',
          approvalId: approval.id,
          confirmationPrompt: renderedSummary,
        });
        return;
      }

      const applied = applySearchProfilePatch(ctx, patch);
      await auditAgentCall(ctx, req, 'agent_tool.update_search_profile', 'profile', {
        changedFields: applied.changedFields,
      });
      res.json({
        status: 'applied',
        changedFields: applied.changedFields,
        preferences: applied.preferences,
        replyText: sanitizePlainPhoneText(
          `${applied.summaryText} Reply "undo profile change" to revert.`,
        ),
      });
    },
  );

  router.post(
    '/search-profile/undo',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError('Cannot undo Search Profile from untrusted content.');
      }
      const undone = undoSearchProfilePatch(ctx);
      if (undone.undone) {
        await auditAgentCall(ctx, req, 'agent_tool.undo_search_profile', 'profile', {
          remainingUndoCount: undone.remainingUndoCount,
        });
      }
      res.json({
        ...undone,
        replyText: sanitizePlainPhoneText(
          undone.undone
            ? 'Reverted your last Search Profile change.'
            : 'No recent Search Profile change left to undo.',
        ),
      });
    },
  );

  router.get(
    '/search-profile/proposals',
    requireAgentScope('read'),
    async (req: AgentAuthenticatedRequest, res) => {
      const proposals = listLearningProposals(ctx);
      await auditAgentCall(ctx, req, 'agent_tool.list_profile_proposals', 'profile');
      res.json({ proposals });
    },
  );

  router.post(
    '/search-profile/proposals',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Search Profile suggestions cannot be created from untrusted content.',
        );
      }
      const body = parseBody(
        z.object({
          field: z.enum([
            'targetRoles',
            'locations',
            'seniority',
            'dealBreakers',
            'blockedCompanies',
            'excludedTitleKeywords',
            'remotePreference',
            'yearsOfExperience',
            'maxYearsGap',
            'maxJobAgeDays',
            'scoreThreshold',
            'reviewThreshold',
            'minSalary',
          ]),
          action: z.enum(['add', 'remove', 'set']).default('add'),
          proposedValue: z.union([z.string().min(1).max(120), z.number()]),
          reason: z.string().min(3).max(240),
          source: z.enum(['chat', 'decision_pattern']).default('chat'),
        }),
        req.body ?? {},
      );
      const proposal = createLearningProposal(ctx, body);
      await auditAgentCall(ctx, req, 'agent_tool.propose_profile_learning', proposal.id, {
        field: proposal.field,
        proposedValue: proposal.proposedValue,
      });
      res.status(201).json({
        proposal,
        replyText: sanitizePlainPhoneText(
          `Suggestion saved (${proposal.reason}). Should I update ${proposal.field} (${proposal.action}: ${proposal.proposedValue})? Reply "accept" or check Profile -> What I've Learned.`,
        ),
      });
    },
  );

  router.post(
    '/search-profile/proposals/:id/decide',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Search Profile proposals cannot be decided from untrusted content.',
        );
      }
      const id = String(req.params.id);
      const body = parseBody(
        z.object({ decision: z.enum(['accepted', 'rejected']) }),
        req.body ?? {},
      );
      const outcome = decideLearningProposal(ctx, id, body.decision);
      if (!outcome.proposal) throw new NotFoundError('Learning proposal not found');
      await auditAgentCall(ctx, req, `agent_tool.profile_proposal_${body.decision}`, id, {
        field: outcome.proposal.field,
        proposedValue: outcome.proposal.proposedValue,
      });
      res.json({
        ...outcome,
        replyText: sanitizePlainPhoneText(
          body.decision === 'accepted'
            ? `Applied learned update: ${outcome.proposal.field} (${outcome.proposal.proposedValue}). Reply "undo profile change" to revert.`
            : `Dismissed suggestion for ${outcome.proposal.field}.`,
        ),
      });
    },
  );

  router.post(
    '/resumes/inbound',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError('Resumes cannot be uploaded from untrusted content.');
      }
      const body = parseBody(
        z.object({
          filename: z.string().min(1).max(180),
          contentType: z.string().max(160).optional(),
          roleTag: z.string().min(1).max(100).optional(),
          label: z.string().min(1).max(150).optional(),
          isDefault: z.boolean().optional(),
          dataBase64: z.string().min(8),
        }),
        req.body ?? {},
      );

      const buffer = Buffer.from(body.dataBase64, 'base64');
      const stored = await parseAndStoreResumeBuffer(ctx, {
        buffer,
        originalname: body.filename,
        roleTag: body.roleTag ?? 'general',
        label: body.label,
        isDefault: body.isDefault,
        confirmFactsImmediately: false,
        provenanceChannel: 'imessage',
      });

      const pendingIds = stored.createdFacts.map((f) => f.id);
      let confirmationPrompt = '';
      if (pendingIds.length > 0) {
        const sample = stored.createdFacts
          .slice(0, 3)
          .map((f) => `- ${f.text.slice(0, 90)}`)
          .join('\n');
        const renderedSummary = [
          `Parsed resume ${stored.resume.filename} (${pendingIds.length} facts found, role tag: ${stored.resume.roleTag}).`,
          sample,
        ].join('\n');
        const actionPayload = {
          kind: 'fact_confirm',
          pendingFactIds: pendingIds,
          resumeId: stored.resume.id,
        };
        const approval = ctx.repos.approvals.create({
          jobId: null,
          kind: 'fact_confirm',
          targetId: stored.resume.id,
          channel: 'imessage',
          actionPayload,
          renderedSummary,
        });
        confirmationPrompt = sanitizePlainPhoneText(
          `${renderedSummary} Let me know if these look right and I will confirm them.`,
        );
        void approval;
      } else {
        confirmationPrompt = sanitizePlainPhoneText(
          `Saved resume ${stored.resume.filename} (role tag: ${stored.resume.roleTag}). Reply "tag resume <role>" to assign a target role, or review it in Dashboard -> Profile.`,
        );
      }

      await auditAgentCall(ctx, req, 'agent_tool.inbound_resume_upload', stored.resume.id, {
        filename: stored.resume.filename,
        roleTag: stored.resume.roleTag,
        pendingFacts: pendingIds.length,
      });

      res.status(201).json({
        resume: stored.resume,
        factsExtracted: pendingIds.length,
        pendingConfirmation: pendingIds.length > 0,
        replyText: confirmationPrompt,
      });
    },
  );

  router.post(
    '/resumes/:id/role-tag',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError('Resume tags cannot be modified from untrusted content.');
      }
      const id = String(req.params.id);
      const body = parseBody(
        z.object({
          roleTag: z.string().min(1).max(100),
          isDefault: z.boolean().optional(),
        }),
        req.body ?? {},
      );
      const updated = ctx.repos.profile.updateResume(id, {
        roleTag: body.roleTag.trim(),
        ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
      });
      if (!updated) throw new NotFoundError('Resume not found');
      await auditAgentCall(ctx, req, 'agent_tool.tag_resume', id, {
        roleTag: updated.roleTag,
        isDefault: updated.isDefault,
      });
      res.json({
        resume: updated,
        replyText: sanitizePlainPhoneText(
          `Tagged resume "${updated.filename}" for "${updated.roleTag}".`,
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
      await auditAgentCall(ctx, req, 'agent_tool.tailor_documents', approval.id, {
        count: targets.length,
      });
      res.json({
        approvalId: approval.id,
        status: 'pending_approval',
        count: targets.length,
        renderedSummary,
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
          threadKey: z.string().min(1).default('imessage:primary'),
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
          const existingTailored = ctx.repos.jobs.getLatestTailoredDocument(job.id);
          const canReuseTailored =
            Boolean(existingTailored) &&
            !existingTailored!.isStale &&
            existingTailored!.resumeId === resume.id &&
            existingTailored!.status === 'ready' &&
            existingTailored!.validationStatus === 'passed';
          const tailored = canReuseTailored
            ? { document: existingTailored! }
            : await ctx.tailorService.tailorForJob({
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
          const renderedSummary = sanitizePlainPhoneText(
            `Submit to ${job.company} for ${job.title} with ${resume.label || resume.filename}?`,
          );
          const proposal = ctx.repos.conversation.createProposal({
            threadKey: body.threadKey,
            approvalId: approval.id,
            actionKind: 'apply',
            jobIds: [job.id],
            resumeId: resume.id,
            summary: renderedSummary,
            ttlHours: 24,
          });
          ctx.repos.conversation.upsertState(body.threadKey, {
            activeJobIds: [job.id],
            activeProposalIds: [proposal.id],
            lastAssistantTopic: 'proposal',
          });
          await auditAgentCall(ctx, req, 'agent_tool.prepare_application', job.id, {
            approvalId: approval.id,
            proposalId: proposal.id,
          });

          return {
            approvalId: approval.id,
            proposalId: proposal.id,
            itemNumber,
            shortRef: formatShortJobRef(job.id),
            tailoredDocumentId: tailored.document.id,
            status: 'pending_approval',
            renderedSummary,
            actionHash: approval.actionHash,
            nextStepHint:
              'Application prepared and staged as a proposal. Tell the user briefly what is ready (company, role, resume) and ask naturally if they want you to go ahead and submit it (e.g., reply yes or go ahead); stop calling additional tools.',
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

          await auditAgentCall(ctx, req, 'agent_tool.prepare_outreach_email', pending.id, {
            approvalId: approval.id,
          });

          return {
            approvalId: approval.id,
            shortRef: formatShortJobRef(job.id),
            toEmail: pending.toEmail,
            subject: pending.subject,
            attachments,
            validationStatus: pending.validationStatus,
            status: 'pending_approval',
            renderedSummary,
            actionHash: approval.actionHash,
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
        ? `Update resume metadata for ${body.resumeUpdate.resumeId} and save fact: ${body.text}`
        : `Save confirmed ${body.kind} fact: ${body.text}`;

      const approval = ctx.repos.approvals.create({
        jobId: null,
        kind: approvalKind,
        targetId: body.resumeUpdate?.resumeId ?? 'fact_store',
        channel: body.channel,
        actionPayload,
        renderedSummary,
      });

      await auditAgentCall(ctx, req, 'agent_tool.stage_fact', approval.id);
      res.json({
        approvalId: approval.id,
        kind: approvalKind,
        status: 'pending_approval',
        renderedSummary,
        actionHash: approval.actionHash,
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
          liveMode: z.boolean().optional(),
          dryRunDefault: z.boolean().optional(),
          autoApplyEnabled: z.boolean().optional(),
          autoApplyMinScore: z.number().int().min(0).max(100).optional(),
          dailyApplicationCap: z.number().int().min(1).max(50).optional(),
          applyHoldSeconds: z.number().int().min(0).max(60).optional(),
          linkedinEnabled: z.boolean().optional(),
          naukriEnabled: z.boolean().optional(),
          threadKey: z.string().min(1).default('imessage:primary'),
        }),
        req.body,
      );
      const renderedSummary = [
        'Proposed settings change:',
        ...(body.liveMode !== undefined ? [`liveMode -> ${String(body.liveMode)}`] : []),
        ...(body.dryRunDefault !== undefined
          ? [`dryRunDefault -> ${String(body.dryRunDefault)}`]
          : []),
        ...(body.autoApplyEnabled !== undefined
          ? [`autoApplyEnabled -> ${String(body.autoApplyEnabled)}`]
          : []),
        ...(body.autoApplyMinScore !== undefined
          ? [`autoApplyMinScore -> ${String(body.autoApplyMinScore)}`]
          : []),
        ...(body.dailyApplicationCap !== undefined
          ? [`dailyApplicationCap -> ${String(body.dailyApplicationCap)}`]
          : []),
        ...(body.applyHoldSeconds !== undefined
          ? [`applyHoldSeconds -> ${String(body.applyHoldSeconds)}`]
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
      const proposal = ctx.repos.conversation.createProposal({
        threadKey: body.threadKey,
        approvalId: approval.id,
        actionKind: 'settings_change',
        jobIds: [],
        payload: { patch: body },
        summary: renderedSummary,
        ttlHours: 24,
      });
      ctx.repos.conversation.upsertState(body.threadKey, {
        activeProposalIds: [proposal.id],
        lastAssistantTopic: 'proposal',
      });

      await auditAgentCall(ctx, req, 'agent_tool.stage_settings', approval.id);
      res.json({
        approvalId: approval.id,
        proposalId: proposal.id,
        kind: 'settings_change',
        status: 'pending_approval',
        renderedSummary,
        actionHash: approval.actionHash,
      });
    },
  );

  router.post(
    '/answers/save',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError('Answers cannot be saved from untrusted external content.');
      }
      const body = parseBody(
        z.object({
          entries: z
            .array(
              z.object({
                questionText: z.string().trim().min(2).max(300),
                answerText: z.string().trim().min(1).max(2000),
              }),
            )
            .min(1)
            .max(20),
        }),
        req.body ?? {},
      );
      const prefs = ctx.repos.profile.getProfile()?.preferences;
      const saved: Array<{
        id: string;
        questionText: string;
        answerText: string;
        updated: boolean;
      }> = [];
      for (const entry of body.entries) {
        const existing = ctx.repos.answers.findExact(entry.questionText);
        if (existing) {
          const updated = ctx.repos.answers.update(existing.id, {
            questionText: entry.questionText,
            answerText: entry.answerText,
          });
          saved.push({
            id: updated?.id ?? existing.id,
            questionText: entry.questionText,
            answerText: entry.answerText,
            updated: true,
          });
        } else {
          let vectorBuf: Buffer | null = null;
          try {
            const emb = await ctx.embeddings.embed(entry.questionText, {
              localOnlyMode: prefs?.localOnlyMode,
            });
            vectorBuf = encodeVector(emb.vector);
          } catch {
            vectorBuf = null;
          }
          const created = ctx.repos.answers.create({
            questionText: entry.questionText,
            answerText: entry.answerText,
            factIds: [],
            embedding: vectorBuf,
          });
          saved.push({
            id: created.id,
            questionText: created.questionText,
            answerText: created.answerText,
            updated: false,
          });
        }
      }
      await auditAgentCall(ctx, req, 'agent_tool.save_answer_bank', 'answer_bank', {
        count: saved.length,
        questions: saved.map((s) => s.questionText),
      });
      res.json({ saved, count: saved.length });
    },
  );

  router.post(
    '/permissions/downgrade',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Permissions cannot be changed from untrusted external content.',
        );
      }
      const body = parseBody(
        z.object({
          stopAll: z.boolean().default(false),
          reason: z.string().max(240).optional(),
          messageId: z.string().max(120).optional(),
        }),
        req.body ?? {},
      );
      const grant = ctx.repos.permissions.downgradeToGuarded({
        paused: body.stopAll,
        reason:
          body.reason ??
          (body.stopAll ? 'Stopped everything per user request' : 'Ask before every application'),
        grantedByMessageId: body.messageId ?? req.agentRequestId ?? null,
      });
      let cancelledRunId: string | null = null;
      if (body.stopAll) {
        cancelledRunId = ctx.stopRun?.() ?? null;
      }
      const modeLabel = formatPermissionModeLabel(grant);
      await auditAgentCall(ctx, req, 'agent_tool.downgrade_permission_mode', 'permissions', {
        stopAll: body.stopAll,
        cancelledRunId,
        messageId: body.messageId ?? req.agentRequestId ?? null,
        mode: grant.mode,
      });
      res.json({
        grant,
        modeLabel,
        cancelledRunId,
        replyText: sanitizePlainPhoneText(
          body.stopAll
            ? `Stopped active automation and paused everything.${cancelledRunId ? ' Cancelled the running pipeline.' : ''} I will ask before acting again.`
            : `Updated assistant mode: ${modeLabel}. Queued applications stay waiting for your approval.`,
        ),
      });
    },
  );

  router.post(
    '/permissions/stage',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Permissions cannot be escalated from untrusted external content.',
        );
      }
      const body = parseBody(
        z.object({
          mode: z.enum(['balanced', 'full_auto_test']).default('full_auto_test'),
          allowedCapabilities: z
            .array(permissionCapabilitySchema)
            .default(['discovery', 'tailor', 'apply_verified_ats']),
          allowedSites: z.array(z.string().trim().min(1)).default([]),
          dailyApplicationCap: z.number().int().min(1).max(50).default(20),
          durationMinutes: z.number().int().min(5).max(1440).optional(),
          indefinite: z.boolean().default(false),
          messageId: z.string().max(120).optional(),
          threadKey: z.string().min(1).default('imessage:primary'),
        }),
        req.body ?? {},
      );

      let expiresAt: string | null = null;
      if (!body.indefinite) {
        if (body.durationMinutes) {
          expiresAt = new Date(Date.now() + body.durationMinutes * 60_000).toISOString();
        } else {
          const endOfDay = new Date();
          endOfDay.setHours(23, 59, 59, 999);
          expiresAt = endOfDay.toISOString();
        }
      }

      const proposedGrant = {
        mode: body.mode,
        allowedCapabilities: Array.from(new Set(body.allowedCapabilities)),
        allowedSites: Array.from(new Set(body.allowedSites.map((s) => s.toLowerCase()))),
        dailyApplicationCap: body.dailyApplicationCap,
        expiresAt,
        grantedByMessageId: body.messageId ?? req.agentRequestId ?? null,
        lastReason: 'Requested via chat permission escalation',
      };

      const emailsAllowed = proposedGrant.allowedCapabilities.includes('send_application_inbox');
      const siteText =
        proposedGrant.allowedSites.length > 0
          ? proposedGrant.allowedSites.join(', ')
          : 'all enabled sites';
      const expText = expiresAt
        ? `until ${new Date(expiresAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
        : 'until you say stop';

      const renderedSummary = [
        `Switch to ${body.mode === 'full_auto_test' ? 'Full Auto' : 'Balanced'} mode?`,
        `Sites: ${siteText}`,
        `Actions: ${proposedGrant.allowedCapabilities.join(', ')}`,
        `Cap: ${proposedGrant.dailyApplicationCap}/day | Emails: ${emailsAllowed ? 'allowed' : 'ask first'}`,
        `Duration: ${expText}`,
      ].join('\n');

      const actionPayload = {
        kind: 'settings_change',
        subtype: 'permission_escalation',
        grant: proposedGrant,
      };
      const approval = ctx.repos.approvals.create({
        jobId: null,
        kind: 'settings_change',
        targetId: 'assistant_permission_grant',
        channel: 'agent',
        actionPayload,
        renderedSummary,
      });
      const proposal = ctx.repos.conversation.createProposal({
        threadKey: body.threadKey,
        approvalId: approval.id,
        actionKind: 'settings_change',
        jobIds: [],
        payload: { grant: proposedGrant },
        summary: renderedSummary,
        ttlHours: 24,
      });
      ctx.repos.conversation.upsertState(body.threadKey, {
        activeProposalIds: [proposal.id],
        lastAssistantTopic: 'proposal',
      });

      await auditAgentCall(ctx, req, 'agent_tool.stage_permission_change', approval.id, {
        mode: proposedGrant.mode,
        allowedSites: proposedGrant.allowedSites,
        dailyApplicationCap: proposedGrant.dailyApplicationCap,
        expiresAt: proposedGrant.expiresAt,
        proposalId: proposal.id,
      });
      res.json({
        approvalId: approval.id,
        proposalId: proposal.id,
        status: 'pending_approval',
        renderedSummary,
        confirmationPrompt: renderedSummary,
        actionHash: approval.actionHash,
      });
    },
  );

  router.post(
    '/permissions/rules/:id/decide',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Automation rules cannot be modified from untrusted content.',
        );
      }
      const id = String(req.params.id);
      const body = parseBody(
        z.object({ status: z.enum(['accepted', 'rejected', 'snoozed']) }),
        req.body ?? {},
      );
      const rule = ctx.repos.permissions.decideRule(id, body.status);
      if (!rule) throw new NotFoundError('Automation rule not found');
      await auditAgentCall(ctx, req, `agent_tool.rule_${body.status}`, id, { name: rule.name });
      res.json({
        rule,
        replyText: sanitizePlainPhoneText(`Rule "${rule.name}" marked ${body.status}.`),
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
      const renderedSummary = `Delete ${body.targetType} (${body.targetId})?`;
      const actionPayload = { kind: 'delete_record', ...body };
      const approval = ctx.repos.approvals.create({
        jobId: body.targetType === 'job' ? body.targetId : null,
        kind: 'delete_record',
        targetId: body.targetId,
        channel: 'agent',
        actionPayload,
        renderedSummary,
      });
      await auditAgentCall(ctx, req, 'agent_tool.stage_delete', body.targetId);
      res.json({
        approvalId: approval.id,
        kind: 'delete_record',
        status: 'pending_approval',
        renderedSummary,
        actionHash: approval.actionHash,
      });
    },
  );

  // -------------------- CONVERSATION STATE & PROPOSALS (Phase 2) --------------------
  router.get(
    '/conversation/state',
    requireAgentScope('read'),
    (req: AgentAuthenticatedRequest, res) => {
      const threadKey =
        typeof req.query.threadKey === 'string' && req.query.threadKey.trim()
          ? req.query.threadKey.trim()
          : 'imessage:primary';
      ctx.repos.conversation.expireStaleProposals();
      const state = ctx.repos.conversation.getState(threadKey);
      const openProposals = ctx.repos.conversation.listOpenProposals(threadKey);
      const recentMessages = ctx.repos.conversation.getRecentMessages(threadKey, 10);
      const recentAssistantMessages = ctx.repos.conversation.getRecentAssistantMessages(
        threadKey,
        30,
      );
      res.json({ state, openProposals, recentMessages, recentAssistantMessages });
    },
  );

  router.get(
    '/conversation/proposals',
    requireAgentScope('read'),
    (req: AgentAuthenticatedRequest, res) => {
      const threadKey =
        typeof req.query.threadKey === 'string' && req.query.threadKey.trim()
          ? req.query.threadKey.trim()
          : 'imessage:primary';
      ctx.repos.conversation.expireStaleProposals();
      const proposals = ctx.repos.conversation.listOpenProposals(threadKey);
      res.json({ proposals });
    },
  );

  router.post(
    '/conversation/proposals',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          threadKey: z.string().min(1).default('imessage:primary'),
          approvalId: z.string().optional(),
          actionKind: proposalActionKindSchema,
          jobIds: z.array(z.string()).default([]),
          resumeId: z.string().nullable().optional(),
          answers: z.record(z.string()).optional(),
          payload: z.record(z.unknown()).optional(),
          summary: z.string().min(1).max(600),
          shownInMessageId: z.string().optional(),
          ttlHours: z.number().positive().max(168).optional(),
        }),
        req.body ?? {},
      );
      const proposal = ctx.repos.conversation.createProposal({
        threadKey: body.threadKey,
        approvalId: body.approvalId ?? null,
        actionKind: body.actionKind,
        jobIds: body.jobIds,
        resumeId: body.resumeId ?? null,
        answers: body.answers ?? {},
        payload: body.payload ?? {},
        summary: sanitizePlainPhoneText(body.summary),
        shownInMessageId: body.shownInMessageId ?? null,
        ttlHours: body.ttlHours ?? 24,
      });
      await auditAgentCall(ctx, req, 'conversation.proposal_created', proposal.id, {
        actionKind: proposal.actionKind,
        jobCount: proposal.jobIds.length,
      });
      res.status(201).json({ proposal });
    },
  );

  router.post(
    '/conversation/messages',
    requireAgentScope('write'),
    (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          threadKey: z.string().min(1).default('imessage:primary'),
          role: z.enum(['user', 'assistant']),
          text: z.string().min(1).max(4000),
          topic: z.string().nullable().optional(),
          proposalIds: z.array(z.string()).optional(),
          externalMessageId: z.string().nullable().optional(),
          lastShownItems: z.array(shownListItemSchema).optional(),
        }),
        req.body ?? {},
      );
      const message = ctx.repos.conversation.appendMessage({
        threadKey: body.threadKey,
        role: body.role,
        text: body.text,
        topic: body.topic ?? null,
        proposalIds: body.proposalIds ?? [],
        externalMessageId: body.externalMessageId ?? null,
      });
      if (body.lastShownItems) {
        ctx.repos.conversation.upsertState(body.threadKey, {
          lastShownItems: body.lastShownItems,
        });
      }
      res.status(201).json({ message });
    },
  );

  router.post(
    '/conversation/classify',
    requireAgentScope('read'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          threadKey: z.string().min(1).default('imessage:primary'),
          message: z.string().min(1).max(2000),
          useLlm: z.boolean().default(true),
        }),
        req.body ?? {},
      );
      ctx.repos.conversation.expireStaleProposals();
      const state = ctx.repos.conversation.getState(body.threadKey);
      const openProposals = ctx.repos.conversation.listOpenProposals(body.threadKey);
      const recentMessages = ctx.repos.conversation.getRecentMessages(body.threadKey, 10);
      const localOnlyMode = ctx.repos.profile.getProfile()?.preferences?.localOnlyMode ?? false;

      const classification = await classifyUserMessageIntents({
        message: body.message,
        openProposals,
        lastAssistantTopic: state.lastAssistantTopic,
        lastShownItems: state.lastShownItems,
        recentMessages,
        llm: body.useLlm ? ctx.llm : null,
        localOnlyMode,
      });

      const resolutions = classification.intents.map((intent) => ({
        intent,
        resolution: resolveProposalReferences({
          message: body.message,
          intent,
          openProposals,
          lastShownItems: state.lastShownItems,
          lastAssistantTopic: state.lastAssistantTopic,
          lastAssistantProposalIds: state.activeProposalIds,
        }),
      }));

      res.json({
        source: classification.source,
        intents: classification.intents,
        resolutions,
        openProposalCount: openProposals.length,
      });
    },
  );

  router.post(
    '/conversation/proposals/:id/edit',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          instruction: z.string().min(1).max(1000),
          resumeId: z.string().min(1).optional(),
          resumeHint: z.string().min(1).max(80).optional(),
          shorterSummary: z.boolean().optional(),
          emphasizeSkills: z.array(z.string().min(1).max(40)).max(6).optional(),
          addCoverLetter: z.boolean().optional(),
          answerOverrides: z.record(z.string().max(500)).optional(),
          saveAnswersToBank: z.boolean().optional(),
          alreadyAuthorized: z.boolean().optional(),
        }),
        req.body ?? {},
      );
      const edited = await applyProposalEdit(ctx, {
        proposalId: String(req.params.id),
        ...body,
      });
      await auditAgentCall(ctx, req, 'conversation.proposal_edited', edited.proposal.id, {
        resumeId: edited.resume.id,
        coverLetterAdded: edited.coverLetterAdded,
        changes: edited.changes,
      });
      res.json(edited);
    },
  );

  router.post(
    '/conversation/ask',
    requireAgentScope('read'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          question: z.string().min(2).max(500),
          threadKey: z.string().min(1).default('imessage:primary'),
          scope: z.enum(['auto', 'internal', 'company', 'role', 'market']).optional(),
          company: z.string().max(120).optional(),
          jobId: z.string().min(1).optional(),
          proposalId: z.string().min(1).optional(),
          itemNumber: z.number().int().positive().optional(),
        }),
        req.body ?? {},
      );
      const answer = await answerJobOrCompanyQuestion(ctx, body);
      await auditAgentCall(ctx, req, 'conversation.ask_question', answer.webStatus, {
        webSourcesCount: answer.webSources.length,
        companySaved: answer.companySaved,
      });
      res.json(answer);
    },
  );

  const serverVoiceFallbackPool = new VoiceFallbackPool();

  router.post(
    '/conversation/voice-compose',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          threadKey: z.string().min(1).default('imessage:primary'),
          slot: z.enum([
            'ack_fast',
            'ack_long',
            'ack_search',
            'ack_apply',
            'ack_edit',
            'progress',
            'result_submitted',
            'result_dry_run',
            'result_failed',
            'result_skipped',
            'clarify',
            'hold_readback',
            'hold_cancelled',
            'goodbye_done',
          ]),
          vars: z.record(z.union([z.string(), z.number()])).optional(),
          userMessage: z.string().max(1000).optional(),
          intent: z.string().max(80).optional(),
          facts: z.record(z.unknown()).optional(),
          useLlm: z.boolean().default(true),
          timeoutMs: z.number().int().min(200).max(5000).default(2000),
          recordMessage: z.boolean().default(false),
        }),
        req.body ?? {},
      );
      const recentTurns = ctx.repos.conversation
        .getRecentMessages(body.threadKey, 10)
        .map((m) => ({ role: m.role, text: m.text }));
      const recentAssistantMessages = ctx.repos.conversation
        .getRecentAssistantMessages(body.threadKey, 30)
        .map((m) => m.text);
      const openProposalsSummary = ctx.repos.conversation
        .listOpenProposals(body.threadKey)
        .map((p) => p.summary);
      const localOnlyMode = ctx.repos.profile.getProfile()?.preferences?.localOnlyMode ?? false;
      const grounding = body.facts
        ? collectGroundingFromBackendPayloads([body.facts, body.vars ?? {}])
        : undefined;

      const composed = await composeAssistantMessage({
        slot: body.slot as VoiceSlot,
        vars: body.vars,
        userMessage: body.userMessage,
        intent: body.intent,
        openProposalsSummary,
        recentTurns,
        recentAssistantMessages,
        facts: body.facts,
        grounding,
        fallbackPool: serverVoiceFallbackPool,
        timeoutMs: body.timeoutMs,
        generateFn: body.useLlm
          ? async (prompt) => {
              const out = await ctx.llm.complete({
                messages: [
                  {
                    role: 'system',
                    content:
                      'Write concise, warm, plain-text iMessage assistant replies. Never use markdown, UUIDs, or corporate filler.',
                  },
                  { role: 'user', content: prompt },
                ],
                temperature: 0.7,
                maxTokens: 240,
                localOnlyMode,
              });
              return out.content;
            }
          : undefined,
      });

      if (body.recordMessage && composed.text) {
        ctx.repos.conversation.appendMessage({
          threadKey: body.threadKey,
          role: 'assistant',
          text: composed.text,
          topic: body.slot,
        });
      }

      res.json(composed);
    },
  );

  // -------------------- Phase 7: Standing Instructions (Mandatory Two-Message Rule) --------------------

  router.get('/standing-instructions', (req: AgentAuthenticatedRequest, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
    const instructions = ctx.repos.permissions.listStandingInstructions(
      statusParam as 'pending_confirmation' | 'active' | 'revoked' | 'expired' | undefined,
    );
    res.json({
      instructions,
      hardCaps: STANDING_HARD_CAPS,
    });
  });

  router.post(
    '/standing-instructions/propose',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Standing instructions cannot be created from untrusted web/email/tool content.',
        );
      }
      const body = parseBody(
        z.object({
          threadKey: z.string().min(1).default('imessage:primary'),
          label: z.string().min(2).max(120),
          actionScope: standingActionScopeSchema,
          minScore: z.number().int().min(0).max(100).optional(),
          roleFamilies: z.array(z.string().min(1).max(60)).max(10).optional(),
          allowedSites: z.array(z.string().min(1).max(80)).max(10).optional(),
          dailyCap: z.number().int().min(1).max(100).optional(),
          durationDays: z.number().int().min(1).max(365).nullable().optional(),
          proposalMessageId: z.string().min(1),
        }),
        req.body ?? {},
      );

      // Message 1 MUST be a verified allow-listed inbound webhook message.
      const msg1 = ctx.repos.conversation.getInboundEvidence(body.proposalMessageId);
      if (
        !msg1 ||
        msg1.sourceKind !== 'webhook' ||
        !msg1.webhookVerified ||
        !msg1.allowlistedSender
      ) {
        throw new PolicyViolationError(
          'proposalMessageId must reference a signature-verified allow-listed inbound webhook message.',
          { reason: 'unverified_proposal_message' },
        );
      }

      const { instruction, cappedNotes } = ctx.repos.permissions.proposeStandingInstruction(body);

      // Record read-back assistant message with distinct topic so bare yes targets it cleanly.
      ctx.repos.conversation.appendMessage({
        threadKey: body.threadKey,
        role: 'assistant',
        text: instruction.readBackText,
        topic: 'standing_instruction_confirm',
        proposalIds: [instruction.id],
      });

      await auditAgentCall(ctx, req, 'standing_instruction.proposed', instruction.id, {
        actionScope: instruction.actionScope,
        minScore: instruction.minScore,
        dailyCap: instruction.dailyCap,
        proposalMessageId: msg1.id,
        cappedNotes,
      });

      res.status(201).json({
        instruction,
        cappedNotes,
        requiresSecondMessage: true,
        replyText: instruction.readBackText,
      });
    },
  );

  router.post(
    '/standing-instructions/confirm',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Standing instructions cannot be confirmed from untrusted web/email/tool content.',
        );
      }
      const body = parseBody(
        z.object({
          instructionId: z.string().min(1),
          confirmEvidenceMessageId: z.string().min(1),
        }),
        req.body ?? {},
      );

      const pending = ctx.repos.permissions.getStandingInstruction(body.instructionId);
      if (!pending) {
        throw new NotFoundError('Standing instruction proposal not found.');
      }
      if (pending.status !== 'pending_confirmation') {
        throw new PolicyViolationError(
          `Standing instruction is ${pending.status} and cannot be confirmed.`,
          { reason: 'standing_not_pending' },
        );
      }

      // Mandatory two-message rule: reject single-message creation!
      if (
        !pending.proposalMessageId ||
        pending.proposalMessageId === body.confirmEvidenceMessageId
      ) {
        throw new PolicyViolationError(
          'Standing instructions require a clear yes in a second, separate message after the read-back.',
          { reason: 'two_message_rule_violation' },
        );
      }

      const msg2 = ctx.repos.conversation.getInboundEvidence(body.confirmEvidenceMessageId);
      if (!msg2) {
        throw new PolicyViolationError('Confirmation evidence message not found in gateway log.', {
          reason: 'evidence_not_found',
        });
      }
      if (msg2.sourceKind !== 'webhook' || !msg2.webhookVerified || !msg2.allowlistedSender) {
        throw new PolicyViolationError(
          'Only signature-verified allow-listed webhook messages can confirm standing instructions.',
          { reason: 'untrusted_evidence' },
        );
      }
      if (msg2.consumedAt) {
        throw new PolicyViolationError('Confirmation evidence message has already been used.', {
          reason: 'already_consumed',
        });
      }
      if (Date.parse(msg2.receivedAt) < Date.parse(pending.createdAt)) {
        throw new PolicyViolationError(
          'Confirmation message must arrive after the standing instruction read-back was created.',
          { reason: 'before_proposal' },
        );
      }
      const isClearStandingConfirm =
        !isPurePraiseOrSmallTalk(msg2.text) &&
        !/\?/.test(msg2.text) &&
        (isBareAffirmative(msg2.text) ||
          /^(?:yes|yeah|yep|yup|sure|ok|okay)[,!\s]+(?:go\s+ahead|go\s+for\s+it|please|do\s+it|turn\s+it\s+on|enable\s+it|sounds\s+good|looks\s+good)[.!\s]*$/i.test(
            msg2.text.trim(),
          ) ||
          /^(?:looks\s+good|turn\s+it\s+on|enable\s+it)[.!\s]*$/i.test(msg2.text.trim()));
      if (!isClearStandingConfirm) {
        throw new PolicyViolationError(
          'The second message must be a clear yes/confirmation to activate a standing instruction.',
          { reason: 'not_clear_confirmation' },
        );
      }

      const consumed = ctx.repos.conversation.consumeEvidenceForAction(
        msg2.id,
        pending.id,
        'standing_instruction_confirm',
      );
      if (!consumed) {
        throw new PolicyViolationError('Confirmation evidence message has already been used.', {
          reason: 'already_consumed',
        });
      }

      const activated = ctx.repos.permissions.confirmStandingInstruction(pending.id, msg2.id);
      if (!activated) {
        throw new NotFoundError('Standing instruction not found.');
      }

      await auditAgentCall(ctx, req, 'standing_instruction.activated', activated.id, {
        proposalMessageId: activated.proposalMessageId,
        confirmMessageId: activated.confirmMessageId,
        actionScope: activated.actionScope,
        minScore: activated.minScore,
        dailyCap: activated.dailyCap,
      });

      res.json({
        instruction: activated,
        replyText: sanitizePlainPhoneText(
          `Turned on standing rule "${activated.label}" (${activated.minScore}+, max ${activated.dailyCap}/day). Say "stop doing that" anytime to turn it off.`,
        ),
      });
    },
  );

  router.post(
    '/standing-instructions/revoke',
    requireAgentScope('write'),
    async (req: AgentAuthenticatedRequest, res) => {
      if (req.untrustedTrigger) {
        throw new PolicyViolationError(
          'Standing instructions cannot be revoked from untrusted external content.',
        );
      }
      const body = parseBody(
        z.object({
          instructionId: z.string().min(1).optional(),
          threadKey: z.string().min(1).optional(),
        }),
        req.body ?? {},
      );

      if (body.instructionId) {
        const revoked = ctx.repos.permissions.revokeStandingInstruction(
          body.instructionId,
          'user_chat',
        );
        if (!revoked) throw new NotFoundError('Standing instruction not found.');
        await auditAgentCall(ctx, req, 'standing_instruction.revoked', revoked.id, {
          revokedBy: 'user_chat',
        });
        res.json({
          revokedCount: 1,
          instructions: [revoked],
          replyText: `Turned off "${revoked.label}". I will ask before acting again.`,
        });
        return;
      }

      const count = ctx.repos.permissions.revokeAllActiveStandingInstructions(
        body.threadKey,
        'user_chat',
      );
      await auditAgentCall(ctx, req, 'standing_instruction.revoked_all', 'standing', {
        revokedCount: count,
      });
      res.json({
        revokedCount: count,
        replyText:
          count > 0
            ? `Turned off ${count} active standing rule${count === 1 ? '' : 's'}. I will ask before acting again.`
            : 'No active standing rules were running.',
      });
    },
  );

  // -------------------- GATED EXECUTION TOOLS (Phase 3 Evidence-Verified) --------------------
  // Every gated route requires:
  // (1) 'gated' scope, (2) !req.untrustedTrigger, (3) valid proposalId + evidenceMessageId
  // from the gateway's signature-verified webhook log, (4) intent coverage verification,
  // (5) idempotency key. Tool outputs, emails, and web pages are NEVER accepted as evidence.
  async function verifyGatedProposalEvidence(params: {
    req: AgentAuthenticatedRequest;
    proposalId: string;
    evidenceMessageId: string;
    expectedActionKinds: Array<
      | 'apply'
      | 'send_email'
      | 'send_followup'
      | 'create_account'
      | 'update_fact'
      | 'update_resume'
      | 'settings_change'
      | 'delete_record'
    >;
    targetJobId?: string;
  }) {
    if (params.req.untrustedTrigger) {
      throw new PolicyViolationError(
        'Gated actions cannot be triggered from untrusted web/email/tool content.',
        { reason: 'untrusted_trigger' },
      );
    }
    const proposal = ctx.repos.conversation.getProposal(params.proposalId);
    if (!proposal) {
      throw new PolicyViolationError('Proposal not found.', { reason: 'proposal_not_found' });
    }
    if (
      params.targetJobId &&
      proposal.jobIds.length > 0 &&
      !proposal.jobIds.includes(params.targetJobId)
    ) {
      throw new PolicyViolationError('Target job is not covered by the referenced proposal.', {
        reason: 'job_not_in_proposal',
      });
    }
    const evidence = ctx.repos.conversation.getInboundEvidence(params.evidenceMessageId);
    if (!evidence) {
      throw new PolicyViolationError('Inbound evidence message not found in gateway log.', {
        reason: 'evidence_not_found',
      });
    }
    if (
      evidence.sourceKind !== 'webhook' ||
      !evidence.webhookVerified ||
      !evidence.allowlistedSender
    ) {
      throw new PolicyViolationError(
        'Only verified allow-listed inbound webhook messages are accepted as approval evidence.',
        { reason: 'untrusted_evidence' },
      );
    }

    // Verify the message's intent actually approves this exact proposal
    const openProposals = ctx.repos.conversation.listOpenProposals(proposal.threadKey);
    const state = ctx.repos.conversation.getState(proposal.threadKey);
    const cls = await classifyUserMessageIntents({
      message: evidence.text,
      openProposals,
      lastAssistantTopic: state.lastAssistantTopic,
      lastShownItems: state.lastShownItems,
    });
    const approveIntent = cls.intents.find((i) => i.intent === 'approve');
    if (!approveIntent) {
      throw new PolicyViolationError(
        'Evidence message does not express clear approval intent (praise, questions, or small talk cannot approve).',
        { reason: 'intent_not_approve' },
      );
    }
    const resolution = resolveProposalReferences({
      message: evidence.text,
      intent: approveIntent,
      openProposals,
      lastShownItems: state.lastShownItems,
      lastAssistantTopic: state.lastAssistantTopic,
      lastAssistantProposalIds: state.activeProposalIds,
    });
    if (resolution.status !== 'resolved' || !resolution.proposalIds.includes(proposal.id)) {
      throw new PolicyViolationError(
        resolution.clarifyingQuestion ||
          'Evidence message is ambiguous or does not cover this exact proposal.',
        { reason: resolution.reason ?? 'intent_mismatch' },
      );
    }

    // Atomic single-use check & consume in SQLite transaction
    const consumed = ctx.repos.conversation.verifyAndConsumeEvidence({
      proposalId: params.proposalId,
      evidenceMessageId: params.evidenceMessageId,
      expectedActionKinds: params.expectedActionKinds,
    });
    if (!consumed.ok) {
      throw new PolicyViolationError(consumed.message, { reason: consumed.reason });
    }
    return consumed;
  }

  router.get('/holds', requireAgentScope('read'), (_req, res) => {
    res.json({ holds: getActiveHolds() });
  });

  router.post(
    '/gated/submit-application',
    requireAgentScope('gated'),
    async (req: AgentAuthenticatedRequest, res) => {
      const body = parseBody(
        z.object({
          jobRef: z.string().min(1),
          proposalId: z.string().min(4),
          evidenceMessageId: z.string().min(1),
          holdSeconds: z.number().min(0).max(60).optional(),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const job = ctx.repos.jobs.resolveRef(body.jobRef);
      if (!job) throw new NotFoundError('Job not found');
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.submit_application',
        { jobId: job.id, proposalId: body.proposalId, evidenceMessageId: body.evidenceMessageId },
        async () => {
          const verified = await verifyGatedProposalEvidence({
            req,
            proposalId: body.proposalId,
            evidenceMessageId: body.evidenceMessageId,
            expectedActionKinds: ['apply'],
            targetJobId: job.id,
          });
          const resumes = ctx.repos.profile.listResumes();
          const chosenResume =
            (verified.proposal.resumeId
              ? resumes.find((r) => r.id === verified.proposal.resumeId)
              : null) ??
            resumes.find((r) => r.isDefault) ??
            resumes[0];
          const resumeLabel = chosenResume?.label || chosenResume?.filename || 'default resume';
          const effectiveHold = clampHoldSeconds(
            body.holdSeconds ?? ctx.repos.profile.getProfile()?.preferences?.applyHoldSeconds ?? 15,
          );

          const holdResult = await executeApplyWithHoldWindow({
            conversationRepo: ctx.repos.conversation,
            threadKey: verified.proposal.threadKey,
            proposalId: verified.proposal.id,
            approvalEvidenceMessageId: verified.evidence.id,
            job,
            resumeLabel,
            holdSeconds: effectiveHold,
            onReadBack: async (text) => {
              ctx.repos.agent.enqueueNotification({
                eventType: 'task_progress',
                dedupeKey: `apply_hold:${verified.proposal.id}`,
                verbatimText: text,
                metadata: {
                  proposalId: verified.proposal.id,
                  jobId: job.id,
                  holdSeconds: effectiveHold,
                },
              });
              ctx.repos.conversation.appendMessage({
                threadKey: verified.proposal.threadKey,
                role: 'assistant',
                text,
                topic: 'apply_hold',
                proposalIds: [verified.proposal.id],
              });
            },
            onAuditCancel: async (cancelEvidenceId, entry) => {
              await auditAgentCall(ctx, req, 'agent_tool.apply_hold_cancelled', job.id, {
                proposalId: entry.proposalId,
                approvalEvidenceMessageId: verified.evidence.id,
                cancelEvidenceMessageId: cancelEvidenceId,
                holdSeconds: effectiveHold,
              });
            },
            runApply: async () => {
              const approvalToApprove =
                verified.proposal.approvalId ?? ctx.repos.approvals.getLatestByJobId(job.id)?.id;
              if (approvalToApprove) {
                ctx.repos.approvals.decide(approvalToApprove, 'approved');
              } else {
                const createdApproval = await ctx.approvalManager.requestApproval({
                  job,
                  score: ctx.repos.jobs.getLatestScore(job.id),
                  resume: chosenResume ?? null,
                  notifyChannel: false,
                });
                ctx.repos.approvals.decide(createdApproval.id, 'approved');
              }
              ctx.repos.jobs.updateStatus(job.id, 'approved');
              return ctx.applicationRunner.applyToJob(job.id);
            },
          });

          if (holdResult.cancelled) {
            return {
              shortRef: formatShortJobRef(job.id),
              status: 'cancelled',
              cancelled: true,
              cancelledByMessageId: holdResult.cancelledByMessageId,
              holdSeconds: holdResult.holdSeconds,
              replyText: holdResult.replyText,
            };
          }

          const application = holdResult.application!;
          ctx.repos.conversation.updateProposalStatus(
            verified.proposal.id,
            'executed',
            verified.evidence.id,
          );
          ctx.repos.conversation.appendMessage({
            threadKey: verified.proposal.threadKey,
            role: 'assistant',
            text: holdResult.replyText,
            topic: 'apply_result',
            proposalIds: [verified.proposal.id],
          });
          await auditAgentCall(ctx, req, 'agent_tool.submit_application', job.id, {
            proposalId: verified.proposal.id,
            evidenceMessageId: verified.evidence.id,
            holdSeconds: holdResult.holdSeconds,
            resumeLabel,
            mode: application.mode,
            status: application.status,
          });
          return {
            shortRef: formatShortJobRef(job.id),
            applicationId: application.id,
            mode: application.mode,
            status: application.status,
            cancelled: false,
            holdSeconds: holdResult.holdSeconds,
            readBackText: holdResult.readBackText,
            resumeLabel,
            screenshotUrl: holdResult.screenshotUrl,
            replyText: holdResult.replyText,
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
          outreachId: z.string().min(1),
          proposalId: z.string().min(4),
          evidenceMessageId: z.string().min(1),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const outreach = ctx.repos.mail.getOutreach(body.outreachId);
      if (!outreach) throw new NotFoundError('Outreach draft not found');
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.send_email',
        {
          outreachId: outreach.id,
          proposalId: body.proposalId,
          evidenceMessageId: body.evidenceMessageId,
        },
        async () => {
          const verified = await verifyGatedProposalEvidence({
            req,
            proposalId: body.proposalId,
            evidenceMessageId: body.evidenceMessageId,
            expectedActionKinds: ['send_email', 'send_followup'],
            targetJobId: outreach.jobId,
          });
          await ctx.outreachService.decideOutreach(outreach.id, 'approved');
          const sent = await ctx.outreachService.sendOutreach(outreach.id);
          ctx.repos.conversation.updateProposalStatus(
            verified.proposal.id,
            'executed',
            verified.evidence.id,
          );
          await auditAgentCall(ctx, req, 'agent_tool.send_email', outreach.id, {
            proposalId: verified.proposal.id,
            evidenceMessageId: verified.evidence.id,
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
          proposalId: z.string().min(4),
          evidenceMessageId: z.string().min(1),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.confirm_fact',
        { proposalId: body.proposalId, evidenceMessageId: body.evidenceMessageId },
        async () => {
          const verified = await verifyGatedProposalEvidence({
            req,
            proposalId: body.proposalId,
            evidenceMessageId: body.evidenceMessageId,
            expectedActionKinds: ['update_fact', 'update_resume'],
          });
          const payload = verified.proposal.payload as {
            factKind?: string;
            text?: string;
            structured?: Record<string, unknown>;
            resumeUpdate?: { resumeId: string; roleTag?: string; label?: string } | null;
          };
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
            provenanceChannel: verified.evidence.channel,
            provenanceActor: 'user',
          });
          ctx.repos.conversation.updateProposalStatus(
            verified.proposal.id,
            'executed',
            verified.evidence.id,
          );
          await auditAgentCall(ctx, req, 'agent_tool.confirm_fact', fact.id, {
            proposalId: verified.proposal.id,
            evidenceMessageId: verified.evidence.id,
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
          proposalId: z.string().min(4),
          evidenceMessageId: z.string().min(1),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.apply_settings',
        { proposalId: body.proposalId, evidenceMessageId: body.evidenceMessageId },
        async () => {
          const verified = await verifyGatedProposalEvidence({
            req,
            proposalId: body.proposalId,
            evidenceMessageId: body.evidenceMessageId,
            expectedActionKinds: ['settings_change'],
          });
          const patch = (verified.proposal.payload.patch ?? {}) as {
            liveMode?: boolean;
            dryRunDefault?: boolean;
            autoApplyEnabled?: boolean;
            autoApplyMinScore?: number;
            dailyApplicationCap?: number;
            applyHoldSeconds?: number;
            linkedinEnabled?: boolean;
            naukriEnabled?: boolean;
          };
          const grantPayload = verified.proposal.payload.grant as
            | {
                mode: 'balanced' | 'full_auto_test';
                allowedCapabilities: string[];
                allowedSites: string[];
                dailyApplicationCap: number;
                expiresAt: string | null;
                grantedByMessageId: string | null;
                lastReason: string;
              }
            | undefined;

          if (grantPayload) {
            ctx.repos.permissions.setActiveGrant({
              mode: grantPayload.mode,
              allowedCapabilities: grantPayload.allowedCapabilities as never,
              allowedSites: grantPayload.allowedSites,
              dailyApplicationCap: grantPayload.dailyApplicationCap,
              expiresAt: grantPayload.expiresAt,
              paused: false,
              updatedAt: new Date().toISOString(),
              grantedByMessageId: verified.evidence.id,
              lastReason: grantPayload.lastReason,
            });
          }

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

          const profile = ctx.repos.profile.getProfile();
          if (profile) {
            ctx.repos.profile.updatePreferences({
              ...profile.preferences,
              ...(patch.liveMode !== undefined ? { liveMode: patch.liveMode } : {}),
              ...(grantPayload
                ? {
                    liveMode: true,
                    autoApplyEnabled: true,
                    dailyApplicationCap: grantPayload.dailyApplicationCap,
                  }
                : {}),
              ...(patch.autoApplyEnabled !== undefined
                ? { autoApplyEnabled: patch.autoApplyEnabled }
                : {}),
              ...(patch.autoApplyMinScore !== undefined
                ? { autoApplyMinScore: patch.autoApplyMinScore }
                : {}),
              ...(patch.dailyApplicationCap !== undefined
                ? { dailyApplicationCap: patch.dailyApplicationCap }
                : {}),
              ...(patch.applyHoldSeconds !== undefined
                ? { applyHoldSeconds: patch.applyHoldSeconds }
                : {}),
            });
          }
          ctx.repos.conversation.updateProposalStatus(
            verified.proposal.id,
            'executed',
            verified.evidence.id,
          );
          await auditAgentCall(ctx, req, 'agent_tool.update_live_settings', 'settings', {
            ...patch,
            proposalId: verified.proposal.id,
            evidenceMessageId: verified.evidence.id,
          });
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
          proposalId: z.string().min(4),
          evidenceMessageId: z.string().min(1),
          idempotencyKey: z.string().min(4).optional(),
        }),
        req.body ?? {},
      );
      const key = extractIdempotencyKey(req, body);

      const { result, replayed } = await runIdempotent(
        ctx,
        key,
        'gated.delete',
        { proposalId: body.proposalId, evidenceMessageId: body.evidenceMessageId },
        async () => {
          const verified = await verifyGatedProposalEvidence({
            req,
            proposalId: body.proposalId,
            evidenceMessageId: body.evidenceMessageId,
            expectedActionKinds: ['delete_record'],
          });
          const payload = verified.proposal.payload as {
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
          ctx.repos.conversation.updateProposalStatus(
            verified.proposal.id,
            'executed',
            verified.evidence.id,
          );
          await auditAgentCall(ctx, req, 'agent_tool.delete_record', payload.targetId, {
            targetType: payload.targetType,
            deleted,
            proposalId: verified.proposal.id,
            evidenceMessageId: verified.evidence.id,
          });
          return { deleted, targetType: payload.targetType, targetId: payload.targetId };
        },
      );
      res.json({ ...result, replayed });
    },
  );

  return router;
}
