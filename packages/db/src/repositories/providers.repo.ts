import crypto from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ProviderConfig, ProviderUsage } from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import { providerConfigs, providerUsage } from '../schema.js';

export interface UpsertProviderRecord {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  embeddingModel?: string | null;
  priority: number;
  enabled: boolean;
  localOnly: boolean;
  keySecretRef?: string | null;
  rpmLimit: number;
  dailyLimit: number;
}

export class ProviderRepository {
  constructor(private readonly db: JobpilotDb) {}

  list(): ProviderConfig[] {
    const rows = this.db
      .select()
      .from(providerConfigs)
      .orderBy(asc(providerConfigs.priority))
      .all();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      baseUrl: r.baseUrl,
      model: r.model,
      embeddingModel: r.embeddingModel ?? null,
      priority: r.priority,
      enabled: r.enabled,
      localOnly: r.localOnly,
      keySecretRef: r.keySecretRef ?? null,
      hasApiKey: Boolean(r.keySecretRef),
      rpmLimit: r.rpmLimit,
      dailyLimit: r.dailyLimit,
    }));
  }

  getById(id: string): ProviderConfig | null {
    const r = this.db.select().from(providerConfigs).where(eq(providerConfigs.id, id)).get();
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      baseUrl: r.baseUrl,
      model: r.model,
      embeddingModel: r.embeddingModel ?? null,
      priority: r.priority,
      enabled: r.enabled,
      localOnly: r.localOnly,
      keySecretRef: r.keySecretRef ?? null,
      hasApiKey: Boolean(r.keySecretRef),
      rpmLimit: r.rpmLimit,
      dailyLimit: r.dailyLimit,
    };
  }

  upsert(input: UpsertProviderRecord): ProviderConfig {
    this.db
      .insert(providerConfigs)
      .values({
        id: input.id,
        name: input.name,
        baseUrl: input.baseUrl,
        model: input.model,
        embeddingModel: input.embeddingModel ?? null,
        priority: input.priority,
        enabled: input.enabled,
        localOnly: input.localOnly,
        keySecretRef: input.keySecretRef ?? null,
        rpmLimit: input.rpmLimit,
        dailyLimit: input.dailyLimit,
      })
      .onConflictDoUpdate({
        target: providerConfigs.id,
        set: {
          name: input.name,
          baseUrl: input.baseUrl,
          model: input.model,
          embeddingModel: input.embeddingModel ?? null,
          priority: input.priority,
          enabled: input.enabled,
          localOnly: input.localOnly,
          ...(input.keySecretRef !== undefined ? { keySecretRef: input.keySecretRef } : {}),
          rpmLimit: input.rpmLimit,
          dailyLimit: input.dailyLimit,
        },
      })
      .run();
    const saved = this.getById(input.id);
    if (!saved) {
      throw new Error(`Failed to persist provider ${input.id}`);
    }
    return saved;
  }

  delete(id: string): void {
    this.db.delete(providerConfigs).where(eq(providerConfigs.id, id)).run();
  }

  getUsageForDay(providerId: string, day: string): ProviderUsage | null {
    const row = this.db
      .select()
      .from(providerUsage)
      .where(and(eq(providerUsage.providerId, providerId), eq(providerUsage.day, day)))
      .get();
    return row ?? null;
  }

  listUsage(day?: string): ProviderUsage[] {
    if (day) {
      return this.db.select().from(providerUsage).where(eq(providerUsage.day, day)).all();
    }
    return this.db.select().from(providerUsage).all();
  }

  incrementUsage(
    providerId: string,
    day: string,
    delta: { requests?: number; tokens?: number; errors?: number },
  ): void {
    const id = crypto.randomUUID();
    const reqs = delta.requests ?? 0;
    const toks = delta.tokens ?? 0;
    const errs = delta.errors ?? 0;

    this.db
      .insert(providerUsage)
      .values({
        id,
        providerId,
        day,
        requests: reqs,
        tokens: toks,
        errors: errs,
      })
      .onConflictDoUpdate({
        target: [providerUsage.providerId, providerUsage.day],
        set: {
          requests: sql`${providerUsage.requests} + ${reqs}`,
          tokens: sql`${providerUsage.tokens} + ${toks}`,
          errors: sql`${providerUsage.errors} + ${errs}`,
        },
      })
      .run();
  }
}
