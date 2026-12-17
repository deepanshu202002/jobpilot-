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

async function detectResumeKind(buffer: Buffer, originalname: string): Promise<'pdf' | 'docx'> {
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

    const fileKind = await detectResumeKind(file.buffer, file.originalname);
    const text = await extractResumeText(file.buffer, fileKind);

    const prefs = ctx.repos.profile.getProfile()?.preferences;
    const { parsed, usedFallback, errorReason } = await parseResumeWithLlm(text, ctx.llm, {
      localOnlyMode: prefs?.localOnlyMode,
    });

    const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${sanitizeFilename(
      file.originalname,
    )}`;
    const targetPath = resolveInsideDir(ctx.config.paths.resumesDir, safeName);
    fs.mkdirSync(ctx.config.paths.resumesDir, { recursive: true });
    fs.writeFileSync(targetPath, file.buffer);

    const existingResumes = ctx.repos.profile.listResumes();
    const resume = ctx.repos.profile.createResume({
      roleTag: meta.roleTag.trim(),
      label: (
        meta.label ?? path.basename(file.originalname, path.extname(file.originalname))
      ).trim(),
      filename: sanitizeFilename(file.originalname),
      filePath: targetPath,
      parsed,
      isDefault: meta.isDefault || existingResumes.length === 0,
    });

    // Populate initial profile fields if profile does not exist yet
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
    for (const factInput of extractedFacts) {
      const fact = ctx.repos.profile.createFact(factInput);
      await ctx.factRetriever.embedAndStoreFact(fact.id, fact.text, prefs?.localOnlyMode);
      createdFacts.push(fact);
    }

    await ctx.auditLogger.log({
      actor: 'user',
      action: 'resume.upload',
      target: resume.id,
      payload: {
        roleTag: resume.roleTag,
        filename: resume.filename,
        factsExtracted: createdFacts.length,
        usedFallbackParser: usedFallback,
      },
    });

    const insight = await buildAndCacheInsight(true).catch(() => null);

    res.status(201).json({
      resume,
      factsExtracted: createdFacts.length,
      usedFallbackParser: usedFallback,
      ...(insight ? { candidateInsight: insight } : {}),
      ...(errorReason ? { parserError: errorReason } : {}),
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
