import type { Job, ProfileFact, ProfilePreferences } from '@jobpilot/shared';
import { type EmbeddingService, cosineSimilarity } from '@jobpilot/rag';

export interface PrefilterResult {
  pass: boolean;
  prefilterScore: number;
  hardMismatches: string[];
  reasons: string[];
}

export function extractSalaryNumber(salaryText: string | null): number | null {
  if (!salaryText) return null;
  const matches = salaryText.replace(/,/g, '').match(/\d{4,7}/g);
  if (!matches || matches.length === 0) return null;
  const nums = matches.map((m) => Number(m)).filter((n) => !Number.isNaN(n));
  return nums.length > 0 ? Math.max(...nums) : null;
}

export async function prefilterJob(
  job: Pick<Job, 'title' | 'description' | 'location' | 'remote' | 'salaryText'>,
  preferences: ProfilePreferences,
  facts: readonly ProfileFact[],
  embeddings?: EmbeddingService,
): Promise<PrefilterResult> {
  const hardMismatches: string[] = [];
  const reasons: string[] = [];
  const hay = `${job.title}\n${job.location}\n${job.description}`.toLowerCase();

  // Deal-breaker checks
  for (const breaker of preferences.dealBreakers) {
    const norm = breaker.trim().toLowerCase();
    if (norm && hay.includes(norm)) {
      hardMismatches.push(`Deal-breaker matched: "${breaker}"`);
    }
  }

  // Remote preference check
  if (
    preferences.remotePreference === 'remote_only' &&
    !job.remote &&
    !/remote/i.test(job.location)
  ) {
    hardMismatches.push('Job is not marked remote (remote-only preference active)');
  }

  // Salary floor check if clearly specified and well below minimum
  if (preferences.minSalary !== null) {
    const maxListed = extractSalaryNumber(job.salaryText);
    if (maxListed !== null && maxListed < preferences.minSalary * 0.8) {
      hardMismatches.push(
        `Listed salary (${job.salaryText}) is below minimum (${preferences.minSalary})`,
      );
    }
  }

  // Keyword overlap with target roles & facts
  let roleHits = 0;
  for (const role of preferences.targetRoles) {
    const tokens = role
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 2);
    const matched = tokens.filter((t) => hay.includes(t));
    if (matched.length > 0) {
      roleHits += matched.length / Math.max(1, tokens.length);
    }
  }
  if (roleHits > 0) {
    reasons.push('Matches target role keywords');
  }

  // Embedding similarity against combined fact text
  let embedScore = 0.5;
  if (embeddings && facts.length > 0) {
    const factSummary = facts
      .slice(0, 20)
      .map((f) => f.text)
      .join('\n');
    const [jobEmb, factEmb] = await Promise.all([
      embeddings.embed(`${job.title}\n${job.description.slice(0, 2000)}`, {
        localOnlyMode: preferences.localOnlyMode,
      }),
      embeddings.embed(factSummary, {
        localOnlyMode: preferences.localOnlyMode,
      }),
    ]);
    embedScore = Math.max(0, cosineSimilarity(jobEmb.vector, factEmb.vector));
  }

  const prefilterScore = Math.min(100, Math.round(embedScore * 70 + Math.min(1, roleHits) * 30));

  return {
    pass: hardMismatches.length === 0 && prefilterScore >= 15,
    prefilterScore,
    hardMismatches,
    reasons,
  };
}
