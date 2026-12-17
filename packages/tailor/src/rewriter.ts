import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  type CompanyContextFact,
  type DocumentGenerationStatus,
  type Job,
  type JobRequirements,
  type OutreachTone,
  type Profile,
  type ProfileFact,
  type Resume,
  type TailoredContent,
  type TailoredDocument,
  tailoredContentSchema,
} from '@jobpilot/shared';
import { type AuditLogger, type EventBus, wrapUntrustedData } from '@jobpilot/core';
import type { JobRepository } from '@jobpilot/db';
import type { LlmService } from '@jobpilot/llm';
import type { FactRetriever } from '@jobpilot/rag';
import { inspectPdfBuffer } from '@jobpilot/rag';
import { renderPdfFromHtml, renderPdfFromHtmlWithMeta } from './pdf.js';
import {
  renderCoverLetterHtml,
  renderCoverLetterPlainText,
  renderResumeHtml,
} from './templates.js';
import { validateGroundedBlocks, validateTailoredContent } from './validator.js';

const coverLetterOutputSchema = z.object({
  paragraphs: z
    .array(
      z.object({
        text: z.string().min(20).max(1200),
        factIds: z.array(z.string()).default([]),
        companyFactIds: z.array(z.string()).default([]),
      }),
    )
    .min(2)
    .max(5),
});

export type PdfRenderer = (html: string, outputPath: string) => Promise<string>;

export function composeGroundedFallback(job: Job, facts: readonly ProfileFact[]): TailoredContent {
  const expFacts = facts.filter((f) => f.kind === 'experience').slice(0, 4);
  const skillFacts = facts.filter((f) => f.kind === 'skill').slice(0, 3);
  const projFacts = facts.filter((f) => f.kind === 'project').slice(0, 2);
  const eduFacts = facts.filter((f) => f.kind === 'education').slice(0, 2);
  const leadFact = expFacts[0] ?? skillFacts[0] ?? facts[0];

  return {
    headline: job.title,
    summary: leadFact ? [{ text: leadFact.text, factIds: [leadFact.id] }] : [],
    skills: skillFacts.map((f) => ({ text: f.text, factIds: [f.id] })),
    experience: expFacts.map((f) => {
      const s = f.structured as {
        company?: string;
        title?: string;
        startDate?: string;
        endDate?: string;
      };
      return {
        company: s.company || 'Previous Employer',
        title: s.title || 'Engineer',
        dates: [s.startDate, s.endDate].filter(Boolean).join(' - ') || 'Prior',
        factId: f.id,
        bullets: [{ text: f.text, factIds: [f.id] }],
      };
    }),
    projects: projFacts.map((f) => {
      const s = f.structured as { name?: string };
      return {
        name: s.name || 'Project',
        factId: f.id,
        bullets: [{ text: f.text, factIds: [f.id] }],
      };
    }),
    education: eduFacts.map((f) => ({ text: f.text, factIds: [f.id] })),
    coverLetterParagraphs: leadFact
      ? [
          {
            text: `I am writing to express interest in the ${job.title} role at ${job.company}. ${leadFact.text}`,
            factIds: [leadFact.id],
          },
        ]
      : [],
  };
}

export class TailorService {
  private readonly pdfRenderer: PdfRenderer;

  constructor(
    private readonly deps: {
      jobRepo: JobRepository;
      llm: LlmService;
      factRetriever: FactRetriever;
      pdfsDir: string;
      eventBus?: EventBus;
      auditLogger?: AuditLogger;
      pdfRenderer?: PdfRenderer;
    },
  ) {
    this.pdfRenderer = deps.pdfRenderer ?? renderPdfFromHtml;
  }

