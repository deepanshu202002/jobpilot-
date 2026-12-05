import type { FactKind, ProfileFact } from '@jobpilot/shared';
import type { ProfileRepository } from '@jobpilot/db';
import type { EmbeddingService } from './embedding.js';
import { decodeVector, encodeVector, topKSimilar } from './vector-store.js';

export class FactRetriever {
  constructor(
    private readonly profileRepo: ProfileRepository,
    private readonly embeddings: EmbeddingService,
  ) {}

  async embedAndStoreFact(factId: string, text: string, localOnlyMode?: boolean): Promise<Buffer> {
    const res = await this.embeddings.embed(text, { localOnlyMode });
    const buf = encodeVector(res.vector);
    this.profileRepo.updateFact(factId, { embedding: buf });
    return buf;
  }

  async retrieveRelevantFacts(
    query: string,
    options?: { k?: number; kinds?: readonly FactKind[]; localOnlyMode?: boolean },
  ): Promise<Array<ProfileFact & { score: number }>> {
    const k = options?.k ?? 12;
    const all = this.profileRepo.listFacts();
    const filtered = options?.kinds ? all.filter((f) => options.kinds!.includes(f.kind)) : all;

    if (filtered.length === 0) return [];

    const queryEmbed = await this.embeddings.embed(query, {
      localOnlyMode: options?.localOnlyMode,
    });

    const candidates: Array<{ item: ProfileFact; embedding: number[] }> = [];
    for (const fact of filtered) {
      let vec: number[];
      if (fact.embedding) {
        vec = decodeVector(fact.embedding);
      } else {
        const res = await this.embeddings.embed(fact.text, {
          localOnlyMode: options?.localOnlyMode,
        });
        vec = res.vector;
        this.profileRepo.updateFact(fact.id, { embedding: encodeVector(vec) });
      }
      // If vector dimensions differ (e.g. model changed vs fallback), re-embed on the fly
      if (vec.length !== queryEmbed.vector.length) {
        const res = await this.embeddings.embed(fact.text, {
          localOnlyMode: options?.localOnlyMode,
        });
        vec = res.vector;
        if (vec.length === queryEmbed.vector.length) {
          this.profileRepo.updateFact(fact.id, { embedding: encodeVector(vec) });
        }
      }
      const { embedding: _ignored, ...cleanFact } = fact;
      candidates.push({ item: cleanFact, embedding: vec });
    }

    return topKSimilar(queryEmbed.vector, candidates, k).map((hit) => ({
      ...hit.item,
      score: hit.score,
    }));
  }
}

export function checkCitations(
  citedIds: readonly string[],
  validFactIds: ReadonlySet<string>,
): { valid: boolean; missingIds: string[] } {
  const missingIds = citedIds.filter((id) => !validFactIds.has(id));
  return {
    valid: missingIds.length === 0,
    missingIds,
  };
}
