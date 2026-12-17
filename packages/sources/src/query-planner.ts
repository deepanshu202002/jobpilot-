import type { CandidateProfileInsight } from '@jobpilot/shared';

const BUILTIN_QUERY_SYNONYMS: Record<string, readonly string[]> = {
  'ai engineer': [
    'AI Engineer',
    'ML Engineer',
    'GenAI Engineer',
    'LLM Engineer',
    'Applied AI Engineer',
    'AI Application Developer',
  ],
  'ml engineer': ['ML Engineer', 'Machine Learning Engineer', 'AI Engineer', 'MLOps Engineer'],
  'full stack developer': [
    'Full Stack Developer',
    'Full Stack Engineer',
    'Software Engineer',
    'AI Application Developer',
  ],
  'software engineer': [
    'Software Engineer',
    'Software Developer',
    'Backend Engineer',
    'Full Stack Engineer',
  ],
  'data analyst': [
    'Data Analyst',
    'Business Analyst',
    'Analytics Engineer',
    'Technical Product Analyst',
  ],
  'associate product manager': [
    'Associate Product Manager',
    'Product Analyst',
    'Solutions Engineer',
  ],
};

export interface PlannedDiscoveryQueries {
  cleanQueries: string[];
  booleanQueries: string[];
  negativeTerms: string[];
  roleSources: {
    target: string[];
    cvDirect: string[];
    cvAdjacent: string[];
    cvHybrid: string[];
  };
}

/**
 * Generates clean and negative-filtered queries per target role using configured synonyms,
 * dynamically discovered CV roles (direct, adjacent, emerging/hybrid), and career-stage exclusions.
 */
export function buildDiscoveryQueries(params: {
  targetRoles: readonly string[];
  roleSynonyms?: Record<string, readonly string[]>;
  excludedTitleKeywords?: readonly string[];
  yearsOfExperience?: number | null;
  candidateInsight?: CandidateProfileInsight | null;
  maxQueries?: number;
}): PlannedDiscoveryQueries {
  const insight = params.candidateInsight;
  const hasExpanded =
    Boolean(insight) &&
    (insight!.expandedRoles.direct.length > 0 ||
      insight!.expandedRoles.adjacent.length > 0 ||
      insight!.expandedRoles.emergingHybrid.length > 0);
  const maxQ = params.maxQueries ?? (hasExpanded ? 10 : 6);
  const cleanSet = new Set<string>();
  const targetOut: string[] = [];
  const cvDirectOut: string[] = [];
  const cvAdjacentOut: string[] = [];
  const cvHybridOut: string[] = [];

  for (const role of params.targetRoles) {
    const trimmed = role.trim();
    if (!trimmed) continue;
    cleanSet.add(trimmed);
    targetOut.push(trimmed);
    const key = trimmed.toLowerCase();
    const custom = params.roleSynonyms?.[trimmed] ?? params.roleSynonyms?.[key] ?? [];
    for (const s of custom) {
      if (s.trim()) cleanSet.add(s.trim());
    }
    for (const s of BUILTIN_QUERY_SYNONYMS[key] ?? []) {
      cleanSet.add(s);
    }
  }

  if (insight) {
    for (const r of insight.expandedRoles.direct) {
      if (r.trim()) {
        cleanSet.add(r.trim());
        cvDirectOut.push(r.trim());
      }
    }
    for (const r of insight.expandedRoles.adjacent) {
      if (r.trim()) {
        cleanSet.add(r.trim());
        cvAdjacentOut.push(r.trim());
      }
    }
    for (const r of insight.expandedRoles.emergingHybrid) {
      if (r.trim()) {
        cleanSet.add(r.trim());
        cvHybridOut.push(r.trim());
      }
    }
  }

  const negSet = new Set<string>();
  for (const ex of params.excludedTitleKeywords ?? []) {
    if (ex.trim()) negSet.add(ex.trim());
  }
  if (
    params.yearsOfExperience !== null &&
    params.yearsOfExperience !== undefined &&
    params.yearsOfExperience <= 2
  ) {
    const autoNegs = hasExpanded
      ? ['Staff', 'Principal', 'Director', 'VP']
      : ['Senior', 'Staff', 'Principal', 'Lead', 'Manager', 'Director'];
    for (const senTerm of autoNegs) {
      if (!negSet.has(senTerm)) negSet.add(senTerm);
    }
  }

  const cleanQueries = Array.from(cleanSet).slice(0, maxQ);
  const negativeTerms = Array.from(negSet);
  const negClause = negativeTerms.map((t) => (t.includes(' ') ? `-"${t}"` : `-${t}`)).join(' ');
  const booleanQueries = cleanQueries.map((q) => (negClause ? `${q} ${negClause}` : q));

  return {
    cleanQueries,
    booleanQueries,
    negativeTerms,
    roleSources: {
      target: targetOut,
      cvDirect: cvDirectOut,
      cvAdjacent: cvAdjacentOut,
      cvHybrid: cvHybridOut,
    },
  };
}
