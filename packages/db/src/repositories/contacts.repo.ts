import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type {
  CompanyContextFact,
  CompanyRecord,
  Contact,
  ContactConfidenceLevel,
  ContactMxStatus,
  ContactStatus,
  ContactType,
  SuppressionEntry,
  SuppressionReason,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { companies, contacts, suppressionList } from '../schema.js';

export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|co|gmbh|pvt|private|limited)\.?\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export class ContactsRepository {
  constructor(private readonly db: JobpilotDb) {}

  private mapCompany(row: typeof companies.$inferSelect): CompanyRecord {
    let contextFacts: CompanyContextFact[] = [];
    try {
      contextFacts = JSON.parse(row.contextJson || '[]') as CompanyContextFact[];
    } catch {
      contextFacts = [];
    }
    return {
      id: row.id,
      name: row.name,
      normName: row.normName,
      domain: row.domain ?? null,
      careersUrl: row.careersUrl ?? null,
      contextFacts,
      fetchedAt: row.fetchedAt,
      expiresAt: row.expiresAt,
    };
  }

  private mapContact(row: typeof contacts.$inferSelect): Contact {
    return {
      id: row.id,
      companyId: row.companyId ?? null,
      companyName: row.companyName,
      jobId: row.jobId ?? null,
      email: row.email,
      name: row.name ?? null,
      roleTitle: row.roleTitle ?? null,
      type: row.type as ContactType,
      sourceUrl: row.sourceUrl,
      sourceSnippet: row.sourceSnippet,
      verifiedMx: row.verifiedMx as ContactMxStatus,
      roleBased: row.roleBased,
      domainMatch: row.domainMatch,
      confidence: row.confidence as ContactConfidenceLevel,
      confidenceScore: row.confidenceScore,
      reason: row.reason,
      status: row.status as ContactStatus,
      foundAt: row.foundAt,
      lastChecked: row.lastChecked,
      expiresAt: row.expiresAt ?? null,
    };
  }

  getCompanyById(id: string): CompanyRecord | null {
    const row = this.db.select().from(companies).where(eq(companies.id, id)).get();
    return row ? this.mapCompany(row) : null;
  }

  getCompanyByName(name: string): CompanyRecord | null {
    const norm = normalizeCompanyName(name);
    if (!norm) return null;
    const row = this.db.select().from(companies).where(eq(companies.normName, norm)).get();
    return row ? this.mapCompany(row) : null;
  }

  upsertCompany(input: {
    name: string;
    domain?: string | null;
    careersUrl?: string | null;
    contextFacts?: CompanyContextFact[];
    ttlDays?: number;
  }): CompanyRecord {
    const normName = normalizeCompanyName(input.name) || input.name.toLowerCase().trim();
    const existing = this.db.select().from(companies).where(eq(companies.normName, normName)).get();
    const now = new Date();
    const fetchedAt = now.toISOString();
    const ttlMs = (input.ttlDays ?? 7) * 86_400_000;
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    if (existing) {
      const mergedFacts =
        input.contextFacts !== undefined
          ? input.contextFacts
          : (JSON.parse(existing.contextJson || '[]') as CompanyContextFact[]);
      this.db
        .update(companies)
        .set({
          name: input.name,
          ...(input.domain !== undefined ? { domain: input.domain } : {}),
          ...(input.careersUrl !== undefined ? { careersUrl: input.careersUrl } : {}),
          contextJson: JSON.stringify(mergedFacts),
          fetchedAt,
          expiresAt,
        })
        .where(eq(companies.id, existing.id))
        .run();
      return this.getCompanyById(existing.id)!;
    }

    const id = crypto.randomUUID();
    this.db
      .insert(companies)
      .values({
        id,
        name: input.name,
        normName,
        domain: input.domain ?? null,
        careersUrl: input.careersUrl ?? null,
        contextJson: JSON.stringify(input.contextFacts ?? []),
        fetchedAt,
        expiresAt,
      })
      .run();
    return this.getCompanyById(id)!;
  }

  getContactById(id: string): Contact | null {
    const row = this.db.select().from(contacts).where(eq(contacts.id, id)).get();
    return row ? this.mapContact(row) : null;
  }

  listContactsByCompany(companyName: string): Contact[] {
    const comp = this.getCompanyByName(companyName);
    const rows = comp
      ? this.db
          .select()
          .from(contacts)
          .where(eq(contacts.companyId, comp.id))
          .orderBy(desc(contacts.confidenceScore), desc(contacts.lastChecked))
          .all()
      : this.db
          .select()
          .from(contacts)
          .where(eq(contacts.companyName, companyName))
          .orderBy(desc(contacts.confidenceScore), desc(contacts.lastChecked))
          .all();
    return rows.map((r) => this.mapContact(r));
  }

  listContactsForJob(jobId: string, companyName?: string): Contact[] {
    const jobRows = this.db
      .select()
      .from(contacts)
      .where(eq(contacts.jobId, jobId))
      .orderBy(desc(contacts.confidenceScore))
      .all()
      .map((r) => this.mapContact(r));
    if (!companyName) return jobRows;

    const compRows = this.listContactsByCompany(companyName);
    const seen = new Set(jobRows.map((c) => c.email.toLowerCase()));
    const combined = [...jobRows];
    for (const c of compRows) {
      if (!seen.has(c.email.toLowerCase())) {
        seen.add(c.email.toLowerCase());
        combined.push(c);
      }
    }
    return combined.sort((a, b) => b.confidenceScore - a.confidenceScore);
  }

  upsertContact(input: {
    companyId?: string | null;
    companyName: string;
    jobId?: string | null;
    email: string;
    name?: string | null;
    roleTitle?: string | null;
    type: ContactType;
    sourceUrl: string;
    sourceSnippet: string;
    verifiedMx: ContactMxStatus;
    roleBased: boolean;
    domainMatch: boolean;
    confidence: ContactConfidenceLevel;
    confidenceScore: number;
    reason: string;
    status: ContactStatus;
    ttlDays?: number;
  }): Contact {
    const normalizedEmail = input.email.trim().toLowerCase();
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + (input.ttlDays ?? 7) * 86_400_000).toISOString();

    const existing = input.companyId
      ? this.db
          .select()
          .from(contacts)
          .where(and(eq(contacts.email, normalizedEmail), eq(contacts.companyId, input.companyId)))
          .get()
      : this.db
          .select()
          .from(contacts)
          .where(
            and(eq(contacts.email, normalizedEmail), eq(contacts.companyName, input.companyName)),
          )
          .get();

    if (existing) {
      this.db
        .update(contacts)
        .set({
          companyId: input.companyId ?? existing.companyId,
          jobId: input.jobId ?? existing.jobId,
          name: input.name ?? existing.name,
          roleTitle: input.roleTitle ?? existing.roleTitle,
          type: input.type,
          sourceUrl: input.sourceUrl,
          sourceSnippet: input.sourceSnippet,
          verifiedMx: input.verifiedMx,
          roleBased: input.roleBased,
          domainMatch: input.domainMatch,
          confidence: input.confidence,
          confidenceScore: input.confidenceScore,
          reason: input.reason,
          status: existing.status === 'suppressed' ? 'suppressed' : input.status,
          lastChecked: nowIso,
          expiresAt,
        })
        .where(eq(contacts.id, existing.id))
        .run();
      return this.getContactById(existing.id)!;
    }

    const id = crypto.randomUUID();
    this.db
      .insert(contacts)
      .values({
        id,
        companyId: input.companyId ?? null,
        companyName: input.companyName,
        jobId: input.jobId ?? null,
        email: normalizedEmail,
        name: input.name ?? null,
        roleTitle: input.roleTitle ?? null,
        type: input.type,
        sourceUrl: input.sourceUrl,
        sourceSnippet: input.sourceSnippet,
        verifiedMx: input.verifiedMx,
        roleBased: input.roleBased,
        domainMatch: input.domainMatch,
        confidence: input.confidence,
        confidenceScore: input.confidenceScore,
        reason: input.reason,
        status: input.status,
        foundAt: nowIso,
        lastChecked: nowIso,
        expiresAt,
      })
      .run();
    return this.getContactById(id)!;
  }

  updateContactStatus(id: string, status: ContactStatus): Contact | null {
    this.db
      .update(contacts)
      .set({ status, lastChecked: new Date().toISOString() })
      .where(eq(contacts.id, id))
      .run();
    return this.getContactById(id);
  }

  listSuppression(): SuppressionEntry[] {
    return this.db
      .select()
      .from(suppressionList)
      .orderBy(desc(suppressionList.createdAt))
      .all()
      .map((r) => ({
        id: r.id,
        emailOrDomain: r.emailOrDomain,
        kind: r.kind as 'email' | 'domain',
        reason: r.reason as SuppressionReason,
        sourceMessageId: r.sourceMessageId ?? null,
        createdAt: r.createdAt,
      }));
  }

  addSuppression(input: {
    emailOrDomain: string;
    reason: SuppressionReason;
    sourceMessageId?: string | null;
  }): SuppressionEntry {
    const clean = input.emailOrDomain.trim().toLowerCase().replace(/^@/, '');
    const kind: 'email' | 'domain' = clean.includes('@') ? 'email' : 'domain';

    const existing = this.db
      .select()
      .from(suppressionList)
      .where(eq(suppressionList.emailOrDomain, clean))
      .get();
    if (existing) {
      return {
        id: existing.id,
        emailOrDomain: existing.emailOrDomain,
        kind: existing.kind as 'email' | 'domain',
        reason: existing.reason as SuppressionReason,
        sourceMessageId: existing.sourceMessageId ?? null,
        createdAt: existing.createdAt,
      };
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.db.transaction((tx) => {
      tx.insert(suppressionList)
        .values({
          id,
          emailOrDomain: clean,
          kind,
          reason: input.reason,
          sourceMessageId: input.sourceMessageId ?? null,
          createdAt,
        })
        .run();

      if (kind === 'email') {
        tx.update(contacts)
          .set({ status: 'suppressed', lastChecked: createdAt })
          .where(eq(contacts.email, clean))
          .run();
      } else {
        const allContacts = tx.select().from(contacts).all();
        for (const c of allContacts) {
          const dom = c.email.split('@')[1]?.toLowerCase();
          if (dom === clean) {
            tx.update(contacts)
              .set({ status: 'suppressed', lastChecked: createdAt })
              .where(eq(contacts.id, c.id))
              .run();
          }
        }
      }
    });

    return {
      id,
      emailOrDomain: clean,
      kind,
      reason: input.reason,
      sourceMessageId: input.sourceMessageId ?? null,
      createdAt,
    };
  }

  removeSuppression(id: string): boolean {
    return this.db.delete(suppressionList).where(eq(suppressionList.id, id)).run().changes > 0;
  }

  isEmailSuppressed(email: string): { suppressed: boolean; entry: SuppressionEntry | null } {
    const clean = email.trim().toLowerCase();
    const domain = clean.split('@')[1] ?? '';
    const entries = this.listSuppression();
    const hit =
      entries.find((e) => e.emailOrDomain === clean) ??
      (domain
        ? entries.find((e) => e.kind === 'domain' && e.emailOrDomain === domain)
        : undefined) ??
      null;
    return { suppressed: hit !== null, entry: hit };
  }
}
