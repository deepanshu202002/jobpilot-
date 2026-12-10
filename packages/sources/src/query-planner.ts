const BUILTIN_QUERY_SYNONYMS: Record<string, readonly string[]> = {
  'ai engineer': [
    'AI Engineer',
    'ML Engineer',
    'GenAI Engineer',
    'LLM Engineer',
    'Applied AI Engineer',
  ],
  'ml engineer': ['ML Engineer', 'Machine Learning Engineer', 'AI Engineer', 'MLOps Engineer'],
  'full stack developer': ['Full Stack Developer', 'Full Stack Engineer', 'Software Engineer'],
  'software engineer': ['Software Engineer', 'Software Developer', 'Backend Engineer'],
  'data analyst': ['Data Analyst', 'Business Analyst', 'Analytics Engineer'],
  'associate product manager': ['Associate Product Manager', 'Product Analyst'],
};

export interface PlannedDiscoveryQueries {
  cleanQueries: string[];
  booleanQueries: string[];
  negativeTerms: string[];
}

/**
 * Generates clean and negative-filtered queries per target role using configured synonyms
 * and career-stage negative exclusions (e.g. excluding Senior/Staff/Lead for early career).
 */
export function buildDiscoveryQueries(params: {
  targetRoles: readonly string[];
  roleSynonyms?: Record<string, readonly string[]>;
  excludedTitleKeywords?: readonly string[];
  yearsOfExperience?: number | null;
  maxQueries?: number;
}): PlannedDiscoveryQueries {
  const maxQ = params.maxQueries ?? 6;
  const cleanSet = new Set<string>();

  for (const role of params.targetRoles) {
    const trimmed = role.trim();
    if (!trimmed) continue;
    cleanSet.add(trimmed);
    const key = trimmed.toLowerCase();
    const custom = params.roleSynonyms?.[trimmed] ?? params.roleSynonyms?.[key] ?? [];
    for (const s of custom) {
      if (s.trim()) cleanSet.add(s.trim());
    }
    for (const s of BUILTIN_QUERY_SYNONYMS[key] ?? []) {
      cleanSet.add(s);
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
    for (const senTerm of ['Senior', 'Staff', 'Principal', 'Director', 'Lead', 'Manager']) {
      if (!negSet.has(senTerm)) negSet.add(senTerm);
    }
  }

  const cleanQueries = Array.from(cleanSet).slice(0, maxQ);
  const negativeTerms = Array.from(negSet);
  const negClause = negativeTerms.map((t) => (t.includes(' ') ? `-"${t}"` : `-${t}`)).join(' ');
  const booleanQueries = cleanQueries.map((q) => (negClause ? `${q} ${negClause}` : q));

  return { cleanQueries, booleanQueries, negativeTerms };
}
