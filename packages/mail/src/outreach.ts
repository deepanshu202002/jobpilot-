import crypto from 'node:crypto';
import { z } from 'zod';
import {
  type CompanyContextFact,
  ConflictError,
  type GroundingCitation,
  type Job,
  NotFoundError,
  type Outreach,
  type OutreachAttachment,
  type OutreachKind,
  type OutreachTone,
  PolicyViolationError,
  type ProfileFact,
  ValidationError,
  resolveMailPreferences,
} from '@jobpilot/shared';
import {
  type AuditLogger,
  DEFAULT_EMAIL_SEND_WINDOWS_IST,
  type EventBus,
  type PolicyGuard,
  wrapUntrustedData,
} from '@jobpilot/core';
import type {
  ContactsRepository,
  JobRepository,
  MailRepository,
  ProfileRepository,
} from '@jobpilot/db';
import type { LlmService } from '@jobpilot/llm';
import type { FactRetriever } from '@jobpilot/rag';
import {
  type TailorService,
  formatAtsFilename,
  validateGroundedBlocks,
  verifyPdfAttachment,
} from '@jobpilot/tailor';
import type { GmailClient } from './gmail-client.js';

const composedOutreachSchema = z.object({
  subjectOptions: z.array(z.string().min(3).max(240)).min(1).max(4),
  sentences: z
    .array(
      z.object({
        text: z.string().min(5).max(1200),
        factIds: z.array(z.string()).default([]),
        companyFactIds: z.array(z.string()).default([]),
      }),
    )
    .min(1)
    .max(10),
});

