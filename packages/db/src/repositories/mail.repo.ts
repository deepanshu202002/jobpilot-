import crypto from 'node:crypto';
import { desc, eq, gte, sql } from 'drizzle-orm';
import type {
  EmailClassification,
  EmailRecord,
  EmailTemplate,
  EmailTemplateInput,
  Outreach,
  OutreachStatus,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { emailTemplates, emails, outreach } from '../schema.js';

export class MailRepository {
  constructor(private readonly db: JobpilotDb) {}

  listTemplates(): EmailTemplate[] {
    return this.db.select().from(emailTemplates).orderBy(desc(emailTemplates.updatedAt)).all();
  }

  getTemplate(id: string): EmailTemplate | null {
    return this.db.select().from(emailTemplates).where(eq(emailTemplates.id, id)).get() ?? null;
  }

  getTemplateByRole(roleTag: string): EmailTemplate | null {
    return (
      this.db.select().from(emailTemplates).where(eq(emailTemplates.roleTag, roleTag)).get() ?? null
    );
  }

  createTemplate(input: EmailTemplateInput): EmailTemplate {
    const id = crypto.randomUUID();
    const updatedAt = new Date().toISOString();
    this.db
      .insert(emailTemplates)
      .values({
        id,
        roleTag: input.roleTag,
        subjectTemplate: input.subjectTemplate,
        bodyTemplate: input.bodyTemplate,
        updatedAt,
      })
      .run();
    return { id, ...input, updatedAt };
  }

  updateTemplate(id: string, patch: Partial<EmailTemplateInput>): EmailTemplate | null {
    const existing = this.getTemplate(id);
    if (!existing) return null;
    const updatedAt = new Date().toISOString();
    this.db
      .update(emailTemplates)
      .set({
        ...(patch.roleTag !== undefined ? { roleTag: patch.roleTag } : {}),
        ...(patch.subjectTemplate !== undefined ? { subjectTemplate: patch.subjectTemplate } : {}),
        ...(patch.bodyTemplate !== undefined ? { bodyTemplate: patch.bodyTemplate } : {}),
        updatedAt,
      })
      .where(eq(emailTemplates.id, id))
      .run();
    return this.getTemplate(id);
  }

  deleteTemplate(id: string): boolean {
    return this.db.delete(emailTemplates).where(eq(emailTemplates.id, id)).run().changes > 0;
  }

  listOutreach(): Outreach[] {
    return this.db
      .select()
      .from(outreach)
      .orderBy(desc(outreach.createdAt))
      .all()
      .map((r) => ({
        id: r.id,
        jobId: r.jobId,
        toEmail: r.toEmail,
        templateId: r.templateId ?? null,
        gmailDraftId: r.gmailDraftId ?? null,
        status: r.status as OutreachStatus,
        createdAt: r.createdAt,
      }));
  }

  createOutreach(input: {
    jobId: string;
    toEmail: string;
    templateId?: string | null;
    gmailDraftId?: string | null;
    status?: OutreachStatus;
  }): Outreach {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const status = input.status ?? 'drafted';
    this.db
      .insert(outreach)
      .values({
        id,
        jobId: input.jobId,
        toEmail: input.toEmail,
        templateId: input.templateId ?? null,
        gmailDraftId: input.gmailDraftId ?? null,
        status,
        createdAt,
      })
      .run();
    return {
      id,
      jobId: input.jobId,
      toEmail: input.toEmail,
      templateId: input.templateId ?? null,
      gmailDraftId: input.gmailDraftId ?? null,
      status,
      createdAt,
    };
  }

  updateOutreachStatus(
    id: string,
    status: OutreachStatus,
    gmailDraftId?: string | null,
  ): Outreach | null {
    this.db
      .update(outreach)
      .set({
        status,
        ...(gmailDraftId !== undefined ? { gmailDraftId } : {}),
      })
      .where(eq(outreach.id, id))
      .run();
    const r = this.db.select().from(outreach).where(eq(outreach.id, id)).get();
    if (!r) return null;
    return {
      id: r.id,
      jobId: r.jobId,
      toEmail: r.toEmail,
      templateId: r.templateId ?? null,
      gmailDraftId: r.gmailDraftId ?? null,
      status: r.status as OutreachStatus,
      createdAt: r.createdAt,
    };
  }

  countOutreachSince(sinceIso: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(outreach)
      .where(gte(outreach.createdAt, sinceIso))
      .get();
    return Number(row?.count ?? 0);
  }

  upsertEmail(input: {
    messageId: string;
    threadId?: string | null;
    fromAddr: string;
    subject: string;
    classification: EmailClassification;
    applicationId?: string | null;
    receivedAt: string;
  }): EmailRecord {
    const existing = this.db
      .select()
      .from(emails)
      .where(eq(emails.messageId, input.messageId))
      .get();
    if (existing) {
      return {
        id: existing.id,
        messageId: existing.messageId,
        threadId: existing.threadId ?? null,
        fromAddr: existing.fromAddr,
        subject: existing.subject,
        classification: existing.classification as EmailClassification,
        applicationId: existing.applicationId ?? null,
        receivedAt: existing.receivedAt,
      };
    }

    const id = crypto.randomUUID();
    this.db
      .insert(emails)
      .values({
        id,
        messageId: input.messageId,
        threadId: input.threadId ?? null,
        fromAddr: input.fromAddr,
        subject: input.subject,
        classification: input.classification,
        applicationId: input.applicationId ?? null,
        receivedAt: input.receivedAt,
      })
      .run();

    return {
      id,
      messageId: input.messageId,
      threadId: input.threadId ?? null,
      fromAddr: input.fromAddr,
      subject: input.subject,
      classification: input.classification,
      applicationId: input.applicationId ?? null,
      receivedAt: input.receivedAt,
    };
  }

  listEmails(limit = 50): EmailRecord[] {
    return this.db
      .select()
      .from(emails)
      .orderBy(desc(emails.receivedAt))
      .limit(limit)
      .all()
      .map((r) => ({
        id: r.id,
        messageId: r.messageId,
        threadId: r.threadId ?? null,
        fromAddr: r.fromAddr,
        subject: r.subject,
        classification: r.classification as EmailClassification,
        applicationId: r.applicationId ?? null,
        receivedAt: r.receivedAt,
      }));
  }
}
