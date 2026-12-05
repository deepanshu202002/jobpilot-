import { z } from 'zod';
import { type Job, NotFoundError, type Outreach } from '@jobpilot/shared';
import { type AuditLogger, type PolicyGuard, wrapUntrustedData } from '@jobpilot/core';
import type { JobRepository, MailRepository, ProfileRepository } from '@jobpilot/db';
import type { LlmService } from '@jobpilot/llm';
import type { FactRetriever } from '@jobpilot/rag';
import type { GmailClient } from './gmail-client.js';

const draftedEmailSchema = z.object({
  subject: z.string().min(1).max(300),
  body: z.string().min(10).max(6000),
});

export class OutreachService {
  constructor(
    private readonly deps: {
      mailRepo: MailRepository;
      jobRepo: JobRepository;
      profileRepo: ProfileRepository;
      factRetriever: FactRetriever;
      policyGuard: PolicyGuard;
      auditLogger: AuditLogger;
      gmail: GmailClient;
      llm?: LlmService;
    },
  ) {}

  async draftRecruiterOutreach(params: {
    job: Job;
    toEmail: string;
    templateId?: string;
  }): Promise<{ outreach: Outreach; subject: string; body: string }> {
    const profile = this.deps.profileRepo.getProfile();
    const prefs = profile?.preferences;

    const todayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
    const todayOutreach = this.deps.mailRepo.countOutreachSince(todayStart);
    this.deps.policyGuard.assertDailyCap('outreach', todayOutreach, prefs?.dailyOutreachCap ?? 5);

    const score = this.deps.jobRepo.getLatestScore(params.job.id);
    const chosenResume = score?.resumeId ? this.deps.profileRepo.getResume(score.resumeId) : null;

    const template =
      (params.templateId ? this.deps.mailRepo.getTemplate(params.templateId) : null) ??
      (chosenResume ? this.deps.mailRepo.getTemplateByRole(chosenResume.roleTag) : null) ??
      this.deps.mailRepo.listTemplates()[0] ??
      null;

    const facts = await this.deps.factRetriever.retrieveRelevantFacts(
      `${params.job.title}\n${params.job.description.slice(0, 2000)}`,
      { k: 6, localOnlyMode: prefs?.localOnlyMode },
    );

    const candidateName = profile?.fullName || 'Candidate';
    let subject = (template?.subjectTemplate ?? `Application for {{title}} at {{company}}`)
      .replace(/\{\{title\}\}/g, params.job.title)
      .replace(/\{\{company\}\}/g, params.job.company);

    let body = (
      template?.bodyTemplate ??
      `Hi Team,\n\nI recently applied for the {{title}} position at {{company}}. My background includes:\n{{facts}}\n\nBest regards,\n${candidateName}`
    )
      .replace(/\{\{title\}\}/g, params.job.title)
      .replace(/\{\{company\}\}/g, params.job.company)
      .replace(
        /\{\{facts\}\}/g,
        facts.map((f) => `- ${f.text}`).join('\n') || '- Verified engineering experience',
      );

    if (this.deps.llm && facts.length > 0) {
      try {
        const untrustedJd = wrapUntrustedData(
          'job_description',
          `${params.job.title} at ${params.job.company}\n${params.job.description.slice(0, 2500)}`,
        );
        const res = await this.deps.llm.completeJson(
          {
            localOnlyMode: prefs?.localOnlyMode,
            temperature: 0.2,
            messages: [
              {
                role: 'system',
                content:
                  'Adapt this recruiter outreach email template to the job description using ONLY the verified facts provided. Never invent experience or metrics. Return ONLY JSON: {"subject": string, "body": string}.',
              },
              {
                role: 'user',
                content: `Candidate: ${candidateName}\nTemplate Subject: ${subject}\nTemplate Body:\n${body}\n\nVerified Facts:\n${facts
                  .map((f) => `- ${f.text}`)
                  .join('\n')}\n\n${untrustedJd}`,
              },
            ],
          },
          draftedEmailSchema,
        );
        subject = res.data.subject;
        body = res.data.body;
      } catch {
        // Keep template-interpolated fallback
      }
    }

    let gmailDraftId: string | null = null;
    if (this.deps.gmail.isConfigured()) {
      try {
        gmailDraftId = await this.deps.gmail.createDraft({
          to: params.toEmail,
          subject,
          body,
        });
      } catch {
        // Save local draft even if Gmail draft upload fails
      }
    }

    const outreach = this.deps.mailRepo.createOutreach({
      jobId: params.job.id,
      toEmail: params.toEmail,
      templateId: template?.id ?? null,
      gmailDraftId,
      status: 'drafted',
    });

    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'outreach.draft',
      target: params.job.id,
      payload: { outreachId: outreach.id, gmailDraftId },
    });

    return { outreach, subject, body };
  }

  async decideOutreach(id: string, decision: 'approved' | 'discarded'): Promise<Outreach> {
    const updated = this.deps.mailRepo.updateOutreachStatus(id, decision);
    if (!updated) throw new NotFoundError('Outreach draft not found');
    await this.deps.auditLogger.log({
      actor: 'user',
      action: `outreach.${decision}`,
      target: id,
    });
    return updated;
  }
}
