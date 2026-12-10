import type { Job, JobRequirements, Resume } from '@jobpilot/shared';
import { type EmbeddingService, cosineSimilarity } from '@jobpilot/rag';

export interface ResumeSelectionResult {
  resume: Resume | null;
  coverageScore: number;
  matchedSkills: string[];
  reason: string;
}

/**
 * Selects the best resume by explicit role mapping, roleTag title overlap,
 * per-resume skill coverage against extracted job requirements, and optional semantic similarity.
 */
export async function selectBestResume(
  job: Pick<Job, 'title' | 'description'>,
  resumes: readonly Resume[],
  embeddings?: EmbeddingService,
  options?: {
    roleResumeMap?: Record<string, string>;
    localOnlyMode?: boolean;
    requirements?: JobRequirements | null;
  },
): Promise<ResumeSelectionResult> {
  if (resumes.length === 0) {
    return { resume: null, coverageScore: 0, matchedSkills: [], reason: 'No resumes stored' };
  }

  const reqSkills = Array.from(
    new Set([
      ...(options?.requirements?.mustHaveSkills ?? []),
      ...(options?.requirements?.niceToHaveSkills ?? []),
    ]),
  ).map((s) => s.toLowerCase());

  const computeSkillCoverage = (r: Resume): { coverage: number; matched: string[] } => {
    if (reqSkills.length === 0) return { coverage: 0, matched: [] };
    const resumeBlob = [
      r.roleTag,
      r.label,
      r.parsed?.summary ?? '',
      ...(r.parsed?.skills ?? []),
      ...(r.parsed?.experiences ?? []).flatMap((ex) => [ex.title, ...ex.bullets]),
    ]
      .join(' ')
      .toLowerCase();
    const matched = reqSkills.filter((sk) => resumeBlob.includes(sk));
    return {
      coverage: matched.length / reqSkills.length,
      matched,
    };
  };

  if (resumes.length === 1) {
    const only = resumes[0]!;
    const cov = computeSkillCoverage(only);
    return {
      resume: only,
      coverageScore: Number((cov.coverage * 100).toFixed(1)),
      matchedSkills: cov.matched,
      reason:
        reqSkills.length > 0
          ? `Only stored resume (${only.roleTag}); covered ${cov.matched.length}/${reqSkills.length} extracted skills`
          : `Only stored resume (${only.roleTag})`,
    };
  }

  const titleLower = job.title.toLowerCase();

  if (options?.roleResumeMap) {
    for (const [role, resumeId] of Object.entries(options.roleResumeMap)) {
      if (titleLower.includes(role.toLowerCase())) {
        const mapped = resumes.find((r) => r.id === resumeId);
        if (mapped) {
          const cov = computeSkillCoverage(mapped);
          return {
            resume: mapped,
            coverageScore: Number((cov.coverage * 100).toFixed(1)),
            matchedSkills: cov.matched,
            reason: `Matched role map "${role}" (${mapped.roleTag}); ${cov.matched.length}/${reqSkills.length} skills covered`,
          };
        }
      }
    }
  }

  let bestResume = resumes.find((r) => r.isDefault) ?? resumes[0]!;
  let bestScore = -1;
  let bestCoverage = 0;
  let bestMatched: string[] = [];
  let bestReason = 'Default resume selected';

  const jobText = `${job.title}\n${job.description.slice(0, 3000)}`;
  const jobEmb = embeddings
    ? await embeddings.embed(jobText, { localOnlyMode: options?.localOnlyMode })
    : null;

  for (const r of resumes) {
    let score = r.isDefault ? 0.03 : 0;
    const roleTokens = r.roleTag
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 1);
    const titleMatches = roleTokens.filter((t) => titleLower.includes(t)).length;
    const roleMatchRatio = roleTokens.length > 0 ? titleMatches / roleTokens.length : 0;
    score += roleMatchRatio * 0.45;

    const cov = computeSkillCoverage(r);
    score += cov.coverage * 0.35;

    let simScore = 0;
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
      simScore = Math.max(0, cosineSimilarity(jobEmb.vector, resEmb.vector));
      score += simScore * 0.2;
    }

    if (score > bestScore) {
      bestScore = score;
      bestResume = r;
      bestCoverage = cov.coverage;
      bestMatched = cov.matched;
      bestReason =
        reqSkills.length > 0
          ? `Role "${r.roleTag}" (${Math.round(roleMatchRatio * 100)}% title fit) + ${cov.matched.length}/${reqSkills.length} skills (${Math.round(cov.coverage * 100)}%)`
          : titleMatches > 0
            ? `Role tag "${r.roleTag}" matches job title`
            : `Highest semantic similarity (${r.roleTag})`;
    }
  }

  return {
    resume: bestResume,
    coverageScore: Number((bestCoverage * 100).toFixed(1)),
    matchedSkills: bestMatched,
    reason: bestReason,
  };
}
