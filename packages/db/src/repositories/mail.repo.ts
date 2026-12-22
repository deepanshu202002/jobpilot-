import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type {
  EmailClassification,
  EmailRecord,
  EmailTemplate,
  EmailTemplateInput,
  GroundingCitation,
  Outreach,
  OutreachAttachment,
  OutreachEvent,
  OutreachEventType,
  OutreachKind,
  OutreachStatus,
  OutreachTone,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { emailTemplates, emails, outreach, outreachEvents } from '../schema.js';

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class MailRepository {
  constructor(private readonly db: JobpilotDb) {}

  private mapTemplate(row: typeof emailTemplates.$inferSelect): EmailTemplate {
    return {
      id: row.id,
      roleTag: row.roleTag,
      subjectTemplate: row.subjectTemplate,
      bodyTemplate: row.bodyTemplate,
      tone: (row.tone || 'concise') as OutreachTone,
      kind: (row.kind || 'application') as OutreachKind,
      variables: safeParseJson<string[]>(row.variablesJson, []),
      updatedAt: row.updatedAt,
    };
  }

  private mapOutreach(row: typeof outreach.$inferSelect): Outreach {
    return {
      id: row.id,
      jobId: row.jobId,
      companyId: row.companyId ?? null,
      contactId: row.contactId ?? null,
      toEmail: row.toEmail,
      templateId: row.templateId ?? null,
      kind: (row.kind || 'application') as OutreachKind,
      subject: row.subject ?? '',
      subjectOptions: safeParseJson<string[]>(row.subjectOptionsJson, []),
      body: row.body ?? '',
      tone: (row.tone || 'concise') as OutreachTone,
      coverLetterText: row.coverLetterText ?? '',
      coverLetterPath: row.coverLetterPath ?? null,
      attachments: safeParseJson<OutreachAttachment[]>(row.attachmentsJson, []),
      factIds: safeParseJson<string[]>(row.factIdsJson, []),
      companyFactIds: safeParseJson<string[]>(row.companyFactIdsJson, []),
      grounding: safeParseJson<GroundingCitation[]>(row.groundingJson, []),
      validationStatus: (row.validationStatus || 'passed') as Outreach['validationStatus'],
      violations: safeParseJson<string[]>(row.violationsJson, []),
      approvalHash: row.approvalHash ?? null,
      approvalId: row.approvalId ?? null,
      confirmedSensitiveContact: Boolean(row.confirmedSensitiveContact),
      gmailDraftId: row.gmailDraftId ?? null,
      gmailMessageId: row.gmailMessageId ?? null,
      gmailThreadId: row.gmailThreadId ?? null,
      status: row.status as OutreachStatus,
      sentAt: row.sentAt ?? null,
      error: row.error ?? null,
      updatedAt: row.updatedAt || row.createdAt,
      createdAt: row.createdAt,
    };
  }

  private mapEmail(row: typeof emails.$inferSelect): EmailRecord {
    return {
      id: row.id,
      messageId: row.messageId,
      threadId: row.threadId ?? null,
      fromAddr: row.fromAddr,
      subject: row.subject,
      bodyText: row.bodyText ?? undefined,
      classification: row.classification as EmailClassification,
      applicationId: row.applicationId ?? null,
      outreachId: row.outreachId ?? null,
      direction: (row.direction || 'inbound') as 'inbound' | 'outbound',
      receivedAt: row.receivedAt,
    };
  }

  listTemplates(): EmailTemplate[] {
    return this.db
      .select()
      .from(emailTemplates)
      .orderBy(desc(emailTemplates.updatedAt))
      .all()
      .map((r) => this.mapTemplate(r));
  }

  getTemplate(id: string): EmailTemplate | null {
    const row = this.db.select().from(emailTemplates).where(eq(emailTemplates.id, id)).get();
    return row ? this.mapTemplate(row) : null;
  }

  getTemplateByRole(roleTag: string, kind: OutreachKind = 'application'): EmailTemplate | null {
    const exact = this.db
      .select()
      .from(emailTemplates)
      .where(and(eq(emailTemplates.roleTag, roleTag), eq(emailTemplates.kind, kind)))
      .get();
    if (exact) return this.mapTemplate(exact);

    const byRole = this.db
      .select()
      .from(emailTemplates)
      .where(eq(emailTemplates.roleTag, roleTag))
      .get();
    return byRole ? this.mapTemplate(byRole) : null;
  }

  createTemplate(input: EmailTemplateInput): EmailTemplate {
    const id = crypto.randomUUID();
    const updatedAt = new Date().toISOString();
    const tone = input.tone ?? 'concise';
    const kind = input.kind ?? 'application';
    const variables = input.variables ?? [];
    this.db
      .insert(emailTemplates)
      .values({
        id,
        roleTag: input.roleTag,
        subjectTemplate: input.subjectTemplate,
        bodyTemplate: input.bodyTemplate,
        tone,
        kind,
        variablesJson: JSON.stringify(variables),
        updatedAt,
      })
      .run();
    return {
      id,
      roleTag: input.roleTag,
      subjectTemplate: input.subjectTemplate,
      bodyTemplate: input.bodyTemplate,
      tone,
      kind,
      variables,
      updatedAt,
    };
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
        ...(patch.tone !== undefined ? { tone: patch.tone } : {}),
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.variables !== undefined
          ? { variablesJson: JSON.stringify(patch.variables) }
          : {}),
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
      .map((r) => this.mapOutreach(r));
  }

  listOutreachByJob(jobId: string): Outreach[] {
    return this.db
      .select()
      .from(outreach)
      .where(eq(outreach.jobId, jobId))
      .orderBy(desc(outreach.createdAt))
      .all()
      .map((r) => this.mapOutreach(r));
  }

  listOutreachByCompany(companyId: string): Outreach[] {
    return this.db
      .select()
      .from(outreach)
      .where(eq(outreach.companyId, companyId))
      .orderBy(desc(outreach.createdAt))
      .all()
      .map((r) => this.mapOutreach(r));
  }

  getOutreach(id: string): Outreach | null {
    const row = this.db.select().from(outreach).where(eq(outreach.id, id)).get();
    return row ? this.mapOutreach(row) : null;
  }

  findExistingOutreachForJobAndEmail(
    jobId: string,
    toEmail: string,
    kind: OutreachKind = 'application',
  ): Outreach | null {
    const normalized = toEmail.trim().toLowerCase();
    const rows = this.db
      .select()
      .from(outreach)
      .where(and(eq(outreach.jobId, jobId), eq(outreach.kind, kind)))
      .all();
    const match = rows.find(
      (r) => r.toEmail.trim().toLowerCase() === normalized && r.status !== 'discarded',
    );
    return match ? this.mapOutreach(match) : null;
  }

  createOutreach(input: {
    jobId: string;
    companyId?: string | null;
    contactId?: string | null;
    toEmail: string;
    templateId?: string | null;
    kind?: OutreachKind;
    subject?: string;
    subjectOptions?: string[];
    body?: string;
    tone?: OutreachTone;
    coverLetterText?: string;
    coverLetterPath?: string | null;
    attachments?: OutreachAttachment[];
    factIds?: string[];
    companyFactIds?: string[];
    grounding?: GroundingCitation[];
    validationStatus?: Outreach['validationStatus'];
    violations?: string[];
    approvalHash?: string | null;
    approvalId?: string | null;
    confirmedSensitiveContact?: boolean;
    gmailDraftId?: string | null;
    gmailMessageId?: string | null;
    gmailThreadId?: string | null;
    status?: OutreachStatus;
    sentAt?: string | null;
    error?: string | null;
  }): Outreach {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const status = input.status ?? 'drafted';
    this.db
      .insert(outreach)
      .values({
        id,
        jobId: input.jobId,
        companyId: input.companyId ?? null,
        contactId: input.contactId ?? null,
        toEmail: input.toEmail.trim().toLowerCase(),
        templateId: input.templateId ?? null,
        kind: input.kind ?? 'application',
        subject: input.subject ?? '',
        subjectOptionsJson: JSON.stringify(input.subjectOptions ?? []),
        body: input.body ?? '',
        tone: input.tone ?? 'concise',
        coverLetterText: input.coverLetterText ?? '',
        coverLetterPath: input.coverLetterPath ?? null,
        attachmentsJson: JSON.stringify(input.attachments ?? []),
        factIdsJson: JSON.stringify(input.factIds ?? []),
        companyFactIdsJson: JSON.stringify(input.companyFactIds ?? []),
        groundingJson: JSON.stringify(input.grounding ?? []),
        validationStatus: input.validationStatus ?? 'passed',
        violationsJson: JSON.stringify(input.violations ?? []),
        approvalHash: input.approvalHash ?? null,
        approvalId: input.approvalId ?? null,
        confirmedSensitiveContact: input.confirmedSensitiveContact ?? false,
        gmailDraftId: input.gmailDraftId ?? null,
        gmailMessageId: input.gmailMessageId ?? null,
        gmailThreadId: input.gmailThreadId ?? null,
        status,
        sentAt: input.sentAt ?? null,
        updatedAt: createdAt,
        error: input.error ?? null,
        createdAt,
      })
      .run();
    return this.getOutreach(id)!;
  }

  updateOutreach(
    id: string,
    patch: Partial<{
      contactId: string | null;
      toEmail: string;
      subject: string;
      subjectOptions: string[];
      body: string;
      tone: OutreachTone;
      coverLetterText: string;
      coverLetterPath: string | null;
      attachments: OutreachAttachment[];
      factIds: string[];
      companyFactIds: string[];
      grounding: GroundingCitation[];
      validationStatus: Outreach['validationStatus'];
      violations: string[];
      approvalHash: string | null;
      approvalId: string | null;
      confirmedSensitiveContact: boolean;
      gmailDraftId: string | null;
      gmailMessageId: string | null;
      gmailThreadId: string | null;
      status: OutreachStatus;
      sentAt: string | null;
      error: string | null;
    }>,
  ): Outreach | null {
    const existing = this.getOutreach(id);
    if (!existing) return null;
    const updatedAt = new Date().toISOString();
    const sets: Partial<typeof outreach.$inferInsert> = { updatedAt };
    if (patch.contactId !== undefined) sets.contactId = patch.contactId;
    if (patch.toEmail !== undefined) sets.toEmail = patch.toEmail.trim().toLowerCase();
    if (patch.subject !== undefined) sets.subject = patch.subject;
    if (patch.subjectOptions !== undefined)
      sets.subjectOptionsJson = JSON.stringify(patch.subjectOptions);
    if (patch.body !== undefined) sets.body = patch.body;
    if (patch.tone !== undefined) sets.tone = patch.tone;
    if (patch.coverLetterText !== undefined) sets.coverLetterText = patch.coverLetterText;
    if (patch.coverLetterPath !== undefined) sets.coverLetterPath = patch.coverLetterPath;
    if (patch.attachments !== undefined) sets.attachmentsJson = JSON.stringify(patch.attachments);
    if (patch.factIds !== undefined) sets.factIdsJson = JSON.stringify(patch.factIds);
    if (patch.companyFactIds !== undefined)
      sets.companyFactIdsJson = JSON.stringify(patch.companyFactIds);
    if (patch.grounding !== undefined) sets.groundingJson = JSON.stringify(patch.grounding);
    if (patch.validationStatus !== undefined) sets.validationStatus = patch.validationStatus;
    if (patch.violations !== undefined) sets.violationsJson = JSON.stringify(patch.violations);
    if (patch.approvalHash !== undefined) sets.approvalHash = patch.approvalHash;
    if (patch.approvalId !== undefined) sets.approvalId = patch.approvalId;
    if (patch.confirmedSensitiveContact !== undefined)
      sets.confirmedSensitiveContact = patch.confirmedSensitiveContact;
    if (patch.gmailDraftId !== undefined) sets.gmailDraftId = patch.gmailDraftId;
    if (patch.gmailMessageId !== undefined) sets.gmailMessageId = patch.gmailMessageId;
    if (patch.gmailThreadId !== undefined) sets.gmailThreadId = patch.gmailThreadId;
    if (patch.status !== undefined) sets.status = patch.status;
    if (patch.sentAt !== undefined) sets.sentAt = patch.sentAt;
    if (patch.error !== undefined) sets.error = patch.error;

    this.db.update(outreach).set(sets).where(eq(outreach.id, id)).run();
    return this.getOutreach(id);
  }

  updateOutreachStatus(
    id: string,
    status: OutreachStatus,
    gmailDraftId?: string | null,
  ): Outreach | null {
    return this.updateOutreach(id, {
      status,
      ...(gmailDraftId !== undefined ? { gmailDraftId } : {}),
    });
  }

  countOutreachSince(sinceIso: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(outreach)
      .where(gte(outreach.createdAt, sinceIso))
      .get();
    return Number(row?.count ?? 0);
  }

  countSentOutreachSince(sinceIso: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(outreach)
      .where(
        and(
          inArray(outreach.status, ['approved', 'sending', 'sent', 'replied']),
          gte(outreach.createdAt, sinceIso),
        ),
      )
      .get();
    return Number(row?.count ?? 0);
  }

  getLastSentToDomain(domain: string): Outreach | null {
    const normDomain = domain.trim().toLowerCase();
    if (!normDomain) return null;
    const rows = this.db
      .select()
      .from(outreach)
      .where(inArray(outreach.status, ['sent', 'replied', 'sending']))
      .orderBy(desc(outreach.sentAt), desc(outreach.createdAt))
      .all();
    const hit = rows.find((r) => r.toEmail.split('@')[1]?.toLowerCase() === normDomain);
    return hit ? this.mapOutreach(hit) : null;
  }

  findOutreachByThreadOrMessageId(
    threadId: string | null | undefined,
    refs: readonly string[],
  ): Outreach | null {
    if (threadId) {
      const byThread = this.db
        .select()
        .from(outreach)
        .where(eq(outreach.gmailThreadId, threadId))
        .get();
      if (byThread) return this.mapOutreach(byThread);
    }
    const cleanRefs = refs.map((r) => r.trim()).filter(Boolean);
    if (cleanRefs.length > 0) {
      const byMsg = this.db
        .select()
        .from(outreach)
        .where(inArray(outreach.gmailMessageId, cleanRefs))
        .get();
      if (byMsg) return this.mapOutreach(byMsg);
    }
    return null;
  }

  listFollowUpCandidates(sentBeforeIso: string): Outreach[] {
    const sentApps = this.db
      .select()
      .from(outreach)
      .where(and(eq(outreach.kind, 'application'), eq(outreach.status, 'sent')))
      .all();

    const allRows = this.db.select().from(outreach).all();
    const jobsWithFollowUp = new Set(
      allRows.filter((r) => r.kind === 'follow_up' && r.status !== 'discarded').map((r) => r.jobId),
    );

    return sentApps
      .filter(
        (r) => Boolean(r.sentAt && r.sentAt <= sentBeforeIso) && !jobsWithFollowUp.has(r.jobId),
      )
      .map((r) => this.mapOutreach(r));
  }

  addOutreachEvent(
    outreachId: string,
    type: OutreachEventType,
    payload: Record<string, unknown> = {},
  ): OutreachEvent {
    const id = crypto.randomUUID();
    const ts = new Date().toISOString();
    this.db
      .insert(outreachEvents)
      .values({
        id,
        outreachId,
        type,
        payloadJson: JSON.stringify(payload),
        ts,
      })
      .run();
    return { id, outreachId, type, payload, ts };
  }

  listOutreachEvents(outreachId: string): OutreachEvent[] {
    return this.db
      .select()
      .from(outreachEvents)
      .where(eq(outreachEvents.outreachId, outreachId))
      .orderBy(asc(outreachEvents.ts))
      .all()
      .map((r) => ({
        id: r.id,
        outreachId: r.outreachId,
        type: r.type as OutreachEventType,
        payload: safeParseJson<Record<string, unknown>>(r.payloadJson, {}),
        ts: r.ts,
      }));
  }

  upsertEmail(input: {
    messageId: string;
    threadId?: string | null;
    fromAddr: string;
    subject: string;
    bodyText?: string | null;
    classification: EmailClassification;
    applicationId?: string | null;
    outreachId?: string | null;
    direction?: 'inbound' | 'outbound';
    receivedAt: string;
  }): EmailRecord {
    const existing = this.db
      .select()
      .from(emails)
      .where(eq(emails.messageId, input.messageId))
      .get();
    if (existing) {
      return this.mapEmail(existing);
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
        bodyText: input.bodyText ?? null,
        classification: input.classification,
        applicationId: input.applicationId ?? null,
        outreachId: input.outreachId ?? null,
        direction: input.direction ?? 'inbound',
        receivedAt: input.receivedAt,
      })
      .run();

    return {
      id,
      messageId: input.messageId,
      threadId: input.threadId ?? null,
      fromAddr: input.fromAddr,
      subject: input.subject,
      bodyText: input.bodyText ?? undefined,
      classification: input.classification,
      applicationId: input.applicationId ?? null,
      outreachId: input.outreachId ?? null,
      direction: input.direction ?? 'inbound',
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
      .map((r) => this.mapEmail(r));
  }
}
