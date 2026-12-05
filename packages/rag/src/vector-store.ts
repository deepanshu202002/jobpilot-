export interface SqliteExtensionTarget {
  loadExtension(file: string, entrypoint?: string): void;
}

export function encodeVector(vec: readonly number[]): Buffer {
  const f32 = new Float32Array(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

export function decodeVector(buf: Buffer): number[] {
  const view = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  return Array.from(view);
}

export function normalizeVector(vec: readonly number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]!;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Deterministic local embedding fallback using hashed word + character-trigram features.
 * Ensures vector search and prefiltering remain functional offline or when no embedding model is pulled.
 */
export function deterministicFallbackEmbed(text: string, dims = 128): number[] {
  const vec = new Array<number>(dims).fill(0);
  const clean = text.toLowerCase().replace(/[^a-z0-9+#.\s]/g, ' ');
  const tokens = clean.split(/\s+/).filter((t) => t.length > 1);

  const addFeature = (feat: string, weight: number) => {
    let h = 2166136261;
    for (let i = 0; i < feat.length; i++) {
      h ^= feat.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = (h >>> 0) % dims;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  };

  for (const tok of tokens) {
    addFeature(`w:${tok}`, 2.0);
    for (let i = 0; i <= tok.length - 3; i++) {
      addFeature(`g:${tok.slice(i, i + 3)}`, 0.7);
    }
  }

  return normalizeVector(vec);
}

export async function tryLoadSqliteVec(sqlite: SqliteExtensionTarget): Promise<boolean> {
  try {
    const sqliteVec = await import('sqlite-vec');
    sqliteVec.load(sqlite);
    return true;
  } catch {
    return false;
  }
}

export interface ScoredCandidate<T> {
  item: T;
  score: number;
}

export function topKSimilar<T>(
  queryVec: readonly number[],
  candidates: ReadonlyArray<{ item: T; embedding: readonly number[] }>,
  k: number,
  minScore = -1,
): Array<ScoredCandidate<T>> {
  const scored: Array<ScoredCandidate<T>> = [];
  for (const c of candidates) {
    const score = cosineSimilarity(queryVec, c.embedding);
    if (score >= minScore) {
      scored.push({ item: c.item, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}
