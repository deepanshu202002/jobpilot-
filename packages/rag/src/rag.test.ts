import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretsVault } from '@jobpilot/core';
import {
  ProfileRepository,
  ProviderRepository,
  SettingsRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import {
  EmbeddingService,
  FactRetriever,
  checkCitations,
  chunkText,
  cosineSimilarity,
  deterministicFallbackEmbed,
  factsFromParsedResume,
  heuristicParseResume,
} from './index.js';

describe('@jobpilot/rag', () => {
  it('computes normalized cosine similarity and retrieves relevant facts', async () => {
    const a = deterministicFallbackEmbed('TypeScript React Node.js Express PostgreSQL');
    const b = deterministicFallbackEmbed('Senior TypeScript Node.js Engineer with PostgreSQL');
    const c = deterministicFallbackEmbed('Clinical Nursing Pediatrics Cardiology');

    expect(cosineSimilarity(a, b)).toBeGreaterThan(cosineSimilarity(a, c));

    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const profileRepo = new ProfileRepository(handle.db);
      const providerRepo = new ProviderRepository(handle.db);
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');

      const embeddings = new EmbeddingService(providerRepo, settingsRepo, vault);
      const retriever = new FactRetriever(profileRepo, embeddings);

      const f1 = profileRepo.createFact({
        kind: 'experience',
        text: 'Built TypeScript microservices and Playwright automation at Acme Labs',
        structured: {},
      });
      const f2 = profileRepo.createFact({
        kind: 'skill',
        text: 'Python PyTorch CUDA distributed training',
        structured: {},
      });

      const hits = await retriever.retrieveRelevantFacts('TypeScript Playwright backend', { k: 2 });
      expect(hits).toHaveLength(2);
      expect(hits[0]?.id).toBe(f1.id);
      expect(checkCitations([f1.id, f2.id], new Set([f1.id, f2.id])).valid).toBe(true);
      expect(checkCitations(['missing-id'], new Set([f1.id])).missingIds).toEqual(['missing-id']);
    } finally {
      handle.close();
    }
  });

  it('chunks long documents and extracts heuristic facts', () => {
    const longText = Array.from({ length: 20 }, (_, i) => `Paragraph ${i} ` + 'x'.repeat(500)).join(
      '\n\n',
    );
    const chunks = chunkText(longText, 2500);
    expect(chunks.length).toBeGreaterThan(2);

    const parsed = heuristicParseResume(
      'Ada Lovelace\nada@example.com\ngithub.com/ada\nTechnical Skills\nTypeScript, Python, SQL\nExperience\nBuilt scalable LLM inference services at Analytical Engines Inc.',
    );
    expect(parsed.email).toBe('ada@example.com');
    expect(parsed.skills).toContain('TypeScript');
    expect(parsed.links).toContain('https://github.com/ada');
    expect(parsed.experiences.length).toBeGreaterThan(0);

    const facts = factsFromParsedResume(parsed, 'res-1');
    expect(facts.some((f) => f.kind === 'skill')).toBe(true);
    expect(facts.some((f) => f.kind === 'link')).toBe(true);
    expect(facts.some((f) => f.kind === 'experience')).toBe(true);
  });
});
