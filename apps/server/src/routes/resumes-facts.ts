import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { fileTypeFromBuffer } from 'file-type';
import multer from 'multer';
import { z } from 'zod';
import {
  type CandidateProfileInsight,
  FACT_KINDS,
  MAX_RESUME_BYTES,
  NotFoundError,
  ValidationError,
  candidateProfileInsightSchema,
  factInputSchema,
  factKindSchema,
} from '@jobpilot/shared';
import {
  buildIntelligentCandidateProfile,
  computeCandidateFingerprint,
  extractResumeText,
  factsFromParsedResume,
  parseResumeWithLlm,
} from '@jobpilot/rag';
import type { ServerContext } from '../context.js';
import { parseBody } from '../middleware.js';
import {
  decideLearningProposal,
  getSearchProfileUndoStack,
  listLearningProposals,
  undoSearchProfilePatch,
} from '../search-profile-learning.js';

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'resume.pdf';
}

function resolveInsideDir(baseDir: string, filename: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new ValidationError('Invalid file path');
  }
  return resolvedTarget;
}

export async function detectResumeKind(buffer: Buffer, originalname: string): Promise<'pdf' | 'docx'> {
  const ext = path.extname(originalname).toLowerCase();
  const detected = await fileTypeFromBuffer(buffer);

  if (
    detected?.mime === 'application/pdf' ||
    (ext === '.pdf' && buffer.subarray(0, 5).toString() === '%PDF-')
  ) {
    return 'pdf';
  }
  if (
    detected?.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    (detected?.ext === 'zip' && ext === '.docx')
  ) {
    return 'docx';
  }
  throw new ValidationError(
    'Unsupported or invalid resume file. Only genuine PDF (.pdf) and DOCX (.docx) files are accepted.',
  );
}

