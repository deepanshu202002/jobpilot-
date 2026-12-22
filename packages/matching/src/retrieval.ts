import type {
  CandidateProfileInsight,
  Job,
  Profile,
  ProfileFact,
  RETRIEVAL_STRATEGIES,
  Resume,
  TransferableSkillMatch,
} from '@jobpilot/shared';
import { type EmbeddingService, cosineSimilarity } from '@jobpilot/rag';

export type RetrievalStrategy = (typeof RETRIEVAL_STRATEGIES)[number];

export interface RetrievedJobSignal {
  jobId: string;
  included: boolean;
  strategies: RetrievalStrategy[];
  retrievalScore: number;
  matchedDirectSkills: string[];
  matchedRelatedSkills: string[];
  matchedTransferable: TransferableSkillMatch[];
  matchedProjects: string[];
  matchedResponsibilities: string[];
  matchedRoleTitles: string[];
  roleTierHint: 'direct' | 'adjacent' | 'hybrid' | 'none';
  semanticSimilarity: number;
  excludedReason: string | null;
}

export interface Stage1RetrievalSummary {
  totalEvaluated: number;
  retrievedCount: number;
  excludedCount: number;
  hitCountsByStrategy: Record<RetrievalStrategy, number>;
  signalsByJobId: Map<string, RetrievedJobSignal>;
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'you',
  'our',
  'are',
  'this',
  'that',
  'will',
  'from',
  'have',
  'has',
  'your',
  'work',
  'team',
  'role',
  'using',
  'build',
  'into',
  'such',
  'plus',
  'good',
  'strong',
  'experience',
  'years',
]);

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .map((t) => t.replace(/^\.+|\.+$/g, ''))
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
  );
}

