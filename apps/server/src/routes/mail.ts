import { Router } from 'express';
import { z } from 'zod';
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  emailTemplateInputSchema,
  googleAccountInputSchema,
  manualContactInputSchema,
  outreachKindSchema,
  outreachToneSchema,
  resolveMailPreferences,
  siteCredentialInputSchema,
  suppressionInputSchema,
} from '@jobpilot/shared';
import { verifyPasscode } from '../auth.js';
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

  router.post('/connections/gmail/oauth-url', (req, res) => {
    const body = parseBody(
      z.object({
        clientId: z.string().min(4).max(300),
        clientSecret: z.string().min(4).max(300),
        redirectUri: z.string().url(),
      }),
      req.body,
    );
    ctx.auditLogger.registerSecretForRedaction(body.clientSecret);
    const url = ctx.gmailClient.buildOAuthUrl(body.clientId, body.clientSecret, body.redirectUri);
    res.json({ url });
  });

  router.post('/connections/gmail/oauth-callback', async (req, res) => {
    const body = parseBody(
      z.object({
        code: z.string().min(4).max(2000),
        clientId: z.string().min(4).max(300),
        clientSecret: z.string().min(4).max(300),
        redirectUri: z.string().url(),
      }),
      req.body,
    );
    ctx.auditLogger.registerSecretForRedaction(body.clientSecret);
    const result = await ctx.connectionManager.completeGoogleOAuth(body);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'gmail.oauth_connect',
      target: result.user,
      payload: { scopes: result.scopes, resumedTaskIds: result.resumedTaskIds },
    });
    res.json({ ok: true, ...result });
  });

  router.post('/connections/gmail/disconnect', async (_req, res) => {
    await ctx.connectionManager.revoke('google_gmail');
    await ctx.connectionManager.revoke('google_calendar');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'gmail.oauth_disconnect',
      target: 'gmail_oauth',
    });
    res.json({ ok: true });
  });

  router.get('/connections', async (_req, res) => {
    const connections = await ctx.connectionManager.listConnections();
    res.json({ connections });
  });

  router.post('/connections/:provider/revoke', async (req, res) => {
    const provider = String(req.params.provider);
    const record = await ctx.connectionManager.revoke(provider);
    res.json({ ok: true, connection: record });
  });

  router.get('/takeovers', (_req, res) => {
    const takeovers = ctx.takeoverManager.listTakeovers();
    res.json({ takeovers });
  });

  router.post('/takeovers/:id/open-browser', async (req, res) => {
    const session = await ctx.takeoverManager.launchHumanBrowser(String(req.params.id));
    res.json({ ok: true, session });
  });

  router.post('/takeovers/:id/resolve', async (req, res) => {
    const body = parseBody(
      z.object({
        outcome: z.enum(['completed', 'failed', 'cancelled']).default('completed'),
        detail: z.string().max(500).optional(),
      }),
      req.body ?? {},
    );
    const result = await ctx.takeoverManager.completeTakeover(
      String(req.params.id),
      body.outcome,
      body.detail,
    );
    res.json({ ok: true, ...result });
  });

  // Encrypted Website Credential Vault (user-only dashboard endpoints; NEVER returns plaintext secrets)
  router.get('/credentials/google', (_req, res) => {
    const googleAccount = ctx.repos.credentials.getGoogleAccountSummary('owner');
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    res.json({
      googleAccount,
      googleSessionPolicy: prefs?.googleSessionPolicy ?? 'keep_session',
    });
  });

  router.put('/credentials/google', async (req, res) => {
    const input = parseBody(googleAccountInputSchema, req.body);
    ctx.auditLogger.registerSecretForRedaction(input.email);
    if (input.password) {
      ctx.auditLogger.registerSecretForRedaction(input.password);
    }
    const existing = ctx.repos.credentials.getGoogleAccountSummary('owner');
    const googleAccount = ctx.repos.credentials.saveGoogleAccount('owner', input);
    await ctx.auditLogger.log({
      actor: 'user',
      action: existing ? 'credential.google_updated' : 'credential.google_saved',
      target: 'google_account',
      payload: { emailMasked: googleAccount.emailMasked, hasPassword: googleAccount.hasPassword },
    });
    res.json({ googleAccount });
  });

  router.delete('/credentials/google', async (_req, res) => {
    const removed = ctx.repos.credentials.removeGoogleAccount('owner');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential.google_removed',
      target: 'google_account',
      payload: { removed },
    });
    res.json({ removed });
  });

  router.post('/credentials/google/test', async (_req, res) => {
    const result = await ctx.credentialBroker.testGoogleAccountSignIn('owner');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential.google_tested',
      target: 'google_account',
      payload: { outcome: result.outcome },
    });
    res.json({ result });
  });

  router.get('/credentials', (_req, res) => {
    const credentials = ctx.repos.credentials.listOtherSiteCredentials('owner');
    res.json({ credentials });
  });

  router.post('/credentials', async (req, res) => {
    const input = parseBody(siteCredentialInputSchema, req.body);
    ctx.auditLogger.registerSecretForRedaction(input.username);
    if (input.password) {
      ctx.auditLogger.registerSecretForRedaction(input.password);
    }
    const saved = ctx.repos.credentials.saveCredential('owner', input);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential.saved',
      target: saved.siteKey,
      payload: { domain: saved.domain, authType: saved.authType },
    });
    res.status(201).json({ credential: saved });
  });

  router.put('/credentials/:siteKey', async (req, res) => {
    const siteKey = String(req.params.siteKey);
    const input = parseBody(
      siteCredentialInputSchema,
      { ...(typeof req.body === 'object' && req.body !== null ? req.body : {}), siteKey },
    );
    ctx.auditLogger.registerSecretForRedaction(input.username);
    if (input.password) {
      ctx.auditLogger.registerSecretForRedaction(input.password);
    }
    const saved = ctx.repos.credentials.saveCredential('owner', input);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential.updated',
      target: saved.siteKey,
      payload: { domain: saved.domain, authType: saved.authType },
    });
    res.json({ credential: saved });
  });

  router.delete('/credentials/:siteKey', async (req, res) => {
    const siteKey = String(req.params.siteKey);
    const deleted = ctx.repos.credentials.deleteCredential('owner', siteKey);
    if (!deleted) throw new NotFoundError('Saved site credential not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential.deleted',
      target: siteKey,
    });
    res.json({ deleted: true });
  });

  router.delete('/credentials/:siteKey/session', async (req, res) => {
    const siteKey = String(req.params.siteKey);
    const cleared = ctx.repos.credentials.clearSessionState('owner', siteKey);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential.session_cleared',
      target: siteKey,
      payload: { cleared },
    });
    res.json({ cleared });
  });

  router.post('/credentials/:siteKey/reveal', async (req, res) => {
    const siteKey = String(req.params.siteKey);
    const body = parseBody(z.object({ passcode: z.string().min(1) }), req.body ?? {});
    if (!verifyPasscode(body.passcode, ctx.repos.settings)) {
      throw new ForbiddenError('Invalid dashboard passcode');
    }
    const revealed = await ctx.repos.credentials.withDecryptedCredential(
      'owner',
      siteKey,
      async (cred) => ({
        username: cred.username,
        password: cred.password,
      }),
    );
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential_vault.password_revealed',
      target: siteKey,
      payload: { hasPassword: Boolean(revealed.password) },
    });
    res.json(revealed);
  });

  router.post('/credentials/:siteKey/test', async (req, res) => {
    const siteKey = String(req.params.siteKey);
    const result = await ctx.credentialBroker.login({
      userId: 'owner',
      siteOrUrl: siteKey,
      headless: true,
    });
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'credential_vault.test_login',
      target: result.siteKey,
      payload: { outcome: result.outcome, domain: result.domain },
    });
    res.json({ result });
  });

  // Contacts discovery & manual management
  router.get('/jobs/:id/contacts', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const result = await ctx.contactDiscovery.discoverForJob(job, { skipNetwork: true });
    res.json(result);
  });

  router.post('/jobs/:id/contacts/discover', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const body = parseBody(z.object({ forceRefresh: z.boolean().optional() }), req.body ?? {});
    const result = await ctx.contactDiscovery.discoverForJob(job, {
      forceRefresh: body.forceRefresh ?? true,
    });
    res.json(result);
  });

  router.post('/contacts', async (req, res) => {
    const input = parseBody(manualContactInputSchema, req.body);
    const contact = await ctx.contactDiscovery.addManualContact(input);
    res.status(201).json({ contact });
  });

  // Suppression list management
  router.get('/suppression', (_req, res) => {
    res.json({ entries: ctx.repos.contacts.listSuppression() });
  });

  router.post('/suppression', async (req, res) => {
    const input = parseBody(suppressionInputSchema, req.body);
    const entry = ctx.repos.contacts.addSuppression(input);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'suppression.add',
      target: entry.emailOrDomain,
      payload: { reason: entry.reason },
    });
    res.status(201).json({ entry });
  });

  router.delete('/suppression/:id', async (req, res) => {
    const id = String(req.params.id);
    const deleted = ctx.repos.contacts.removeSuppression(id);
    if (!deleted) throw new NotFoundError('Suppression entry not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'suppression.remove',
      target: id,
    });
    res.json({ deleted: true });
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

  // Cover letter generator
  router.post('/jobs/:id/cover-letter', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const body = parseBody(z.object({ tone: outreachToneSchema.optional() }), req.body ?? {});
    const profile = ctx.repos.profile.getProfile();
    const score = ctx.repos.jobs.getLatestScore(id);
    const resumes = ctx.repos.profile.listResumes();
    const resume =
      (score?.resumeId ? resumes.find((r) => r.id === score.resumeId) : null) ??
      resumes.find((r) => r.isDefault) ??
      resumes[0] ??
      null;
    const allFacts = ctx.repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const companyFacts = ctx.repos.contacts.getCompanyByName(job.company)?.contextFacts ?? [];

    const result = await ctx.tailorService.generateCoverLetter({
      job,
      resume,
      profile,
      allFacts,
      requirements: score?.requirements,
      companyContext: companyFacts,
      tone: body.tone,
    });
    res.json(result);
  });

  // Outreach drafts, composition, editing, approval, and guarded sending
  router.get('/outreach', (_req, res) => {
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const mailPrefs = resolveMailPreferences(prefs);
    const todayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
    const sentToday = ctx.repos.mail.countSentOutreachSince(todayStart);

    const items = ctx.repos.mail.listOutreach().map((o) => ({
      ...o,
      job: ctx.repos.jobs.getById(o.jobId),
      events: ctx.repos.mail.listOutreachEvents(o.id),
    }));

    res.json({
      outreach: items,
      stats: {
        sentToday,
        dailyCap: mailPrefs.dailyOutreachCap,
        mailSendMode: mailPrefs.mailSendMode,
        pendingApprovalCount: items.filter((i) => i.status === 'pending_approval').length,
      },
    });
  });

  router.get('/jobs/:id/outreach', (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const items = ctx.repos.mail.listOutreachByJob(id).map((o) => ({
      ...o,
      events: ctx.repos.mail.listOutreachEvents(o.id),
    }));
    res.json({ outreach: items });
  });

  router.get('/outreach/:id', (req, res) => {
    const id = String(req.params.id);
    const item = ctx.repos.mail.getOutreach(id);
    if (!item) throw new NotFoundError('Outreach draft not found');
    const job = ctx.repos.jobs.getById(item.jobId);
    const events = ctx.repos.mail.listOutreachEvents(id);
    const facts = ctx.repos.profile.getFactsByIds(item.factIds);
    const companyContext = job
      ? (ctx.repos.contacts.getCompanyByName(job.company)?.contextFacts ?? [])
      : [];
    res.json({ outreach: item, job, events, facts, companyContext });
  });

  router.post('/jobs/:id/outreach', async (req, res) => {
    const id = String(req.params.id);
    const job = ctx.repos.jobs.getById(id);
    if (!job) throw new NotFoundError('Job not found');
    const body = parseBody(
      z.object({
        contactId: z.string().optional(),
        toEmail: z.string().email().optional(),
        templateId: z.string().optional(),
        kind: outreachKindSchema.optional(),
        tone: outreachToneSchema.optional(),
        customInstructions: z.string().max(1000).optional(),
        attachResume: z.boolean().optional(),
        attachCoverLetter: z.boolean().optional(),
        confirmedSensitiveContact: z.boolean().optional(),
      }),
      req.body ?? {},
    );
    if (!body.contactId && !body.toEmail) {
      throw new ValidationError('Either contactId or toEmail must be provided.');
    }

    const composed = await ctx.outreachService.composeOutreachEmail({
      job,
      contactId: body.contactId,
      toEmail: body.toEmail,
      templateId: body.templateId,
      kind: body.kind,
      tone: body.tone,
      customInstructions: body.customInstructions,
      attachResume: body.attachResume,
      attachCoverLetter: body.attachCoverLetter,
      confirmedSensitiveContact: body.confirmedSensitiveContact,
    });
    res.status(201).json({
      outreach: composed,
      subject: composed.subject,
      body: composed.body,
    });
  });

  router.patch('/outreach/:id', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({
        toEmail: z.string().email().optional(),
        subject: z.string().min(1).max(300).optional(),
        body: z.string().min(5).max(12000).optional(),
        tone: outreachToneSchema.optional(),
        coverLetterText: z.string().max(12000).optional(),
        confirmedSensitiveContact: z.boolean().optional(),
        attachments: z
          .array(
            z.object({
              kind: z.enum(['resume', 'cover_letter', 'other']),
              filename: z.string().min(1),
              filePath: z.string().min(1),
              sizeBytes: z.number().int().nonnegative().optional(),
            }),
          )
          .optional(),
      }),
      req.body,
    );
    const updated = await ctx.outreachService.updateOutreachDraft(id, body);
    res.json({ outreach: updated });
  });

  router.post('/outreach/:id/request-approval', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(z.object({ channel: z.string().optional() }), req.body ?? {});
    const updated = await ctx.outreachService.requestApproval(id, body.channel ?? 'dashboard');
    const job = ctx.repos.jobs.getById(updated.jobId);
    if (job) {
      const contact = updated.contactId
        ? ctx.repos.contacts.getContactById(updated.contactId)
        : null;
      await ctx.approvalManager.requestOutreachApproval(
        {
          outreachId: updated.id,
          job,
          toEmail: updated.toEmail,
          contactType: contact?.type,
          verifiedMx: contact?.verifiedMx,
          subject: updated.subject,
          bodyExcerpt: updated.body,
          attachments: updated.attachments.map((a) => a.filename),
          validationStatus: updated.validationStatus,
          violations: updated.violations,
          approvalHash: updated.approvalHash ?? '',
          previewBaseUrl: process.env.JOBPILOT_PUBLIC_URL ?? null,
        },
        body.channel,
      );
    }
    res.json({ outreach: updated });
  });

  router.post('/outreach/:id/decide', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(
      z.object({
        decision: z.enum(['approved', 'discarded']),
        sendImmediately: z.boolean().optional(),
      }),
      req.body,
    );
    let updated = await ctx.outreachService.decideOutreach(id, body.decision);
    if (body.decision === 'approved' && body.sendImmediately) {
      updated = await ctx.outreachService.sendOutreach(id);
    }
    res.json({ outreach: updated });
  });

  router.post('/outreach/:id/send', async (req, res) => {
    const id = String(req.params.id);
    const sent = await ctx.outreachService.sendOutreach(id);
    res.json({ outreach: sent });
  });

  router.post('/outreach/:id/follow-up', async (req, res) => {
    const id = String(req.params.id);
    const orig = ctx.repos.mail.getOutreach(id);
    if (!orig) throw new NotFoundError('Outreach record not found');
    const job = ctx.repos.jobs.getById(orig.jobId);
    if (!job) throw new NotFoundError('Job not found');
    const draft = await ctx.outreachService.composeOutreachEmail({
      job,
      contactId: orig.contactId ?? undefined,
      toEmail: orig.toEmail,
      kind: 'follow_up',
      tone: orig.tone,
      attachResume: false,
      attachCoverLetter: false,
      confirmedSensitiveContact: orig.confirmedSensitiveContact,
      inReplyToOutreach: orig,
    });
    res.status(201).json({ outreach: draft });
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