export async function parseAndStoreResumeBuffer(
  ctx: ServerContext,
  input: {
    buffer: Buffer;
    originalname: string;
    roleTag: string;
    label?: string;
    isDefault?: boolean;
    confirmFactsImmediately: boolean;
    provenanceChannel?: string;
  },
) {
  if (input.buffer.length === 0 || input.buffer.length > MAX_RESUME_BYTES) {
    throw new ValidationError('Resume file is empty or exceeds the maximum size limit.');
  }

  const fileKind = await detectResumeKind(input.buffer, input.originalname);
  const text = await extractResumeText(input.buffer, fileKind);

  const prefs = ctx.repos.profile.getProfile()?.preferences;
  const { parsed, usedFallback, errorReason } = await parseResumeWithLlm(text, ctx.llm, {
    localOnlyMode: prefs?.localOnlyMode,
  });

  const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${sanitizeFilename(
    input.originalname,
  )}`;
  const targetPath = resolveInsideDir(ctx.config.paths.resumesDir, safeName);
  fs.mkdirSync(ctx.config.paths.resumesDir, { recursive: true });
  fs.writeFileSync(targetPath, input.buffer);

  const existingResumes = ctx.repos.profile.listResumes();
  const resume = ctx.repos.profile.createResume({
    roleTag: input.roleTag.trim() || 'general',
    label: (
      input.label ?? path.basename(input.originalname, path.extname(input.originalname))
    ).trim(),
    filename: sanitizeFilename(input.originalname),
    filePath: targetPath,
    parsed,
    isDefault: Boolean(input.isDefault) || existingResumes.length === 0,
  });

  if (!ctx.repos.profile.getProfile() && (parsed.fullName || parsed.email)) {
    ctx.repos.profile.upsertProfile({
      fullName: parsed.fullName ?? 'Jobpilot User',
      email: parsed.email ?? '',
      phone: parsed.phone ?? '',
      location: parsed.location ?? '',
      links: {},
    });
  }

  const extractedFacts = factsFromParsedResume(parsed, resume.id);
  const createdFacts = [];
  const channel = input.provenanceChannel ?? 'dashboard';
  for (const factInput of extractedFacts) {
    const fact = ctx.repos.profile.createFact({
      ...factInput,
      provenanceSource: input.confirmFactsImmediately ? 'user_confirmed' : 'pending_confirmation',
      provenanceChannel: channel,
      provenanceActor: 'user',
      confirmedAt: input.confirmFactsImmediately ? new Date().toISOString() : null,
    });
    await ctx.factRetriever.embedAndStoreFact(fact.id, fact.text, prefs?.localOnlyMode);
    createdFacts.push(fact);
  }

  return {
    resume,
    createdFacts,
    usedFallback,
    errorReason,
  };
}

export function createResumesAndFactsRouter(ctx: ServerContext): Router {
  const router = Router();

  const buildAndCacheInsight = async (useLlm = true): Promise<CandidateProfileInsight> => {
    const profile = ctx.repos.profile.getProfile();
    const resumes = ctx.repos.profile.listResumes();
    const facts = ctx.repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const insight = await buildIntelligentCandidateProfile({
      resumes,
      facts,
      profile,
      llm: useLlm ? ctx.llm : undefined,
      localOnlyMode: profile?.preferences.localOnlyMode,
    });
    ctx.repos.settings.set('candidate_profile_insight', insight);
    return insight;
  };

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_RESUME_BYTES, files: 1 },
  });

  router.get('/resumes', (_req, res) => {
    res.json({ resumes: ctx.repos.profile.listResumes() });
  });

  router.post('/resumes', upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) {
      throw new ValidationError('Resume file is required (field name: "file")');
    }

    const meta = parseBody(
      z.object({
        roleTag: z.string().min(1).max(100),
        label: z.string().min(1).max(150).optional(),
        isDefault: z
          .union([z.boolean(), z.string().transform((v) => v === 'true')])
          .optional()
          .default(false),
      }),
      req.body,
    );

    const stored = await parseAndStoreResumeBuffer(ctx, {
      buffer: file.buffer,
      originalname: file.originalname,
      roleTag: meta.roleTag.trim(),
      label: meta.label,
      isDefault: meta.isDefault,
      confirmFactsImmediately: true,
      provenanceChannel: 'dashboard',
    });

    await ctx.auditLogger.log({
      actor: 'user',
      action: 'resume.upload',
      target: stored.resume.id,
      payload: {
        roleTag: stored.resume.roleTag,
        filename: stored.resume.filename,
        factsExtracted: stored.createdFacts.length,
        usedFallbackParser: stored.usedFallback,
      },
    });

    const insight = await buildAndCacheInsight(true).catch(() => null);

    res.status(201).json({
      resume: stored.resume,
      factsExtracted: stored.createdFacts.length,
      usedFallbackParser: stored.usedFallback,
      ...(insight ? { candidateInsight: insight } : {}),
      ...(stored.errorReason ? { parserError: stored.errorReason } : {}),
    });
  });

  router.patch('/resumes/:id', async (req, res) => {
    const body = parseBody(
      z.object({
        roleTag: z.string().min(1).max(100).optional(),
        label: z.string().min(1).max(150).optional(),
        isDefault: z.boolean().optional(),
      }),
      req.body,
    );
    const updated = ctx.repos.profile.updateResume(String(req.params.id), body);
    if (!updated) throw new NotFoundError('Resume not found');
    res.json({ resume: updated });
  });

  router.delete('/resumes/:id', async (req, res) => {
    const id = String(req.params.id);
    const existing = ctx.repos.profile.getResume(id);
    if (!existing) throw new NotFoundError('Resume not found');

    ctx.repos.profile.deleteFactsByResume(id);
    ctx.repos.profile.deleteResume(id);

    const resolvedBase = path.resolve(ctx.config.paths.resumesDir);
    const resolvedFile = path.resolve(existing.filePath);
    if (resolvedFile.startsWith(resolvedBase + path.sep) && fs.existsSync(resolvedFile)) {
      fs.unlinkSync(resolvedFile);
    }

    await ctx.auditLogger.log({
      actor: 'user',
      action: 'resume.delete',
      target: id,
    });
    res.json({ deleted: true });
  });

  router.post('/resumes/:id/reparse', async (req, res) => {
    const id = String(req.params.id);
    const existing = ctx.repos.profile.getResume(id);
    if (!existing) throw new NotFoundError('Resume not found');
    if (!fs.existsSync(existing.filePath)) {
      throw new NotFoundError('Stored resume file is missing from disk');
    }

    const buffer = fs.readFileSync(existing.filePath);
    const kind = await detectResumeKind(buffer, existing.filename);
    const text = await extractResumeText(buffer, kind);
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const { parsed, usedFallback, errorReason } = await parseResumeWithLlm(text, ctx.llm, {
      localOnlyMode: prefs?.localOnlyMode,
    });

    const updated = ctx.repos.profile.updateResume(id, { parsed });
    ctx.repos.profile.deleteFactsByResume(id);
    const extracted = factsFromParsedResume(parsed, id);
    for (const f of extracted) {
      const created = ctx.repos.profile.createFact(f);
      await ctx.factRetriever.embedAndStoreFact(created.id, created.text, prefs?.localOnlyMode);
    }

    const insight = await buildAndCacheInsight(true).catch(() => null);

    res.json({
      resume: updated,
      factsExtracted: extracted.length,
      usedFallbackParser: usedFallback,
      ...(insight ? { candidateInsight: insight } : {}),
      ...(errorReason ? { parserError: errorReason } : {}),
    });
  });

  // Intelligent CV profile & dynamic skill relationship insights
  router.get('/profile/intelligence', async (_req, res) => {
    const profile = ctx.repos.profile.getProfile();
    const resumes = ctx.repos.profile.listResumes();
    const facts = ctx.repos.profile.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const fp = computeCandidateFingerprint(resumes, facts, profile?.preferences);
    const cachedRaw = ctx.repos.settings.get<CandidateProfileInsight>('candidate_profile_insight');
    if (cachedRaw && cachedRaw.fingerprint === fp) {
      res.json({ insight: candidateProfileInsightSchema.parse(cachedRaw) });
      return;
    }
    const insight = await buildAndCacheInsight(false);
    res.json({ insight });
  });

  router.post('/profile/intelligence/refresh', async (_req, res) => {
    const insight = await buildAndCacheInsight(true);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'profile.intelligence.refresh',
      target: 'candidate_profile_insight',
      payload: {
        source: insight.source,
        demonstratedSkills: insight.demonstratedSkills.length,
        expandedRoles:
          insight.expandedRoles.direct.length +
          insight.expandedRoles.adjacent.length +
          insight.expandedRoles.emergingHybrid.length,
      },
    });
    res.json({ insight });
  });

  router.get('/profile/learned', (_req, res) => {
    const proposals = listLearningProposals(ctx);
    const undoAvailable = getSearchProfileUndoStack(ctx).length;
    res.json({ proposals, undoAvailable });
  });

  router.post('/profile/learned/:id/decide', async (req, res) => {
    const id = String(req.params.id);
    const body = parseBody(z.object({ decision: z.enum(['accepted', 'rejected']) }), req.body ?? {});
    const outcome = decideLearningProposal(ctx, id, body.decision);
    if (!outcome.proposal) throw new NotFoundError('Learned profile proposal not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: `profile.learned.${body.decision}`,
      target: id,
      payload: {
        field: outcome.proposal.field,
        proposedValue: outcome.proposal.proposedValue,
        appliedPatchSummary: outcome.appliedPatchSummary,
      },
    });
    res.json(outcome);
  });

  router.post('/profile/undo', async (_req, res) => {
    const undone = undoSearchProfilePatch(ctx);
    if (undone.undone) {
      await ctx.auditLogger.log({
        actor: 'user',
        action: 'profile.search_profile_undo',
        target: 'preferences',
      });
    }
    res.json(undone);
  });

  // Facts CRUD
  router.get('/facts', (req, res) => {
    const kindParam = typeof req.query.kind === 'string' ? req.query.kind : undefined;
    const kind =
      kindParam && FACT_KINDS.includes(kindParam as (typeof FACT_KINDS)[number])
        ? factKindSchema.parse(kindParam)
        : undefined;
    const facts = ctx.repos.profile.listFacts(kind).map(({ embedding: _e, ...rest }) => rest);
    res.json({ facts });
  });

  router.post('/facts', async (req, res) => {
    const input = parseBody(factInputSchema, req.body);
    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const fact = ctx.repos.profile.createFact(input);
    await ctx.factRetriever.embedAndStoreFact(fact.id, fact.text, prefs?.localOnlyMode);
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'fact.create',
      target: fact.id,
      payload: { kind: fact.kind },
    });
    res.status(201).json({ fact });
  });

  router.patch('/facts/:id', async (req, res) => {
    const id = String(req.params.id);
    const patch = parseBody(factInputSchema.partial(), req.body);
    const updated = ctx.repos.profile.updateFact(id, patch);
    if (!updated) throw new NotFoundError('Fact not found');
    if (patch.text) {
      const prefs = ctx.repos.profile.getProfile()?.preferences;
      await ctx.factRetriever.embedAndStoreFact(updated.id, updated.text, prefs?.localOnlyMode);
    }
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'fact.update',
      target: id,
    });
    res.json({ fact: updated });
  });

  router.delete('/facts/:id', async (req, res) => {
    const id = String(req.params.id);
    const ok = ctx.repos.profile.deleteFact(id);
    if (!ok) throw new NotFoundError('Fact not found');
    await ctx.auditLogger.log({
      actor: 'user',
      action: 'fact.delete',
      target: id,
    });
    res.json({ deleted: true });
  });

  return router;
}
