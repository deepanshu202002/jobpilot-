import crypto from 'node:crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import {
  type FactInput,
  type FactKind,
  type ParsedResume,
  type Profile,
  type ProfileFact,
  type ProfileInput,
  type ProfilePreferences,
  type Resume,
  profileLinksSchema,
  profilePreferencesSchema,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { profile, profileFacts, resumes, tailoredDocuments } from '../schema.js';

export class ProfileRepository {
  constructor(private readonly db: JobpilotDb) {}

  getProfile(): Profile | null {
    const row = this.db.select().from(profile).where(eq(profile.id, 1)).get();
    if (!row) return null;
    return {
      id: 1,
      fullName: row.fullName,
      email: row.email,
      phone: row.phone,
      location: row.location,
      links: profileLinksSchema.parse(JSON.parse(row.linksJson || '{}')),
      preferences: profilePreferencesSchema.parse(JSON.parse(row.preferencesJson || '{}')),
      updatedAt: row.updatedAt,
    };
  }

  upsertProfile(input: ProfileInput): Profile {
    const existing = this.getProfile();
    const mergedPrefs = profilePreferencesSchema.parse(
      input.preferences ?? existing?.preferences ?? {},
    );
    const now = new Date().toISOString();

    this.db
      .insert(profile)
      .values({
        id: 1,
        fullName: input.fullName,
        email: input.email ?? '',
        phone: input.phone ?? '',
        location: input.location ?? '',
        linksJson: JSON.stringify(input.links ?? {}),
        preferencesJson: JSON.stringify(mergedPrefs),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: profile.id,
        set: {
          fullName: input.fullName,
          email: input.email ?? '',
          phone: input.phone ?? '',
          location: input.location ?? '',
          linksJson: JSON.stringify(input.links ?? {}),
          preferencesJson: JSON.stringify(mergedPrefs),
          updatedAt: now,
        },
      })
      .run();

    const saved = this.getProfile();
    if (!saved) throw new Error('Failed to save profile');
    return saved;
  }

  updatePreferences(prefs: ProfilePreferences): Profile {
    const existing = this.getProfile();
    const now = new Date().toISOString();
    const validated = profilePreferencesSchema.parse(prefs);

    if (!existing) {
      return this.upsertProfile({
        fullName: 'Jobpilot User',
        email: '',
        phone: '',
        location: '',
        links: {},
        preferences: validated,
      });
    }

    this.db
      .update(profile)
      .set({
        preferencesJson: JSON.stringify(validated),
        updatedAt: now,
      })
      .where(eq(profile.id, 1))
      .run();

    const saved = this.getProfile();
    if (!saved) throw new Error('Failed to update preferences');
    return saved;
  }

  listResumes(): Resume[] {
    const rows = this.db.select().from(resumes).orderBy(desc(resumes.createdAt)).all();
    return rows.map((r) => ({
      id: r.id,
      roleTag: r.roleTag,
      label: r.label,
      filename: r.filename,
      filePath: r.filePath,
      parsed: r.parsedJson ? (JSON.parse(r.parsedJson) as ParsedResume) : null,
      isDefault: r.isDefault,
      createdAt: r.createdAt,
    }));
  }

  getResume(id: string): Resume | null {
    const r = this.db.select().from(resumes).where(eq(resumes.id, id)).get();
    if (!r) return null;
    return {
      id: r.id,
      roleTag: r.roleTag,
      label: r.label,
      filename: r.filename,
      filePath: r.filePath,
      parsed: r.parsedJson ? (JSON.parse(r.parsedJson) as ParsedResume) : null,
      isDefault: r.isDefault,
      createdAt: r.createdAt,
    };
  }

  createResume(input: {
    id?: string;
    roleTag: string;
    label: string;
    filename: string;
    filePath: string;
    parsed?: ParsedResume | null;
    isDefault?: boolean;
  }): Resume {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();

    this.db.transaction((tx) => {
      if (input.isDefault) {
        tx.update(resumes).set({ isDefault: false }).run();
      }
      tx.insert(resumes)
        .values({
          id,
          roleTag: input.roleTag,
          label: input.label,
          filename: input.filename,
          filePath: input.filePath,
          parsedJson: input.parsed ? JSON.stringify(input.parsed) : null,
          isDefault: input.isDefault ?? false,
          createdAt: now,
        })
        .run();
    });

    const created = this.getResume(id);
    if (!created) throw new Error('Failed to create resume');
    return created;
  }