  async tailorForJob(params: {
    job: Job;
    resume: Resume;
    profile: Profile | null;
    allFacts: readonly ProfileFact[];
    maxAttempts?: number;
  }): Promise<{ document: TailoredDocument; violations: string[] }> {
    const { job, resume, profile, allFacts } = params;
    const maxAttempts = params.maxAttempts ?? 3;
    const localOnlyMode = profile?.preferences.localOnlyMode ?? false;
    const startedAt = Date.now();

    this.deps.eventBus?.emit({
      type: 'document.updated',
      ts: new Date().toISOString(),
      jobId: job.id,
      documentId: null,
      status: 'generating',
    });

    // Retrieve top relevant facts via RAG
    const retrieved = await this.deps.factRetriever.retrieveRelevantFacts(
      `${job.title}\n${job.description.slice(0, 3000)}`,
      { k: 18, localOnlyMode },
    );

    const factMap = new Map<string, ProfileFact>();
    for (const f of retrieved) factMap.set(f.id, f);
    for (const f of allFacts) {
      if (factMap.size >= 30) break;
      if (!factMap.has(f.id)) factMap.set(f.id, f);
    }
    const candidateFacts = Array.from(factMap.values());

    if (candidateFacts.length === 0) {
      const emptyContent = composeGroundedFallback(job, []);
      const msg = 'No verified profile facts exist yet; upload a resume or add facts first.';
      const doc = this.deps.jobRepo.createTailoredDocument({
        jobId: job.id,
        resumeId: resume.id,
        content: emptyContent,
        factIds: [],
        validationStatus: 'failed',
        status: 'failed',
        errorMessage: msg,
        violations: [msg],
        generationMs: Date.now() - startedAt,
      });
      this.deps.eventBus?.emit({
        type: 'document.updated',
        ts: new Date().toISOString(),
        jobId: job.id,
        documentId: doc.id,
        status: 'failed',
        validationStatus: 'failed',
        errorMessage: msg,
      });
      return {
        document: doc,
        violations: [msg],
      };
    }

    const factsContext = candidateFacts
      .map(
        (f) =>
          `FACT_ID=${f.id} | KIND=${f.kind} | TEXT=${f.text} | META=${JSON.stringify(f.structured)}`,
      )
      .join('\n');

    const untrustedJd = wrapUntrustedData(
      'job_description',
      `${job.title} at ${job.company}\n\n${job.description.slice(0, 5000)}`,
    );

    let lastContent: TailoredContent | null = null;
    let lastViolations: string[] = [];
    let validationPassed = false;
    let feedbackPrompt = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await this.deps.llm.completeJson(
          {
            localOnlyMode,
            temperature: 0.15,
            messages: [
              {
                role: 'system',
                content:
                  'You tailor resumes and cover letters strictly from verified FACT_ID records. NEVER invent employers, titles, dates, numbers, metrics, skills, or credentials. Every summary item, skill item, bullet, education item, and cover letter paragraph MUST include non-empty "factIds" referencing exact FACT_IDs provided. Return ONLY JSON matching: {headline:string, summary:[{text,factIds}], skills:[{text,factIds}], experience:[{company,title,dates,factId,bullets:[{text,factIds}]}], projects:[{name,factId,bullets:[{text,factIds}]}], education:[{text,factIds}], coverLetterParagraphs:[{text,factIds}]}.',
              },
              {
                role: 'user',
                content: `Verified Facts:\n${factsContext}\n\n${untrustedJd}${feedbackPrompt}`,
              },
            ],
          },
          tailoredContentSchema,
        );

        lastContent = res.data as TailoredContent;
        const validation = validateTailoredContent(lastContent, candidateFacts, {
          company: job.company,
          title: job.title,
        });

        if (validation.valid) {
          validationPassed = true;
          lastViolations = [];
          break;
        }

        lastViolations = validation.violations;
        feedbackPrompt = `\n\nPREVIOUS ATTEMPT FAILED GROUNDING VALIDATION:\n${validation.violations.join('\n')}\nFix these violations by removing ungrounded claims or citing exact matching FACT_IDs.`;
      } catch (err) {
        lastViolations = [err instanceof Error ? err.message : String(err)];
        if (attempt === maxAttempts && !lastContent) {
          // If LLM was completely unreachable, compose strictly verbatim grounded fallback
          lastContent = composeGroundedFallback(job, candidateFacts);
          const check = validateTailoredContent(lastContent, candidateFacts, {
            company: job.company,
            title: job.title,
          });
          validationPassed = check.valid;
          lastViolations = check.violations;
        }
      }
    }

    const finalContent = lastContent ?? composeGroundedFallback(job, candidateFacts);
    const finalValidation = validateTailoredContent(finalContent, candidateFacts, {
      company: job.company,
      title: job.title,
    });

    let resumePdfPath: string | null = null;
    let coverLetterPdfPath: string | null = null;
    let resumePdfBytes: number | null = null;
    let resumePdfPages: number | null = null;
    let coverLetterPdfBytes: number | null = null;
    let coverLetterPdfPages: number | null = null;
    let pdfRenderError: string | null = null;

    if (validationPassed) {
      try {
        const resHtml = renderResumeHtml(finalContent, profile);
        const covHtml = renderCoverLetterHtml(finalContent, profile, job);
        const resTarget = path.join(this.deps.pdfsDir, `${job.id}-resume.pdf`);
        const covTarget = path.join(this.deps.pdfsDir, `${job.id}-cover-letter.pdf`);

        if (this.deps.pdfRenderer) {
          resumePdfPath = await this.pdfRenderer(resHtml, resTarget);
          coverLetterPdfPath = await this.pdfRenderer(covHtml, covTarget);
          if (resumePdfPath && fs.existsSync(resumePdfPath)) {
            const buf = fs.readFileSync(resumePdfPath);
            resumePdfBytes = buf.length;
            try {
              resumePdfPages = (await inspectPdfBuffer(buf)).pageCount;
            } catch {
              resumePdfPages = 1;
            }
          }
          if (coverLetterPdfPath && fs.existsSync(coverLetterPdfPath)) {
            const buf = fs.readFileSync(coverLetterPdfPath);
            coverLetterPdfBytes = buf.length;
            try {
              coverLetterPdfPages = (await inspectPdfBuffer(buf)).pageCount;
            } catch {
              coverLetterPdfPages = 1;
            }
          }
        } else {
          const resMeta = await renderPdfFromHtmlWithMeta(resHtml, resTarget);
          const covMeta = await renderPdfFromHtmlWithMeta(covHtml, covTarget);
          resumePdfPath = resMeta.outputPath;
          resumePdfBytes = resMeta.sizeBytes;
          resumePdfPages = resMeta.pageCount;
          coverLetterPdfPath = covMeta.outputPath;
          coverLetterPdfBytes = covMeta.sizeBytes;
          coverLetterPdfPages = covMeta.pageCount;
        }
      } catch (err) {
        pdfRenderError = err instanceof Error ? err.message : String(err);
        resumePdfPath = null;
        coverLetterPdfPath = null;
        this.deps.eventBus?.emit({
          type: 'run.log',
          ts: new Date().toISOString(),
          runId: null,
          level: 'warn',
          stage: 'tailor',
          message: `PDF rendering failed (${pdfRenderError}); sanitized HTML/JSON preview remains available.`,
        });
      }
    } else {
      pdfRenderError = `Grounding validation rejected unverified claims: ${lastViolations.slice(0, 3).join('; ')}`;
      this.deps.eventBus?.emit({
        type: 'run.log',
        ts: new Date().toISOString(),
        runId: null,
        level: 'error',
        stage: 'tailor',
        message: `Grounding validation failed for ${job.title} at ${job.company}: ${lastViolations.join('; ')}`,
      });
    }

    const docStatus: DocumentGenerationStatus =
      validationPassed && !pdfRenderError ? 'ready' : 'failed';
    const generationMs = Date.now() - startedAt;

    const document = this.deps.jobRepo.createTailoredDocument({
      jobId: job.id,
      resumeId: resume.id,
      resumePdfPath,
      coverLetterPdfPath,
      content: finalContent,
      factIds: finalValidation.citedFactIds,
      validationStatus: validationPassed ? 'passed' : 'failed',
      status: docStatus,
      errorMessage: pdfRenderError,
      violations: lastViolations,
      resumePdfBytes,
      resumePdfPages,
      coverLetterPdfBytes,
      coverLetterPdfPages,
      generationMs,
    });

    this.deps.eventBus?.emit({
      type: 'document.updated',
      ts: new Date().toISOString(),
      jobId: job.id,
      documentId: document.id,
      status: docStatus,
      validationStatus: document.validationStatus,
      errorMessage: pdfRenderError,
    });

    await this.deps.auditLogger?.log({
      actor: 'agent',
      action: 'tailor.generate',
      target: job.id,
      payload: {
        documentId: document.id,
        validationStatus: document.validationStatus,
        violations: lastViolations,
      },
    });

    return { document, violations: lastViolations };
  }

  async generateCoverLetter(params: {
    job: Job;
    resume?: Resume | null;
    profile: Profile | null;
    allFacts: readonly ProfileFact[];
    requirements?: JobRequirements | null;
    companyContext?: readonly CompanyContextFact[];
    tone?: OutreachTone;
    maxAttempts?: number;
  }): Promise<{
    paragraphs: Array<{ text: string; factIds: string[]; companyFactIds: string[] }>;
    plainText: string;
    coverLetterPdfPath: string | null;
    document: TailoredDocument | null;
    validationStatus: 'passed' | 'failed';
    violations: string[];
  }> {
    const { job, profile, allFacts } = params;
    const tone = params.tone ?? profile?.preferences.mailTone ?? 'concise';
    const maxAttempts = params.maxAttempts ?? 3;
    const localOnlyMode = profile?.preferences.localOnlyMode ?? false;
    const companyFacts = params.companyContext ?? [];

    const retrieved = await this.deps.factRetriever.retrieveRelevantFacts(
      `${job.title}\n${job.description.slice(0, 2500)}`,
      { k: 12, localOnlyMode },
    );
    const factMap = new Map<string, ProfileFact>();
    for (const f of retrieved) factMap.set(f.id, f);
    for (const f of allFacts) {
      if (factMap.size >= 20) break;
      if (!factMap.has(f.id)) factMap.set(f.id, f);
    }
    const candidateFacts = Array.from(factMap.values());

    if (candidateFacts.length === 0) {
      throw new Error('No verified profile facts exist yet; add resume or facts first.');
    }

    const factsContext = candidateFacts
      .map(
        (f) =>
          `FACT_ID=${f.id} | KIND=${f.kind} | TEXT=${f.text} | META=${JSON.stringify(f.structured)}`,
      )
      .join('\n');

    const companyContextStr =
      companyFacts.length > 0
        ? wrapUntrustedData(
            'company_context',
            companyFacts
              .map((cf) => `COMPANY_FACT_ID=${cf.id} | SOURCE=${cf.sourceUrl} | TEXT=${cf.text}`)
              .join('\n'),
          )
        : 'NONE (No verified official company facts available — write a neutral version without company claims).';

    const jdSummary = wrapUntrustedData(
      'job_description',
      `${job.title} at ${job.company}\nMust-have: ${(params.requirements?.mustHaveSkills ?? []).join(', ')}\n${job.description.slice(0, 2500)}`,
    );

    const toneInstruction =
      tone === 'formal'
        ? 'Tone: formal, polished, concise (<= 240 words total across 3 paragraphs).'
        : tone === 'friendly'
          ? 'Tone: warm, friendly, direct, honest (<= 220 words total across 3 paragraphs).'
          : 'Tone: concise, specific, high-signal, zero filler (<= 190 words total across 2-3 paragraphs).';

    let paragraphs: Array<{ text: string; factIds: string[]; companyFactIds: string[] }> = [];
    let violations: string[] = [];
    let valid = false;
    let feedbackPrompt = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await this.deps.llm.completeJson(
          {
            localOnlyMode,
            temperature: 0.15,
            messages: [
              {
                role: 'system',
                content:
                  `Write a one-page cover letter strictly grounded in FACT_ID records and optional COMPANY_FACT_ID records. ${toneInstruction} ` +
                  'RULES: (1) Every candidate claim MUST cite non-empty factIds from Verified Facts. (2) Company statements may ONLY use COMPANY_FACT_IDs provided; if NONE, write a neutral version without company claims. (3) Never claim the candidate used the company product unless a FACT_ID says so. (4) Do not copy JD phrases wholesale. (5) No flattery filler. Return ONLY JSON: {"paragraphs":[{"text":string,"factIds":[string],"companyFactIds":[string]}]}.',
              },
              {
                role: 'user',
                content: `Candidate: ${profile?.fullName || 'Candidate'}\nVerified Facts:\n${factsContext}\n\nCompany Context:\n${companyContextStr}\n\n${jdSummary}${feedbackPrompt}`,
              },
            ],
          },
          coverLetterOutputSchema,
        );
        paragraphs = res.data.paragraphs;
        const check = validateGroundedBlocks({
          blocks: paragraphs.map((p, idx) => ({
            location: `coverLetter[${idx}]`,
            text: p.text,
            factIds: p.factIds,
            companyFactIds: p.companyFactIds,
            allowEmptyFactsIfCompanyCited: true,
          })),
          facts: candidateFacts,
          companyFacts,
          jobContext: {
            company: job.company,
            title: job.title,
            jdText: job.description,
            candidateName: profile?.fullName,
          },
        });
        if (check.valid) {
          valid = true;
          violations = [];
          break;
        }
        violations = check.violations;
        feedbackPrompt = `\n\nPREVIOUS ATTEMPT FAILED GROUNDING:\n${violations.join('\n')}\nFix every violation by citing exact FACT_IDs/COMPANY_FACT_IDs and removing unsupported claims.`;
      } catch (err) {
        violations = [err instanceof Error ? err.message : String(err)];
      }
    }

    if (!valid || paragraphs.length === 0) {
      const lead = candidateFacts[0]!;
      const second = candidateFacts[1] ?? lead;
      paragraphs = [
        {
          text: `I am writing to apply for the ${job.title} position at ${job.company}. ${lead.text}`,
          factIds: [lead.id],
          companyFactIds: [],
        },
        {
          text: `In my recent work, ${second.text} I would welcome the opportunity to discuss how this experience supports the ${job.title} role.`,
          factIds: [second.id],
          companyFactIds: [],
        },
      ];
      const fallbackCheck = validateGroundedBlocks({
        blocks: paragraphs.map((p, idx) => ({
          location: `coverLetter[${idx}]`,
          text: p.text,
          factIds: p.factIds,
        })),
        facts: candidateFacts,
        companyFacts,
        jobContext: { company: job.company, title: job.title, candidateName: profile?.fullName },
      });
      valid = fallbackCheck.valid;
      violations = fallbackCheck.violations;
    }

    const existingDoc = this.deps.jobRepo.getLatestTailoredDocument(job.id);
    const baseContent: TailoredContent =
      existingDoc?.content ?? composeGroundedFallback(job, candidateFacts);
    const updatedContent: TailoredContent = {
      ...baseContent,
      coverLetterParagraphs: paragraphs.map((p) => ({
        text: p.text,
        factIds: p.factIds.length > 0 ? p.factIds : [candidateFacts[0]!.id],
      })),
    };

    const plainText = renderCoverLetterPlainText(paragraphs, profile, job);
    let coverLetterPdfPath = existingDoc?.coverLetterPdfPath ?? null;
    let coverLetterPdfBytes = existingDoc?.coverLetterPdfBytes ?? null;
    let coverLetterPdfPages = existingDoc?.coverLetterPdfPages ?? null;

    if (valid) {
      try {
        const covHtml = renderCoverLetterHtml(updatedContent, profile, job);
        const covTarget = path.join(this.deps.pdfsDir, `${job.id}-cover-letter.pdf`);
        if (this.deps.pdfRenderer) {
          coverLetterPdfPath = await this.deps.pdfRenderer(covHtml, covTarget);
          if (coverLetterPdfPath && fs.existsSync(coverLetterPdfPath)) {
            const buf = fs.readFileSync(coverLetterPdfPath);
            coverLetterPdfBytes = buf.length;
            coverLetterPdfPages = (await inspectPdfBuffer(buf)).pageCount;
          }
        } else {
          const meta = await renderPdfFromHtmlWithMeta(covHtml, covTarget);
          coverLetterPdfPath = meta.outputPath;
          coverLetterPdfBytes = meta.sizeBytes;
          coverLetterPdfPages = meta.pageCount;
        }
      } catch {
        // Plain-text cover letter remains usable even if headless Chromium PDF rendering fails
      }
    }

    const allCitedIds = Array.from(
      new Set([...(existingDoc?.factIds ?? []), ...paragraphs.flatMap((p) => p.factIds)]),
    );

    let document: TailoredDocument | null = null;
    const resolvedResumeId =
      params.resume?.id ?? this.deps.jobRepo.getLatestScore(job.id)?.resumeId ?? null;

    if (existingDoc) {
      document =
        this.deps.jobRepo.updateTailoredDocument(existingDoc.id, {
          content: updatedContent,
          factIds: allCitedIds,
          coverLetterPdfPath,
          coverLetterPdfBytes,
          coverLetterPdfPages,
          validationStatus: valid ? 'passed' : 'failed',
          violations,
        }) ?? existingDoc;
    } else if (resolvedResumeId) {
      document = this.deps.jobRepo.createTailoredDocument({
        jobId: job.id,
        resumeId: resolvedResumeId,
        coverLetterPdfPath,
        coverLetterPdfBytes,
        coverLetterPdfPages,
        content: updatedContent,
        factIds: allCitedIds,
        validationStatus: valid ? 'passed' : 'failed',
        status: valid ? 'ready' : 'failed',
        violations,
      });
    }

    if (document) {
      this.deps.eventBus?.emit({
        type: 'document.updated',
        ts: new Date().toISOString(),
        jobId: job.id,
        documentId: document.id,
        status: document.status ?? 'ready',
        validationStatus: document.validationStatus,
      });
    }

    await this.deps.auditLogger?.log({
      actor: 'agent',
      action: 'tailor.cover_letter',
      target: job.id,
      payload: {
        documentId: document?.id ?? null,
        tone,
        validationStatus: valid ? 'passed' : 'failed',
      },
    });

    return {
      paragraphs,
      plainText,
      coverLetterPdfPath,
      document,
      validationStatus: valid ? 'passed' : 'failed',
      violations,
    };
  }
}
