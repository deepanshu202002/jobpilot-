import crypto from 'node:crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import {
  type FactInput,
  type FactKind,
  type FactProvenanceSource,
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
import {
  profile,
  profileFactVersions,
  profileFacts,
  resumes,
  tailoredDocuments,
} from '../schema.js';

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

  listFacts(
    kind?: FactKind,
    options?: { confirmedOnly?: boolean },
  ): Array<ProfileFact & { embedding: Buffer | null }> {
    const rows = kind
      ? this.db.select().from(profileFacts).where(eq(profileFacts.kind, kind)).all()
      : this.db.select().from(profileFacts).all();
    const mapped = rows.map((r) => ({
      id: r.id,
      kind: r.kind as FactKind,
      text: r.text,
      structured: JSON.parse(r.structuredJson || '{}') as Record<string, unknown>,
      sourceResumeId: r.sourceResumeId ?? null,
      provenanceSource: (r.provenanceSource as FactProvenanceSource) ?? 'user_confirmed',
      provenanceChannel: r.provenanceChannel ?? 'dashboard',
      provenanceActor: r.provenanceActor ?? 'user',
      version: r.version ?? 1,
      confirmedAt: r.confirmedAt ?? null,
      embedding: r.embedding ?? null,
      createdAt: r.createdAt,
    }));
    if (options?.confirmedOnly) {
      return mapped.filter((f) => f.provenanceSource !== 'pending_confirmation');
    }
    return mapped;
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
      provenanceSource: (r.provenanceSource as FactProvenanceSource) ?? 'user_confirmed',
      provenanceChannel: r.provenanceChannel ?? 'dashboard',
      provenanceActor: r.provenanceActor ?? 'user',
      version: r.version ?? 1,
      confirmedAt: r.confirmedAt ?? null,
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
      provenanceSource: (r.provenanceSource as FactProvenanceSource) ?? 'user_confirmed',
      provenanceChannel: r.provenanceChannel ?? 'dashboard',
      provenanceActor: r.provenanceActor ?? 'user',
      version: r.version ?? 1,
      confirmedAt: r.confirmedAt ?? null,
      createdAt: r.createdAt,
    }));
  }

  getFactVersions(factId: string) {
    return this.db
      .select()
      .from(profileFactVersions)
      .where(eq(profileFactVersions.factId, factId))
      .all();
  }

  createFact(
    input: FactInput & {
      id?: string;
      embedding?: Buffer | null;
      provenanceSource?: FactProvenanceSource;
      provenanceChannel?: string;
      provenanceActor?: string;
      confirmedAt?: string | null;
    },
  ): ProfileFact {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const provenanceSource = input.provenanceSource ?? 'user_confirmed';
    const provenanceChannel = input.provenanceChannel ?? 'dashboard';
    const provenanceActor = input.provenanceActor ?? 'user';
    const confirmedAt = input.confirmedAt ?? (provenanceSource === 'user_confirmed' ? now : null);

    this.db.transaction((tx) => {
      tx.insert(profileFacts)
        .values({
          id,
          kind: input.kind,
          text: input.text,
          structuredJson: JSON.stringify(input.structured ?? {}),
          sourceResumeId: input.sourceResumeId ?? null,
          provenanceSource,
          provenanceChannel,
          provenanceActor,
          version: 1,
          confirmedAt,
          embedding: input.embedding ?? null,
          createdAt: now,
        })
        .run();

      tx.insert(profileFactVersions)
        .values({
          id: crypto.randomUUID(),
          factId: id,
          version: 1,
          kind: input.kind,
          text: input.text,
          structuredJson: JSON.stringify(input.structured ?? {}),
          provenanceSource,
          provenanceChannel,
          provenanceActor,
          confirmedAt,
          createdAt: now,
        })
        .run();
    });
    const created = this.getFact(id);
    if (!created) throw new Error('Failed to create fact');
    return created;
  }

  updateFact(
    id: string,
    patch: Partial<FactInput> & {
      embedding?: Buffer | null;
      provenanceSource?: FactProvenanceSource;
      provenanceChannel?: string;
      provenanceActor?: string;
      confirmedAt?: string | null;
    },
  ): ProfileFact | null {
    const existing = this.getFact(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextVersion = (existing.version ?? 1) + 1;
    const nextKind = patch.kind ?? existing.kind;
    const nextText = patch.text ?? existing.text;
    const nextStructured = patch.structured ?? existing.structured;
    const nextSource = patch.provenanceSource ?? existing.provenanceSource ?? 'user_confirmed';
    const nextChannel = patch.provenanceChannel ?? existing.provenanceChannel ?? 'dashboard';
    const nextActor = patch.provenanceActor ?? existing.provenanceActor ?? 'user';
    const nextConfirmedAt =
      patch.confirmedAt !== undefined
        ? patch.confirmedAt
        : nextSource === 'user_confirmed'
          ? now
          : (existing.confirmedAt ?? null);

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
          provenanceSource: nextSource,
          provenanceChannel: nextChannel,
          provenanceActor: nextActor,
          version: nextVersion,
          confirmedAt: nextConfirmedAt,
        })
        .where(eq(profileFacts.id, id))
        .run();

      tx.insert(profileFactVersions)
        .values({
          id: crypto.randomUUID(),
          factId: id,
          version: nextVersion,
          kind: nextKind,
          text: nextText,
          structuredJson: JSON.stringify(nextStructured),
          provenanceSource: nextSource,
          provenanceChannel: nextChannel,
          provenanceActor: nextActor,
          confirmedAt: nextConfirmedAt,
          createdAt: now,
        })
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