  updateResume(
    id: string,
    patch: { roleTag?: string; label?: string; parsed?: ParsedResume | null; isDefault?: boolean },
  ): Resume | null {
    const existing = this.getResume(id);
    if (!existing) return null;

    this.db.transaction((tx) => {
      if (patch.isDefault) {
        tx.update(resumes).set({ isDefault: false }).run();
      }
      tx.update(resumes)
        .set({
          ...(patch.roleTag !== undefined ? { roleTag: patch.roleTag } : {}),
          ...(patch.label !== undefined ? { label: patch.label } : {}),
          ...(patch.parsed !== undefined
            ? { parsedJson: patch.parsed ? JSON.stringify(patch.parsed) : null }
            : {}),
          ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
        })
        .where(eq(resumes.id, id))
        .run();
    });

    return this.getResume(id);
  }

  deleteResume(id: string): boolean {
    const res = this.db.delete(resumes).where(eq(resumes.id, id)).run();
    return res.changes > 0;
  }

  listFacts(kind?: FactKind): Array<ProfileFact & { embedding: Buffer | null }> {
    const rows = kind
      ? this.db.select().from(profileFacts).where(eq(profileFacts.kind, kind)).all()
      : this.db.select().from(profileFacts).all();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as FactKind,
      text: r.text,
      structured: JSON.parse(r.structuredJson || '{}') as Record<string, unknown>,
      sourceResumeId: r.sourceResumeId ?? null,
      embedding: r.embedding ?? null,
      createdAt: r.createdAt,
    }));
  }

  getFact(id: string): ProfileFact | null {
    const r = this.db.select().from(profileFacts).where(eq(profileFacts.id, id)).get();
    if (!r) return null;
    return {
      id: r.id,
      kind: r.kind as FactKind,
      text: r.text,
      structured: JSON.parse(r.structuredJson || '{}') as Record<string, unknown>,
      sourceResumeId: r.sourceResumeId ?? null,
      createdAt: r.createdAt,
    };
  }

  getFactsByIds(ids: readonly string[]): ProfileFact[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .select()
      .from(profileFacts)
      .where(inArray(profileFacts.id, [...ids]))
      .all();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as FactKind,
      text: r.text,
      structured: JSON.parse(r.structuredJson || '{}') as Record<string, unknown>,
      sourceResumeId: r.sourceResumeId ?? null,
      createdAt: r.createdAt,
    }));
  }

  createFact(input: FactInput & { id?: string; embedding?: Buffer | null }): ProfileFact {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .insert(profileFacts)
      .values({
        id,
        kind: input.kind,
        text: input.text,
        structuredJson: JSON.stringify(input.structured ?? {}),
        sourceResumeId: input.sourceResumeId ?? null,
        embedding: input.embedding ?? null,
        createdAt: now,
      })
      .run();
    const created = this.getFact(id);
    if (!created) throw new Error('Failed to create fact');
    return created;
  }

  updateFact(
    id: string,
    patch: Partial<FactInput> & { embedding?: Buffer | null },
  ): ProfileFact | null {
    const existing = this.getFact(id);
    if (!existing) return null;

    this.db.transaction((tx) => {
      tx.update(profileFacts)
        .set({
          ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
          ...(patch.text !== undefined ? { text: patch.text } : {}),
          ...(patch.structured !== undefined
            ? { structuredJson: JSON.stringify(patch.structured) }
            : {}),
          ...(patch.sourceResumeId !== undefined ? { sourceResumeId: patch.sourceResumeId } : {}),
          ...(patch.embedding !== undefined ? { embedding: patch.embedding } : {}),
        })
        .where(eq(profileFacts.id, id))
        .run();

      // Mark tailored documents citing this fact as stale
      const docs = tx.select().from(tailoredDocuments).all();
      for (const doc of docs) {
        const cited = JSON.parse(doc.factIdsJson || '[]') as string[];
        if (cited.includes(id)) {
          tx.update(tailoredDocuments)
            .set({ isStale: true })
            .where(eq(tailoredDocuments.id, doc.id))
            .run();
        }
      }
    });

    return this.getFact(id);
  }

  deleteFact(id: string): boolean {
    return this.db.transaction((tx) => {
      const docs = tx.select().from(tailoredDocuments).all();
      for (const doc of docs) {
        const cited = JSON.parse(doc.factIdsJson || '[]') as string[];
        if (cited.includes(id)) {
          tx.update(tailoredDocuments)
            .set({ isStale: true })
            .where(eq(tailoredDocuments.id, doc.id))
            .run();
        }
      }
      const res = tx.delete(profileFacts).where(eq(profileFacts.id, id)).run();
      return res.changes > 0;
    });
  }

  deleteFactsByResume(resumeId: string): number {
    const res = this.db.delete(profileFacts).where(eq(profileFacts.sourceResumeId, resumeId)).run();
    return res.changes;
  }
}
