import type { Job, Resume } from '@jobpilot/shared';
import { type EmbeddingService, cosineSimilarity } from '@jobpilot/rag';

export async function selectBestResume(
  job: Pick<Job, 'title' | 'description'>,
  resumes: readonly Resume[],
  embeddings?: EmbeddingService,
  options?: { roleResumeMap?: Record<string, string>; localOnlyMode?: boolean },
): Promise<{ resume: Resume | null; reason: string }> {
  if (resumes.length === 0) {
    return { resume: null, reason: 'No resumes stored' };
  }
  if (resumes.length === 1) {
    return { resume: resumes[0]!, reason: `Only stored resume (${resumes[0]!.roleTag})` };
  }

  const titleLower = job.title.toLowerCase();

  // Check explicit roleResumeMap first
  if (options?.roleResumeMap) {
    for (const [role, resumeId] of Object.entries(options.roleResumeMap)) {
      if (titleLower.includes(role.toLowerCase())) {
        const mapped = resumes.find((r) => r.id === resumeId);
        if (mapped) {
          return { resume: mapped, reason: `Matched preferred role mapping "${role}"` };
        }
      }
    }
  }

  let bestResume = resumes.find((r) => r.isDefault) ?? resumes[0]!;
  let bestScore = -1;
  let bestReason = 'Default resume selected';

  const jobText = `${job.title}\n${job.description.slice(0, 2000)}`;
  const jobEmb = embeddings
    ? await embeddings.embed(jobText, { localOnlyMode: options?.localOnlyMode })
    : null;

  for (const r of resumes) {
    let score = r.isDefault ? 0.05 : 0;
    const roleTokens = r.roleTag
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 1);
    const titleMatches = roleTokens.filter((t) => titleLower.includes(t)).length;
    if (roleTokens.length > 0) {
      score += (titleMatches / roleTokens.length) * 0.6;
    }

    if (jobEmb && embeddings) {
      const resumeSummary = [
        r.roleTag,
        r.label,
        r.parsed?.summary ?? '',
        ...(r.parsed?.skills ?? []),
      ].join(' ');
      const resEmb = await embeddings.embed(resumeSummary, {
        localOnlyMode: options?.localOnlyMode,
      });
      score += Math.max(0, cosineSimilarity(jobEmb.vector, resEmb.vector)) * 0.4;
    }

    if (score > bestScore) {
      bestScore = score;
      bestResume = r;
      bestReason =
        titleMatches > 0
          ? `Role tag "${r.roleTag}" matches job title`
          : `Highest semantic similarity (${r.roleTag})`;
    }
  }

  return { resume: bestResume, reason: bestReason };
}