export function computeApprovalHash(params: {
  toEmail: string;
  subject: string;
  body: string;
  attachments: readonly OutreachAttachment[];
  kind: OutreachKind;
}): string {
  const canonical = JSON.stringify({
    toEmail: params.toEmail.trim().toLowerCase(),
    subject: params.subject.trim(),
    body: params.body.trim(),
    kind: params.kind,
    attachments: params.attachments.map((a) => ({
      kind: a.kind,
      filename: a.filename,
      filePath: a.filePath,
    })),
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function validateOutreachEmail(params: {
  subject: string;
  body: string;
  sentences?: ReadonlyArray<{ text: string; factIds: string[]; companyFactIds?: string[] }>;
  facts: readonly ProfileFact[];
  companyFacts?: readonly CompanyContextFact[];
  job: Pick<Job, 'company' | 'title' | 'description'>;
  candidateName?: string;
  kind: OutreachKind;
  allowUnattributedEdit?: boolean;
}): {
  valid: boolean;
  violations: string[];
  citedFactIds: string[];
  citedCompanyFactIds: string[];
} {
  const violations: string[] = [];

  if (params.kind === 'application' && /^\s*(re|fwd?)\s*:/i.test(params.subject)) {
    violations.push('Initial application subject cannot use a deceptive "Re:" or "Fwd:" prefix.');
  }

  if (
    /<img\b|display\s*:\s*none|visibility\s*:\s*hidden|[\u200B-\u200D\uFEFF]/i.test(params.body) ||
    /https?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly)\//i.test(params.body)
  ) {
    violations.push('Body cannot contain tracking pixels, hidden text, or link shorteners.');
  }

  if (
    /\b(dream company|passionate rockstar|10x ninja|world-class visionary|synergize)\b/i.test(
      params.body,
    )
  ) {
    violations.push('Avoid flattery filler phrases; keep the email specific and honest.');
  }

  const blocks =
    params.sentences && params.sentences.length > 0
      ? params.sentences.map((s, idx) => ({
          location: `email[${idx}]`,
          text: s.text,
          factIds: s.factIds,
          companyFactIds: s.companyFactIds ?? [],
          allowEmptyFactsIfCompanyCited: true,
        }))
      : [
          {
            location: 'email.body',
            text: params.body,
            factIds: params.facts.map((f) => f.id),
            companyFactIds: (params.companyFacts ?? []).map((cf) => cf.id),
            allowEmptyFactsIfCompanyCited: true,
          },
        ];

  if (params.allowUnattributedEdit && params.facts.length === 0) {
    // Allow user edits even if no facts exist yet, while still checking product/shortener/subject rules
    return {
      valid: violations.length === 0,
      violations,
      citedFactIds: [],
      citedCompanyFactIds: [],
    };
  }

  const grounded = validateGroundedBlocks({
    blocks,
    facts: params.facts,
    companyFacts: params.companyFacts,
    jobContext: {
      company: params.job.company,
      title: params.job.title,
      jdText: params.job.description,
      candidateName: params.candidateName,
    },
  });

  // For user edits without sentence-level citations, validate metrics/entities against all facts
  const filteredViolations = params.allowUnattributedEdit
    ? grounded.violations.filter((v) => !v.includes('missing factIds citation'))
    : grounded.violations;

  violations.push(...filteredViolations);
  return {
    valid: violations.length === 0,
    violations,
    citedFactIds: grounded.citedFactIds,
    citedCompanyFactIds: grounded.citedCompanyFactIds ?? [],
  };
}

function buildSignatureBlock(params: {
  candidateName: string;
  phone?: string;
  linkedIn?: string;
  customSignature?: string;
  includePhone: boolean;
  includeLinkedIn: boolean;
}): string {
  if (params.customSignature && params.customSignature.trim().length > 0) {
    return params.customSignature.trim();
  }
  const lines = [params.candidateName];
  if (params.includePhone && params.phone?.trim()) {
    lines.push(params.phone.trim());
  }
  if (params.includeLinkedIn && params.linkedIn?.trim()) {
    lines.push(params.linkedIn.trim());
  }
  return lines.join('\n');
}

function renderTemplatePlaceholders(
  raw: string,
  vars: {
    name: string;
    role: string;
    title: string;
    company: string;
    projectHighlight: string;
    facts: string;
  },
): string {
  return raw
    .replace(/\{\{\s*name\s*\}\}/gi, vars.name)
    .replace(/\{\{\s*role\s*\}\}/gi, vars.role)
    .replace(/\{\{\s*title\s*\}\}/gi, vars.title)
    .replace(/\{\{\s*company\s*\}\}/gi, vars.company)
    .replace(/\{\{\s*project[_\s]highlight\s*\}\}/gi, vars.projectHighlight)
    .replace(/\{\{\s*facts\s*\}\}/gi, vars.facts);
}

export class OutreachService {
  private readonly sendDelayFn: () => Promise<void>;

  constructor(
    private readonly deps: {
      mailRepo: MailRepository;
      jobRepo: JobRepository;
      profileRepo: ProfileRepository;
      contactsRepo?: ContactsRepository;
      factRetriever: FactRetriever;
      policyGuard: PolicyGuard;
      auditLogger: AuditLogger;
      gmail: GmailClient;
      llm?: LlmService;
      eventBus?: EventBus;
      tailorService?: TailorService;
      pdfsDir?: string;
      sendDelayFn?: () => Promise<void>;
    },
  ) {
    this.sendDelayFn =
      deps.sendDelayFn ??
      (() => {
        const delayMs = 1500 + Math.floor(Math.random() * 3000);
        return new Promise((r) => setTimeout(r, delayMs));
      });
  }

  async draftRecruiterOutreach(params: {
    job: Job;
    toEmail: string;
    templateId?: string;
    customInstructions?: string;
  }): Promise<{ outreach: Outreach; subject: string; body: string }> {
    const composed = await this.composeOutreachEmail({
      job: params.job,
      toEmail: params.toEmail,
      templateId: params.templateId,
      customInstructions: params.customInstructions,
      attachResume: false,
      attachCoverLetter: false,
      confirmedSensitiveContact: true,
    });
    return {
      outreach: composed,
      subject: composed.subject,
      body: composed.body,
    };
  }

  async composeOutreachEmail(params: {
    job: Job;
    contactId?: string;
    toEmail?: string;
    templateId?: string;
    kind?: OutreachKind;
    tone?: OutreachTone;
    customInstructions?: string;
    attachResume?: boolean;
    attachCoverLetter?: boolean;
    confirmedSensitiveContact?: boolean;
    companyContext?: readonly CompanyContextFact[];
    inReplyToOutreach?: Outreach;
  }): Promise<Outreach> {
    const profile = this.deps.profileRepo.getProfile();
    const prefs = profile?.preferences;
    const mailPrefs = resolveMailPreferences(prefs);
    const kind = params.kind ?? 'application';
    const tone = params.tone ?? mailPrefs.mailTone;

    const contact = params.contactId
      ? (this.deps.contactsRepo?.getContactById(params.contactId) ?? null)
      : null;
    const toEmail = (contact?.email ?? params.toEmail ?? '').trim().toLowerCase();
    if (!toEmail) {
      throw new ValidationError('A recipient contact or email address is required.');
    }

    const companyBlocked = (prefs?.blockedCompanies ?? []).some(
      (b) => b.trim().toLowerCase() === params.job.company.trim().toLowerCase(),
    );
    if (companyBlocked) {
      throw new PolicyViolationError(`${params.job.company} is in your blocked companies list.`);
    }

    const sup = this.deps.contactsRepo?.isEmailSuppressed(toEmail);
    if (sup?.suppressed) {
      throw new PolicyViolationError(
        `Recipient ${toEmail} is suppressed (${sup.entry?.reason ?? 'blocked'}).`,
      );
    }

    const duplicate = this.deps.mailRepo.findExistingOutreachForJobAndEmail(
      params.job.id,
      toEmail,
      kind,
    );
    if (duplicate && !params.inReplyToOutreach) {
      throw new ConflictError(
        `An active ${kind} outreach to ${toEmail} already exists for this job.`,
      );
    }

    const todayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
    const todayDrafts = this.deps.mailRepo.countOutreachSince(todayStart);
    this.deps.policyGuard.assertDailyCap('outreach', todayDrafts, mailPrefs.dailyOutreachCap);

    const score = this.deps.jobRepo.getLatestScore(params.job.id);
    const chosenResume = score?.resumeId ? this.deps.profileRepo.getResume(score.resumeId) : null;
    const tailoredDoc = this.deps.jobRepo.getLatestTailoredDocument(params.job.id);
    const companyRecord = this.deps.contactsRepo?.getCompanyByName(params.job.company) ?? null;
    const companyFacts = params.companyContext ?? companyRecord?.contextFacts ?? [];

    const template =
      (params.templateId ? this.deps.mailRepo.getTemplate(params.templateId) : null) ??
      (chosenResume ? this.deps.mailRepo.getTemplateByRole(chosenResume.roleTag, kind) : null) ??
      this.deps.mailRepo.listTemplates().find((t) => t.kind === kind) ??
      this.deps.mailRepo.listTemplates()[0] ??
      null;

    const facts = await this.deps.factRetriever.retrieveRelevantFacts(
      `${params.job.title}\n${params.job.description.slice(0, 2000)}`,
      { k: 8, localOnlyMode: prefs?.localOnlyMode },
    );
    const allFacts = this.deps.profileRepo.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const factPool = facts.length > 0 ? facts : allFacts.slice(0, 6);

    const candidateName = profile?.fullName?.trim() || 'Candidate';
    const projectFact =
      factPool.find((f) => f.kind === 'project') ??
      factPool.find((f) => f.kind === 'experience') ??
      factPool[0];
    const projectHighlight = projectFact?.text ?? 'relevant engineering projects';
    const factsSummary =
      factPool
        .slice(0, 3)
        .map((f) => `- ${f.text}`)
        .join('\n') || '- Verified engineering experience';

    const signature = buildSignatureBlock({
      candidateName,
      phone: profile?.phone,
      linkedIn: profile?.links.linkedin,
      customSignature: mailPrefs.mailSignature,
      includePhone: mailPrefs.mailIncludePhone,
      includeLinkedIn: mailPrefs.mailIncludeLinkedIn,
    });

    const greetingName = contact?.name ? `Hi ${contact.name},` : 'Hi Hiring Team,';
    const defaultSubject =
      kind === 'follow_up'
        ? `Following up: ${params.job.title} application — ${candidateName}`
        : kind === 'reply'
          ? `Re: ${params.job.title} at ${params.job.company}`
          : `Application for ${params.job.title} at ${params.job.company} — ${candidateName}`;

    const interpolatedSubject = template
      ? renderTemplatePlaceholders(template.subjectTemplate, {
          name: candidateName,
          role: params.job.title,
          title: params.job.title,
          company: params.job.company,
          projectHighlight,
          facts: factsSummary,
        })
      : defaultSubject;

    const defaultBody =
      kind === 'follow_up'
        ? `${greetingName}\n\nI applied for the ${params.job.title} role at ${params.job.company} recently and wanted to politely follow up on my application. ${projectFact ? projectFact.text : ''}\n\nHappy to share any additional details.\n\nBest regards,\n${signature}`
        : `${greetingName}\n\nI am writing to apply for the ${params.job.title} role at ${params.job.company}. ${projectFact ? projectFact.text : ''}\n\nBest regards,\n${signature}`;

    const interpolatedBody = template
      ? renderTemplatePlaceholders(template.bodyTemplate, {
          name: candidateName,
          role: params.job.title,
          title: params.job.title,
          company: params.job.company,
          projectHighlight,
          facts: factsSummary,
        })
      : defaultBody;

    let subjectOptions = Array.from(
      new Set([
        interpolatedSubject,
        `${params.job.title} — ${candidateName}`,
        `${candidateName} | ${params.job.title} (${params.job.company})`,
      ]),
    ).slice(0, 3);
    let subject = subjectOptions[0]!;
    let body = interpolatedBody;
    let sentences: Array<{ text: string; factIds: string[]; companyFactIds: string[] }> =
      factPool[0]
        ? [{ text: interpolatedBody, factIds: [factPool[0].id], companyFactIds: [] }]
        : [];

    if (this.deps.llm && factPool.length > 0) {
      const factsContext = factPool
        .map((f) => `FACT_ID=${f.id} | KIND=${f.kind} | TEXT=${f.text}`)
        .join('\n');
      const coContext =
        companyFacts.length > 0
          ? wrapUntrustedData(
              'company_context',
              companyFacts.map((cf) => `COMPANY_FACT_ID=${cf.id} | TEXT=${cf.text}`).join('\n'),
            )
          : 'NONE (no verified company facts available — omit company claims).';
      const jdContext = wrapUntrustedData(
        'job_description',
        `${params.job.title} at ${params.job.company}\nMust-have: ${(score?.requirements?.mustHaveSkills ?? []).join(', ')}\n${params.job.description.slice(0, 2200)}`,
      );

      let feedback = '';
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await this.deps.llm.completeJson(
            {
              localOnlyMode: prefs?.localOnlyMode,
              temperature: 0.15,
              messages: [
                {
                  role: 'system',
                  content:
                    `Write a short, specific, honest ${kind} email (${tone} tone, <= 140 words) from ${candidateName}. ` +
                    'RULES: (1) Every claim about the candidate MUST cite FACT_IDs from Verified Facts. (2) Company statements may ONLY cite COMPANY_FACT_IDs; if NONE, keep neutral with no company claims. (3) Never claim candidate used company products unless a FACT_ID says so. (4) Do not copy JD phrases verbatim. (5) No flattery filler, no deceptive Re:/Fwd: on initial applications, clear ask. Return ONLY JSON: {"subjectOptions":[string],"sentences":[{"text":string,"factIds":[string],"companyFactIds":[string]}]}.',
                },
                {
                  role: 'user',
                  content: `Recipient Type: ${contact?.type ?? 'manual'}\nTemplate Subject: ${interpolatedSubject}\nTemplate Body:\n${interpolatedBody}\n${params.customInstructions ? `User Instructions: ${params.customInstructions}\n` : ''}\nVerified Facts:\n${factsContext}\n\nCompany Context:\n${coContext}\n\n${jdContext}${feedback}`,
                },
              ],
            },
            composedOutreachSchema,
          );

          const candidateBody = [
            greetingName,
            '',
            res.data.sentences.map((s) => s.text.trim()).join(' '),
            '',
            'Best regards,',
            signature,
          ].join('\n');

          const check = validateOutreachEmail({
            subject: res.data.subjectOptions[0]!,
            body: candidateBody,
            sentences: res.data.sentences,
            facts: factPool,
            companyFacts,
            job: params.job,
            candidateName,
            kind,
          });
          if (check.valid) {
            subjectOptions = res.data.subjectOptions;
            subject = subjectOptions[0]!;
            sentences = res.data.sentences;
            body = candidateBody;
            break;
          }
          feedback = `\nPREVIOUS VIOLATIONS:\n${check.violations.join('\n')}`;
        } catch {
          break;
        }
      }
    }

    const validation = validateOutreachEmail({
      subject,
      body,
      sentences: sentences.length > 0 ? sentences : undefined,
      facts: factPool,
      companyFacts,
      job: params.job,
      candidateName,
      kind,
      allowUnattributedEdit: factPool.length === 0,
    });

    // Resolve and verify attachments
    const attachments: OutreachAttachment[] = [];
    const pdfsDir = this.deps.pdfsDir ?? '';
    let coverLetterPath = tailoredDoc?.coverLetterPdfPath ?? null;
    let coverLetterText =
      tailoredDoc && tailoredDoc.content.coverLetterParagraphs.length > 0
        ? tailoredDoc.content.coverLetterParagraphs.map((p) => p.text).join('\n\n')
        : '';

    if (
      params.attachCoverLetter &&
      !coverLetterText &&
      this.deps.tailorService &&
      allFacts.length > 0
    ) {
      try {
        const cov = await this.deps.tailorService.generateCoverLetter({
          job: params.job,
          resume: chosenResume,
          profile,
          allFacts,
          requirements: score?.requirements,
          companyContext: companyFacts,
          tone,
        });
        coverLetterText = cov.plainText;
        coverLetterPath = cov.coverLetterPdfPath;
      } catch {
        // Keep outreach usable without generated cover letter PDF
      }
    }

    if ((params.attachResume ?? false) && tailoredDoc?.resumePdfPath && pdfsDir) {
      const check = await verifyPdfAttachment(tailoredDoc.resumePdfPath, pdfsDir);
      if (check.ok && check.resolvedPath) {
        attachments.push({
          kind: 'resume',
          filename: formatAtsFilename(candidateName, params.job.title, 'resume'),
          filePath: check.resolvedPath,
          sizeBytes: check.sizeBytes,
        });
      }
    }

    if (params.attachCoverLetter && coverLetterPath && pdfsDir) {
      const check = await verifyPdfAttachment(coverLetterPath, pdfsDir);
      if (check.ok && check.resolvedPath) {
        attachments.push({
          kind: 'cover_letter',
          filename: formatAtsFilename(candidateName, params.job.title, 'cover_letter'),
          filePath: check.resolvedPath,
          sizeBytes: check.sizeBytes,
        });
      }
    }

    const grounding: GroundingCitation[] = sentences.map((s) => ({
      sentence: s.text,
      factIds: s.factIds,
      companyFactIds: s.companyFactIds,
    }));

    const approvalHash = computeApprovalHash({
      toEmail,
      subject,
      body,
      attachments,
      kind,
    });

    let gmailDraftId: string | null = null;
    if (this.deps.gmail.isConfigured()) {
      try {
        gmailDraftId = await this.deps.gmail.createDraft({
          to: toEmail,
          subject,
          body,
          attachments: attachments.map((a) => ({
            filename: a.filename,
            filePath: a.filePath,
          })),
          threadId: params.inReplyToOutreach?.gmailThreadId,
          inReplyTo: params.inReplyToOutreach?.gmailMessageId,
        });
      } catch {
        // Save local draft even if Gmail draft upload fails
      }
    }

    const created = this.deps.mailRepo.createOutreach({
      jobId: params.job.id,
      companyId: companyRecord?.id ?? null,
      contactId: contact?.id ?? null,
      toEmail,
      templateId: template?.id ?? null,
      kind,
      subject,
      subjectOptions,
      body,
      tone,
      coverLetterText,
      coverLetterPath,
      attachments,
      factIds: validation.citedFactIds,
      companyFactIds: validation.citedCompanyFactIds,
      grounding,
      validationStatus: validation.valid ? 'passed' : 'warning',
      violations: validation.violations,
      approvalHash,
      confirmedSensitiveContact: Boolean(params.confirmedSensitiveContact),
      gmailDraftId,
      gmailThreadId: params.inReplyToOutreach?.gmailThreadId ?? null,
      status: 'drafted',
    });

    this.deps.mailRepo.addOutreachEvent(created.id, 'drafted', {
      kind,
      tone,
      gmailDraftId,
      validationStatus: created.validationStatus,
    });

    this.deps.eventBus?.emit({
      type: 'outreach.updated',
      ts: new Date().toISOString(),
      outreachId: created.id,
      jobId: created.jobId,
      status: created.status,
    });

    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'outreach.draft',
      target: params.job.id,
      payload: { outreachId: created.id, gmailDraftId, kind, tone },
    });

    return created;
  }

  async updateOutreachDraft(
    id: string,
    patch: {
      toEmail?: string;
      subject?: string;
      body?: string;
      tone?: OutreachTone;
      coverLetterText?: string;
      attachments?: OutreachAttachment[];
      confirmedSensitiveContact?: boolean;
    },
  ): Promise<Outreach> {
    const existing = this.deps.mailRepo.getOutreach(id);
    if (!existing) throw new NotFoundError('Outreach draft not found');
    if (existing.status === 'sent' || existing.status === 'sending') {
      throw new ConflictError(`Cannot edit outreach that is already ${existing.status}`);
    }

    const job = this.deps.jobRepo.getById(existing.jobId);
    if (!job) throw new NotFoundError('Job not found');

    const nextTo = (patch.toEmail ?? existing.toEmail).trim().toLowerCase();
    const nextSubject = patch.subject ?? existing.subject;
    const nextBody = patch.body ?? existing.body;
    const nextAttachments = patch.attachments ?? existing.attachments;

    const sup = this.deps.contactsRepo?.isEmailSuppressed(nextTo);
    if (sup?.suppressed) {
      throw new PolicyViolationError(
        `Recipient ${nextTo} is suppressed (${sup.entry?.reason ?? 'blocked'}).`,
      );
    }

    const profile = this.deps.profileRepo.getProfile();
    const allFacts = this.deps.profileRepo.listFacts().map(({ embedding: _e, ...rest }) => rest);
    const companyFacts = this.deps.contactsRepo?.getCompanyByName(job.company)?.contextFacts ?? [];

    const check = validateOutreachEmail({
      subject: nextSubject,
      body: nextBody,
      facts: allFacts,
      companyFacts,
      job,
      candidateName: profile?.fullName,
      kind: existing.kind,
      allowUnattributedEdit: true,
    });

    const nextHash = computeApprovalHash({
      toEmail: nextTo,
      subject: nextSubject,
      body: nextBody,
      attachments: nextAttachments,
      kind: existing.kind,
    });

    const contentChanged = nextHash !== existing.approvalHash;
    const voidedApproval =
      contentChanged && (existing.status === 'approved' || existing.status === 'pending_approval');

    const updated = this.deps.mailRepo.updateOutreach(id, {
      toEmail: nextTo,
      subject: nextSubject,
      body: nextBody,
      ...(patch.tone ? { tone: patch.tone } : {}),
      ...(patch.coverLetterText !== undefined ? { coverLetterText: patch.coverLetterText } : {}),
      attachments: nextAttachments,
      ...(patch.confirmedSensitiveContact !== undefined
        ? { confirmedSensitiveContact: patch.confirmedSensitiveContact }
        : {}),
      validationStatus: check.valid ? 'passed' : 'warning',
      violations: check.violations,
      approvalHash: nextHash,
      ...(voidedApproval ? { status: 'drafted', approvalId: null } : {}),
    })!;

    if (voidedApproval) {
      await this.deps.auditLogger.log({
        actor: 'user',
        action: 'outreach.edit_voided_approval',
        target: id,
        payload: { previousStatus: existing.status },
      });
    }

    this.deps.eventBus?.emit({
      type: 'outreach.updated',
      ts: new Date().toISOString(),
      outreachId: updated.id,
      jobId: updated.jobId,
      status: updated.status,
    });

    return updated;
  }

  async requestApproval(id: string, channel = 'dashboard'): Promise<Outreach> {
    const existing = this.deps.mailRepo.getOutreach(id);
    if (!existing) throw new NotFoundError('Outreach draft not found');
    const hash = computeApprovalHash({
      toEmail: existing.toEmail,
      subject: existing.subject,
      body: existing.body,
      attachments: existing.attachments,
      kind: existing.kind,
    });
    const updated = this.deps.mailRepo.updateOutreach(id, {
      status: 'pending_approval',
      approvalHash: hash,
    })!;
    this.deps.eventBus?.emit({
      type: 'outreach.updated',
      ts: new Date().toISOString(),
      outreachId: updated.id,
      jobId: updated.jobId,
      status: updated.status,
    });
    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'outreach.request_approval',
      target: id,
      payload: { channel, approvalHash: hash },
    });
    return updated;
  }

  async decideOutreach(id: string, decision: 'approved' | 'discarded'): Promise<Outreach> {
    const existing = this.deps.mailRepo.getOutreach(id);
    if (!existing) throw new NotFoundError('Outreach draft not found');
    const approvalHash = computeApprovalHash({
      toEmail: existing.toEmail,
      subject: existing.subject,
      body: existing.body,
      attachments: existing.attachments,
      kind: existing.kind,
    });
    const updated = this.deps.mailRepo.updateOutreach(id, {
      status: decision,
      approvalHash,
    });
    if (!updated) throw new NotFoundError('Outreach draft not found');

    this.deps.mailRepo.addOutreachEvent(id, decision, { approvalHash });
    this.deps.eventBus?.emit({
      type: 'outreach.updated',
      ts: new Date().toISOString(),
      outreachId: updated.id,
      jobId: updated.jobId,
      status: updated.status,
    });
    await this.deps.auditLogger.log({
      actor: 'user',
      action: `outreach.${decision}`,
      target: id,
      payload: { approvalHash },
    });
    return updated;
  }

  async sendOutreach(id: string, options?: { currentHour?: number }): Promise<Outreach> {
    const existing = this.deps.mailRepo.getOutreach(id);
    if (!existing) throw new NotFoundError('Outreach draft not found');

    const job = this.deps.jobRepo.getById(existing.jobId);
    if (!job) throw new NotFoundError('Job not found');

    const profile = this.deps.profileRepo.getProfile();
    const prefs = profile?.preferences;
    const mailPrefs = resolveMailPreferences(prefs);

    const expectedApprovalHash = computeApprovalHash({
      toEmail: existing.toEmail,
      subject: existing.subject,
      body: existing.body,
      attachments: existing.attachments,
      kind: existing.kind,
    });

    const contact = existing.contactId
      ? (this.deps.contactsRepo?.getContactById(existing.contactId) ?? null)
      : null;
    const contactType = contact?.type ?? 'manual';

    const sup = this.deps.contactsRepo?.isEmailSuppressed(existing.toEmail);
    const companyBlocked = (prefs?.blockedCompanies ?? []).some(
      (b) => b.trim().toLowerCase() === job.company.trim().toLowerCase(),
    );

    let attachmentsOk = true;
    let attachmentError: string | undefined;
    if (existing.attachments.length > 0) {
      if (!this.deps.pdfsDir) {
        attachmentsOk = false;
        attachmentError = 'PDF directory is not configured to verify attachments.';
      } else {
        for (const att of existing.attachments) {
          const check = await verifyPdfAttachment(att.filePath, this.deps.pdfsDir);
          if (!check.ok) {
            attachmentsOk = false;
            attachmentError = `${att.filename}: ${check.error}`;
            break;
          }
        }
      }
    }

    const otherOutreach = this.deps.mailRepo.listOutreachByJob(existing.jobId);
    const duplicateSent = otherOutreach.some(
      (o) =>
        o.id !== existing.id &&
        o.kind === existing.kind &&
        o.toEmail.toLowerCase() === existing.toEmail.toLowerCase() &&
        (o.status === 'sent' || o.status === 'replied'),
    );

    const domain = existing.toEmail.split('@')[1]?.toLowerCase() ?? '';
    const lastDomainOutreach = domain ? this.deps.mailRepo.getLastSentToDomain(domain) : null;
    const lastSentToDomainAt =
      lastDomainOutreach && lastDomainOutreach.id !== existing.id
        ? (lastDomainOutreach.sentAt ?? lastDomainOutreach.createdAt)
        : null;

    const todayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
    const sentTodayCount = this.deps.mailRepo.countSentOutreachSince(todayStart);

    this.deps.policyGuard.assertCanSendOutreach({
      mailSendMode: mailPrefs.mailSendMode,
      status: existing.status,
      approvalHash: existing.approvalHash,
      expectedApprovalHash,
      suppressed: Boolean(sup?.suppressed),
      companyBlocked,
      contactType: contactType === 'manual' ? 'application_inbox' : contactType,
      eligibleContactTypes: mailPrefs.mailEligibleContactTypes,
      confirmedSensitiveContact: existing.confirmedSensitiveContact,
      attachmentsOk,
      attachmentError,
      duplicateSent,
      lastSentToDomainAt,
      domainCooldownDays: mailPrefs.mailDomainCooldownDays,
      sentTodayCount,
      dailyCap: mailPrefs.dailyOutreachCap,
      activeHoursStart: mailPrefs.mailActiveHoursStart,
      activeHoursEnd: mailPrefs.mailActiveHoursEnd,
      sendWindows:
        mailPrefs.mailActiveHoursStart !== null && mailPrefs.mailActiveHoursEnd !== null
          ? undefined
          : DEFAULT_EMAIL_SEND_WINDOWS_IST,
      timeZone: 'Asia/Kolkata',
      currentHour: options?.currentHour,
      body: existing.body,
    });

    this.deps.mailRepo.updateOutreach(id, { status: 'sending', error: null });
    this.deps.eventBus?.emit({
      type: 'outreach.updated',
      ts: new Date().toISOString(),
      outreachId: id,
      jobId: existing.jobId,
      status: 'sending',
    });

    try {
      await this.sendDelayFn();
      const sendRes = await this.deps.gmail.sendEmail({
        to: existing.toEmail,
        subject: existing.subject,
        body: existing.body,
        threadId: existing.gmailThreadId,
        attachments: existing.attachments.map((a) => ({
          filename: a.filename,
          filePath: a.filePath,
        })),
      });

      const sentAt = new Date().toISOString();
      const updated = this.deps.mailRepo.updateOutreach(id, {
        status: 'sent',
        gmailMessageId: sendRes.messageId,
        gmailThreadId: sendRes.threadId,
        sentAt,
        error: null,
      })!;

      this.deps.mailRepo.upsertEmail({
        messageId: sendRes.messageId,
        threadId: sendRes.threadId,
        fromAddr: this.deps.gmail.getConnectionStatus().user ?? profile?.email ?? 'me',
        subject: existing.subject,
        bodyText: existing.body,
        classification: 'other',
        outreachId: updated.id,
        direction: 'outbound',
        receivedAt: sentAt,
      });

      this.deps.mailRepo.addOutreachEvent(id, 'sent', {
        transport: sendRes.transport,
        gmailMessageId: sendRes.messageId,
        gmailThreadId: sendRes.threadId,
      });

      this.deps.eventBus?.emit({
        type: 'outreach.updated',
        ts: sentAt,
        outreachId: updated.id,
        jobId: updated.jobId,
        status: 'sent',
      });

      await this.deps.auditLogger.log({
        actor: 'user',
        action: 'outreach.sent',
        target: id,
        payload: {
          toEmail: updated.toEmail,
          gmailMessageId: sendRes.messageId,
          transport: sendRes.transport,
        },
      });

      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.deps.mailRepo.updateOutreach(id, {
        status: 'failed',
        error: msg,
      });
      this.deps.mailRepo.addOutreachEvent(id, 'failed', { error: msg });
      this.deps.eventBus?.emit({
        type: 'outreach.updated',
        ts: new Date().toISOString(),
        outreachId: id,
        jobId: existing.jobId,
        status: 'failed',
      });
      await this.deps.auditLogger.log({
        actor: 'system',
        action: 'outreach.send_failed',
        target: id,
        payload: { error: msg },
      });
      throw err;
    }
  }

  async generateFollowUpDrafts(): Promise<Outreach[]> {
    const profile = this.deps.profileRepo.getProfile();
    const mailPrefs = resolveMailPreferences(profile?.preferences);
    if (!mailPrefs.mailFollowUpEnabled) return [];

    const cutoffIso = new Date(
      Date.now() - mailPrefs.mailFollowUpWaitDays * 86_400_000,
    ).toISOString();
    const candidates = this.deps.mailRepo.listFollowUpCandidates(cutoffIso);
    const created: Outreach[] = [];

    for (const orig of candidates) {
      const job = this.deps.jobRepo.getById(orig.jobId);
      if (!job) continue;
      if (this.deps.contactsRepo?.isEmailSuppressed(orig.toEmail).suppressed) continue;

      try {
        const draft = await this.composeOutreachEmail({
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
        created.push(draft);
      } catch {
        // Respect daily cap or suppression without aborting remaining candidates
      }
    }

    return created;
  }
}