function containsTerm(textLower: string, rawTerm: string): boolean {
  const term = rawTerm.trim().toLowerCase();
  if (!term || term.length < 2) return false;
  if (term.length <= 3) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`, 'i').test(textLower);
  }
  return textLower.includes(term);
}

function jaccardOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hits = 0;
  for (const t of a) {
    if (b.has(t)) hits += 1;
  }
  const denom = Math.min(a.size, b.size);
  return denom > 0 ? hits / denom : 0;
}

/**
 * Stage 1: OR-based High-Recall Candidate Job Retrieval.
 * Evaluates 7 retrieval strategies simultaneously so no potentially relevant opportunity
 * is dropped merely for terminology differences, non-identical job titles, equivalent tools,
 * or project-backed skills.
 */
export async function retrieveCandidateJobs(params: {
  jobs: readonly Job[];
  profile: Profile | null;
  resumes: readonly Resume[];
  facts: readonly ProfileFact[];
  insight: CandidateProfileInsight;
  embeddings?: EmbeddingService;
}): Promise<Stage1RetrievalSummary> {
  const { jobs, profile, resumes, facts, insight, embeddings } = params;
  const prefs = profile?.preferences;

  const hitCountsByStrategy: Record<RetrievalStrategy, number> = {
    exact_skill: 0,
    semantic_embedding: 0,
    related_skill: 0,
    responsibility_similarity: 0,
    title_expansion: 0,
    transferable_skill: 0,
    project_to_job: 0,
  };

  const signalsByJobId = new Map<string, RetrievedJobSignal>();

  const demonstratedSet = new Set(insight.demonstratedSkills.map((s) => s.toLowerCase()));
  const allCandidateSkills = Array.from(
    new Set([
      ...insight.demonstratedSkills,
      ...insight.listedOnlySkills,
      ...resumes.flatMap((r) => r.parsed?.skills ?? []),
    ]),
  ).filter((s) => s.trim().length >= 2);

  const responsibilityTokens = tokenize(
    [
      ...insight.experiencesSummary.flatMap((e) => [e.role, ...e.responsibilities]),
      ...facts.filter((f) => f.kind === 'experience').map((f) => f.text),
    ].join(' '),
  );

  const projectProfiles = [
    ...insight.projectsSummary.map((p) => ({
      name: p.name,
      techs: p.technologies,
      tokens: tokenize(`${p.name} ${p.technologies.join(' ')} ${p.summary}`),
    })),
    ...facts
      .filter((f) => f.kind === 'project')
      .map((f) => ({
        name: f.text.split(/[:[\]]/)[0]?.trim() || 'Project',
        techs: insight.demonstratedSkills.filter((s) => containsTerm(f.text.toLowerCase(), s)),
        tokens: tokenize(f.text),
      })),
  ];

  // Build full candidate embedding text if EmbeddingService is available
  let candidateVec: number[] | null = null;
  if (embeddings && (allCandidateSkills.length > 0 || facts.length > 0)) {
    try {
      const candidateDoc = [
        insight.capabilitySummary,
        `Demonstrated: ${insight.demonstratedSkills.join(', ')}`,
        `Roles: ${[
          ...(prefs?.targetRoles ?? []),
          ...insight.expandedRoles.direct,
          ...insight.expandedRoles.adjacent,
          ...insight.expandedRoles.emergingHybrid,
        ].join(', ')}`,
        ...insight.projectsSummary.map((p) => `${p.name}: ${p.summary}`),
        ...insight.experiencesSummary.map((e) => `${e.role}: ${e.responsibilities.join(' ')}`),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 3000);
      const emb = await embeddings.embed(candidateDoc, { localOnlyMode: prefs?.localOnlyMode });
      candidateVec = emb.vector;
    } catch {
      candidateVec = null;
    }
  }

  let retrievedCount = 0;
  let excludedCount = 0;

  for (const job of jobs) {
    const titleLower = job.title.toLowerCase();
    const companyLower = job.company.toLowerCase();
    const jdLower = `${job.title}\n${job.location}\n${job.description}`.toLowerCase();

    // Only exclude explicit user blocklists / deal-breakers
    const blockedCo = (prefs?.blockedCompanies ?? []).find((b) => {
      const n = b.trim().toLowerCase();
      return n && (companyLower === n || companyLower.includes(n));
    });
    if (blockedCo) {
      excludedCount += 1;
      signalsByJobId.set(job.id, {
        jobId: job.id,
        included: false,
        strategies: [],
        retrievalScore: 0,
        matchedDirectSkills: [],
        matchedRelatedSkills: [],
        matchedTransferable: [],
        matchedProjects: [],
        matchedResponsibilities: [],
        matchedRoleTitles: [],
        roleTierHint: 'none',
        semanticSimilarity: 0,
        excludedReason: `Blocked company: ${blockedCo}`,
      });
      continue;
    }

    const dealBreaker = (prefs?.dealBreakers ?? []).find(
      (d) => d.trim() && jdLower.includes(d.trim().toLowerCase()),
    );
    if (dealBreaker) {
      excludedCount += 1;
      signalsByJobId.set(job.id, {
        jobId: job.id,
        included: false,
        strategies: [],
        retrievalScore: 0,
        matchedDirectSkills: [],
        matchedRelatedSkills: [],
        matchedTransferable: [],
        matchedProjects: [],
        matchedResponsibilities: [],
        matchedRoleTitles: [],
        roleTierHint: 'none',
        semanticSimilarity: 0,
        excludedReason: `Deal-breaker matched: ${dealBreaker}`,
      });
      continue;
    }

    const strategies: RetrievalStrategy[] = [];
    let retrievalPoints = 0;

    // 1. Exact Skill Matching (weighted higher for demonstrated skills)
    const matchedDirectSkills: string[] = [];
    let exactWeight = 0;
    for (const sk of allCandidateSkills) {
      if (containsTerm(jdLower, sk)) {
        matchedDirectSkills.push(sk);
        exactWeight += demonstratedSet.has(sk.toLowerCase()) ? 8 : 5;
      }
    }
    if (matchedDirectSkills.length >= 1) {
      strategies.push('exact_skill');
      hitCountsByStrategy.exact_skill += 1;
      retrievalPoints += Math.min(30, exactWeight);
    }

    // 2. Semantic Embedding Similarity
    let semanticSimilarity = 0;
    if (candidateVec && embeddings) {
      try {
        const jobEmb = await embeddings.embed(`${job.title}\n${job.description.slice(0, 2500)}`, {
          localOnlyMode: prefs?.localOnlyMode,
        });
        semanticSimilarity = Math.max(0, cosineSimilarity(candidateVec, jobEmb.vector));
        if (semanticSimilarity >= 0.35) {
          strategies.push('semantic_embedding');
          hitCountsByStrategy.semantic_embedding += 1;
          retrievalPoints += Math.round(semanticSimilarity * 25);
        }
      } catch {
        // non-blocking
      }
    }

    // 3. Related & Equivalent Skill Graph Matching
    const matchedRelatedSkills: string[] = [];
    const matchedTransferable: TransferableSkillMatch[] = [];
    for (const rel of insight.skillRelationships) {
      for (const candidateTerm of [...rel.equivalents, ...rel.related]) {
        if (containsTerm(jdLower, candidateTerm)) {
          matchedRelatedSkills.push(candidateTerm);
          if (!matchedDirectSkills.some((d) => d.toLowerCase() === candidateTerm.toLowerCase())) {
            matchedTransferable.push({
              candidateSkill: rel.skill,
              targetRequirement: candidateTerm,
              rationale: `Equivalent/related capability from ${rel.skill}`,
            });
          }
        }
      }
      for (const trans of rel.transferableCapabilities) {
        const transTokens = tokenize(trans);
        const jdTokens = tokenize(jdLower.slice(0, 4000));
        const hasPhrase = containsTerm(jdLower, trans);
        const tokenHit = transTokens.size > 0 && jaccardOverlap(transTokens, jdTokens) >= 0.5;
        if (hasPhrase || tokenHit) {
          matchedTransferable.push({
            candidateSkill: rel.skill,
            targetRequirement: trans,
            rationale: `Transferable capability built with ${rel.skill}`,
          });
        }
      }
    }
    const uniqueRelated = Array.from(new Set(matchedRelatedSkills));
    if (uniqueRelated.length >= 1) {
      strategies.push('related_skill');
      hitCountsByStrategy.related_skill += 1;
      retrievalPoints += Math.min(20, uniqueRelated.length * 7);
    }

    // 4. Transferable Skill Strategy
    if (matchedTransferable.length >= 1) {
      strategies.push('transferable_skill');
      hitCountsByStrategy.transferable_skill += 1;
      retrievalPoints += Math.min(20, matchedTransferable.length * 8);
    }

    // 5. Responsibility Similarity
    const jdTokens = tokenize(job.description.slice(0, 5000));
    const matchedResponsibilities: string[] = [];
    const respOverlap = jaccardOverlap(responsibilityTokens, jdTokens);
    for (const ex of insight.experiencesSummary) {
      for (const b of ex.responsibilities) {
        const bt = tokenize(b);
        if (bt.size >= 3 && jaccardOverlap(bt, jdTokens) >= 0.35) {
          matchedResponsibilities.push(b.slice(0, 120));
        }
      }
    }
    if (respOverlap >= 0.18 || matchedResponsibilities.length >= 1) {
      strategies.push('responsibility_similarity');
      hitCountsByStrategy.responsibility_similarity += 1;
      retrievalPoints += Math.min(
        18,
        Math.round(respOverlap * 40) + matchedResponsibilities.length * 5,
      );
    }

    // 6. Title Expansion (direct + adjacent + emergingHybrid)
    const matchedRoleTitles: string[] = [];
    const matchTitleGroup = (list: readonly string[]): string[] => {
      const matched: string[] = [];
      for (const roleTitle of list) {
        const roleWords = roleTitle
          .toLowerCase()
          .split(/[\s/,]+/)
          .filter((w) => w.length >= 2 && !['and', 'the', 'for'].includes(w));
        if (roleWords.length === 0) continue;
        const hits = roleWords.filter((w) => containsTerm(titleLower, w)).length;
        if (containsTerm(titleLower, roleTitle) || hits / roleWords.length >= 0.6) {
          matched.push(roleTitle);
        }
      }
      return matched;
    };
    const directTitleHits = matchTitleGroup([
      ...(prefs?.targetRoles ?? []),
      ...insight.expandedRoles.direct,
    ]);
    const adjacentTitleHits = matchTitleGroup(insight.expandedRoles.adjacent);
    const hybridTitleHits = matchTitleGroup(insight.expandedRoles.emergingHybrid);
    matchedRoleTitles.push(...directTitleHits, ...adjacentTitleHits, ...hybridTitleHits);
    const roleTierHint: RetrievedJobSignal['roleTierHint'] =
      directTitleHits.length > 0
        ? 'direct'
        : adjacentTitleHits.length > 0
          ? 'adjacent'
          : hybridTitleHits.length > 0
            ? 'hybrid'
            : 'none';

    if (matchedRoleTitles.length >= 1) {
      strategies.push('title_expansion');
      hitCountsByStrategy.title_expansion += 1;
      retrievalPoints += roleTierHint === 'direct' ? 28 : 20;
    }

    // 7. Project-to-Job Matching
    const matchedProjects: string[] = [];
    for (const proj of projectProfiles) {
      const techHits = proj.techs.filter((t) => containsTerm(jdLower, t)).length;
      const domainOverlap = jaccardOverlap(proj.tokens, jdTokens);
      if (techHits >= 2 || domainOverlap >= 0.22) {
        matchedProjects.push(proj.name);
      }
    }
    if (matchedProjects.length >= 1) {
      strategies.push('project_to_job');
      hitCountsByStrategy.project_to_job += 1;
      retrievalPoints += Math.min(24, matchedProjects.length * 10);
    }

    // OR-based high recall inclusion: ANY meaningful retrieval strategy includes the job
    const retrievalScore = Math.min(100, retrievalPoints);
    const hasNoCvData =
      allCandidateSkills.length === 0 &&
      projectProfiles.length === 0 &&
      insight.expandedRoles.direct.length === 0;
    const included = hasNoCvData ? true : strategies.length >= 1;
    if (included) retrievedCount += 1;

    signalsByJobId.set(job.id, {
      jobId: job.id,
      included,
      strategies,
      retrievalScore,
      matchedDirectSkills: matchedDirectSkills.slice(0, 16),
      matchedRelatedSkills: uniqueRelated.slice(0, 12),
      matchedTransferable: matchedTransferable.slice(0, 8),
      matchedProjects: Array.from(new Set(matchedProjects)).slice(0, 6),
      matchedResponsibilities: matchedResponsibilities.slice(0, 4),
      matchedRoleTitles: Array.from(new Set(matchedRoleTitles)).slice(0, 6),
      roleTierHint,
      semanticSimilarity: Number(semanticSimilarity.toFixed(3)),
      excludedReason: null,
    });
  }

  return {
    totalEvaluated: jobs.length,
    retrievedCount,
    excludedCount,
    hitCountsByStrategy,
    signalsByJobId,
  };
}
