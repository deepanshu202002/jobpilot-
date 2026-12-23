import { Router } from 'express';
import { z } from 'zod';
import {
  APPROVAL_STATUSES,
  NotFoundError,
  STANDING_HARD_CAPS,
  TRUST_PROFILES,
  ValidationError,
  approvalDecisionInputSchema,
  approvalStatusSchema,
  formatPermissionModeLabel,
  isLocationRejectedJob,
  permissionCapabilitySchema,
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
      const job = a.jobId ? ctx.repos.jobs.getById(a.jobId) : null;
      const score = a.jobId ? ctx.repos.jobs.getLatestScore(a.jobId) : null;
      return { ...a, job, score };
    });
    res.json({ approvals: rows });
  });

  router.post('/approvals/:id/decide', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      approvalDecisionInputSchema.extend({
        reasonTag: z.string().max(80).optional(),
      }),
      req.body,
    );
    const existing = ctx.repos.approvals.getById(id);
    const approval = await ctx.approvalManager.decideApproval(id, body.decision);
    if (existing?.jobId) {
      const job = ctx.repos.jobs.getById(existing.jobId);
      const score = ctx.repos.jobs.getLatestScore(existing.jobId);
      if (job) {
        ctx.repos.permissions.recordDecision({
          jobId: job.id,
          kind: existing.kind ?? 'application',
          outcome: body.decision === 'approved' ? 'approved' : 'skipped',
          reasonTag: body.reasonTag ?? null,
          roleFamily: score?.requirements?.roleFamily ?? 'unknown',
          seniority: score?.requirements?.seniority ?? 'unknown',
          score: score?.score ?? null,
          source: job.source,
          remote: job.remote,
        });
      }
    }
    res.json({ approval });
  });

  router.get('/permissions', (_req, res) => {
    const state = ctx.repos.permissions.getActiveGrant();
    const rules = ctx.repos.permissions.listRules();
    const standingInstructions = ctx.repos.permissions.listStandingInstructions();
    const decisionsCount = ctx.repos.permissions.countDecisions();
    const audit = ctx.repos.runs
      .listAuditLogs({ limit: 80 })
      .filter(
        (a) =>
          a.action.startsWith('permission') ||
          a.action.startsWith('standing_instruction') ||
          a.action.startsWith('human_confirm.permission'),
      );
    res.json({
      grant: state.grant,
      effectiveGrant: state.effectiveGrant,
      modeLabel: formatPermissionModeLabel(state.effectiveGrant),
      rules,
      standingInstructions,
      hardCaps: STANDING_HARD_CAPS,
      decisionsCount,
      decisionThreshold: 25,
      recentAudit: audit.slice(0, 20),
    });
  });

  router.patch('/permissions/standing-instructions/:id', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({
        minScore: z.number().int().min(0).max(100).optional(),
        dailyCap: z.number().int().min(1).max(100).optional(),
        allowedSites: z.array(z.string().trim().min(1)).optional(),
        durationDays: z.number().int().min(1).max(90).nullable().optional(),
      }),
      req.body ?? {},
    );
    const updated = ctx.repos.permissions.updateStandingInstruction(id, body);
    if (!updated) throw new NotFoundError('Standing instruction not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'standing_instruction.edited',
      target: id,
      payload: {
        minScore: updated.minScore,
        dailyCap: updated.dailyCap,
        durationDays: updated.durationDays,
      },
    });
    res.json({ instruction: updated });
  });

  router.delete('/permissions/standing-instructions/:id', async (req, res) => {
    const id = String(req.params.id);
    const revoked = ctx.repos.permissions.revokeStandingInstruction(id, 'dashboard');
    if (!revoked) throw new NotFoundError('Standing instruction not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'standing_instruction.revoked',
      target: id,
      payload: { revokedBy: 'dashboard' },
    });
    res.json({ instruction: revoked });
  });

  router.post('/permissions/downgrade', async (req, res) => {
    const body = parseBody(
      z.object({
        paused: z.boolean().default(false),
        reason: z.string().max(240).optional(),
      }),
      req.body ?? {},
    );
    const grant = ctx.repos.permissions.downgradeToGuarded({
      paused: body.paused,
      reason: body.reason,
    });
    if (body.paused) {
      ctx.stopRun?.();
    }
    const profile = ctx.repos.profile.getProfile();
    if (profile) {
      ctx.repos.profile.updatePreferences({
        ...profile.preferences,
        autoApplyEnabled: false,
      });
    }
    await ctx.auditLogger.log({
      actor: 'user',
      action: body.paused ? 'permission.paused' : 'permission.downgraded',
      target: 'assistant_permission_grant',
      payload: { paused: body.paused, mode: grant.mode },
    });
    res.json({
      grant,
      modeLabel: formatPermissionModeLabel(grant),
    });
  });

  router.post('/permissions/update', async (req, res) => {
    const body = parseBody(
      z.object({
        mode: z.enum(TRUST_PROFILES),
        allowedCapabilities: z.array(permissionCapabilitySchema).min(1),
        allowedSites: z.array(z.string().trim().min(1)).default([]),
        dailyApplicationCap: z.number().int().min(1).max(50).default(20),
        expiresAt: z.string().nullable().default(null),
        paused: z.boolean().default(false),
      }),
      req.body ?? {},
    );
    const grant = ctx.repos.permissions.setActiveGrant({
      ...body,
      updatedAt: new Date().toISOString(),
      grantedByMessageId: null,
      lastReason: 'Updated via Dashboard Permissions UI',
    });
    const profile = ctx.repos.profile.getProfile();
    if (profile) {
      const autoMode = !body.paused && (body.mode === 'balanced' || body.mode === 'full_auto_test');
      ctx.repos.profile.updatePreferences({
        ...profile.preferences,
        liveMode: autoMode ? true : profile.preferences.liveMode,
        autoApplyEnabled: autoMode && body.allowedCapabilities.includes('apply_verified_ats'),
        dailyApplicationCap: body.dailyApplicationCap,
      });
    }
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'permission.updated_ui',
      target: 'assistant_permission_grant',
      payload: {
        mode: grant.mode,
        allowedSites: grant.allowedSites,
        dailyApplicationCap: grant.dailyApplicationCap,
        expiresAt: grant.expiresAt,
        paused: grant.paused,
      },
    });
    res.json({ grant, modeLabel: formatPermissionModeLabel(grant) });
  });

  router.post('/permissions/rules/:id/decide', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({ status: z.enum(['accepted', 'rejected', 'snoozed']) }),
      req.body ?? {},
    );
    const rule = ctx.repos.permissions.decideRule(id, body.status);
    if (!rule) throw new NotFoundError('Automation rule not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: `permission_rule.${body.status}`,
      target: id,
      payload: { name: rule.name },
    });
    res.json({ rule });
  });

  router.patch('/permissions/rules/:id', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({
        minScore: z.number().int().min(50).max(100).optional(),
        seniority: z.string().max(40).nullable().optional(),
        remoteOnly: z.boolean().optional(),
      }),
      req.body ?? {},
    );
    const rule = ctx.repos.permissions.updateRule(id, body);
    if (!rule) throw new NotFoundError('Automation rule not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'permission_rule.edited',
      target: id,
      payload: body,
    });
    res.json({ rule });
  });

  router.delete('/permissions/rules/:id', async (req, res) => {
    const id = String(req.params.id);
    const deleted = ctx.repos.permissions.deleteRule(id);
    if (!deleted) throw new NotFoundError('Automation rule not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'permission_rule.deleted',
      target: id,
    });
    res.json({ deleted: true });
  });

  router.post('/jobs/:id/request-approval', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({ allowLocationOverride: z.boolean().optional() }),
      req.body ?? {},
    );
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const score = ctx.repos.jobs.getLatestScore(id);
    const locationOverrideAllowed =
      Boolean(body.allowLocationOverride) && isLocationRejectedJob(job.status, score);
    if (job.status === 'rejected_gate' && !locationOverrideAllowed) {
      throw new ValidationError('Cannot request approval for a job rejected by hard gate');
    }
    if (locationOverrideAllowed) {
      await ctx.auditLogger.log({
        actor: 'user',
        action: 'approval.location_override',
        target: id,
        payload: { previousStatus: job.status, gateName: score?.gate?.gateName ?? null },
      });
    }
    const resume = score?.resumeId ? ctx.repos.profile.getResume(score.resumeId) : null;
    const approval = await ctx.approvalManager.requestApproval({ job, score, resume });
    res.status(201).json({ approval });
  });

  router.get('/connections', (_req, res) => {
    const tg = ctx.telegramChannel.getStatus();
    const gmailStatus = ctx.gmailClient.getConnectionStatus();
    const linkedinEnabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('linkedin_enabled')?.enabled ?? false;
    const naukriEnabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('naukri_enabled')?.enabled ?? false;
    const inkboxStatus = ctx.inkboxChannel.getStatus();
    const composioEnabled =
      ctx.repos.settings.get<{ enabled?: boolean }>('composio_enabled')?.enabled ?? false;
    const composioHasApiKey = ctx.composioPlugin.hasApiKey();

    res.json({
      telegram: tg,
      gmail: gmailStatus,
      linkedin: { enabled: linkedinEnabled },
      naukri: { enabled: naukriEnabled },
      inkbox: inkboxStatus,
      composio: { enabled: composioEnabled, hasApiKey: composioHasApiKey },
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
    await ctx.telegramChannel.stop();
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

  router.put('/connections/naukri', async (req, res) => {
    const body = parseBody(z.object({ enabled: z.boolean() }), req.body);
    ctx.repos.settings.set('naukri_enabled', { enabled: body.enabled });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'naukri.toggle',
      target: 'naukri',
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
        recipientEmail: z.string().email().or(z.literal('')).optional(),
        recipientPhone: z.string().max(40).optional(),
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
        recipientPhone: body.recipientPhone,
      });
      await ctx.inkboxChannel.stop();
      if (body.enabled) {
        await ctx.inkboxChannel.start();
      }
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

  router.post('/connections/inkbox/setup', async (req, res) => {
    const body = parseBody(
      z.object({
        apiKey: z.string().max(300).optional(),
        agentHandle: z.string().min(2).max(64),
        recipientPhone: z.string().min(6).max(32),
        recipientEmail: z.string().email().or(z.literal('')).optional(),
      }),
      req.body,
    );
    if (body.apiKey) ctx.auditLogger.registerSecretForRedaction(body.apiKey);

    const result = await ctx.inkboxChannel.setupIMessage({
      apiKey: body.apiKey,
      agentHandle: body.agentHandle,
      recipientPhone: body.recipientPhone,
      recipientEmail: body.recipientEmail || undefined,
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'inkbox.setup',
      target: result.agentHandle,
      payload: { imessageEnabled: result.imessageEnabled },
    });
    res.json(result);
  });

  router.post('/connections/inkbox/test', async (_req, res) => {
    await ctx.inkboxChannel.sendNotification(
      'jobpilot iMessage test: reply STATUS anytime, or APPLY / SKIP on job alerts.',
    );
    res.json({ ok: true });
  });

  return router;
}
