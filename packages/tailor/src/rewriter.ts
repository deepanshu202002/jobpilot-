import path from 'node:path';
import {
  type Job,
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
import { renderPdfFromHtml } from './pdf.js';
import { renderCoverLetterHtml, renderResumeHtml } from './templates.js';
import { validateTailoredContent } from './validator.js';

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
      const doc = this.deps.jobRepo.createTailoredDocument({
        jobId: job.id,
        resumeId: resume.id,
        content: emptyContent,
        factIds: [],
        validationStatus: 'failed',
      });
      return {
        document: doc,
        violations: ['No verified profile facts exist yet; upload a resume or add facts first.'],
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

    if (validationPassed) {
      try {
        const resHtml = renderResumeHtml(finalContent, profile);
        const covHtml = renderCoverLetterHtml(finalContent, profile, job);
        resumePdfPath = await this.pdfRenderer(
          resHtml,
          path.join(this.deps.pdfsDir, `${job.id}-resume.pdf`),
        );
        coverLetterPdfPath = await this.pdfRenderer(
          covHtml,
          path.join(this.deps.pdfsDir, `${job.id}-cover-letter.pdf`),
        );
      } catch (err) {
        this.deps.eventBus?.emit({
          type: 'run.log',
          ts: new Date().toISOString(),
          runId: null,
          level: 'warn',
          stage: 'tailor',
          message: `PDF rendering skipped (${err instanceof Error ? err.message : String(err)}); HTML/JSON content saved.`,
        });
      }
    } else {
      this.deps.eventBus?.emit({
        type: 'run.log',
        ts: new Date().toISOString(),
        runId: null,
        level: 'error',
        stage: 'tailor',
        message: `Grounding validation failed for ${job.title} at ${job.company}: ${lastViolations.join('; ')}`,
      });
    }

    const document = this.deps.jobRepo.createTailoredDocument({
      jobId: job.id,
      resumeId: resume.id,
      resumePdfPath,
      coverLetterPdfPath,
      content: finalContent,
      factIds: finalValidation.citedFactIds,
      validationStatus: validationPassed ? 'passed' : 'failed',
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
}
