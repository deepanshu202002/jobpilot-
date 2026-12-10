import type { GateResult, Job, JobRequirements, ProfilePreferences } from '@jobpilot/shared';
import type { CandidateExperienceSummary } from './candidate.js';

const DEFAULT_ROLE_SYNONYMS: Record<string, readonly string[]> = {
  'ai engineer': [
    'ai engineer',
    'artificial intelligence engineer',
    'applied ai',
    'genai',
    'generative ai',
    'llm engineer',
    'agentic ai',
    'ai developer',
    'ml engineer',
    'machine learning engineer',
  ],
  'ml engineer': [
    'ml engineer',
    'machine learning engineer',
    'ai engineer',
    'applied scientist',
    'mlops',
    'deep learning engineer',
    'nlp engineer',
  ],
  'full stack developer': [
    'full stack developer',
    'full stack engineer',
    'fullstack developer',
    'fullstack engineer',
    'software engineer',
    'software developer',
    'sde',
    'web developer',
  ],
  'software engineer': [
    'software engineer',
    'software developer',
    'sde',
    'swe',
    'backend engineer',
    'full stack engineer',
    'application developer',
  ],
  'backend engineer': [
    'backend engineer',
    'backend developer',
    'back end engineer',
    'software engineer',
    'api engineer',
  ],
  'data analyst': ['data analyst', 'business analyst', 'analytics engineer', 'bi analyst'],
  'associate product manager': ['associate product manager', 'apm', 'junior product manager'],
};

const CITY_ALIASES: Record<string, readonly string[]> = {
  bengaluru: ['bengaluru', 'bangalore', 'blr'],
  bangalore: ['bengaluru', 'bangalore', 'blr'],
  'delhi ncr': [
    'delhi',
    'new delhi',
    'ncr',
    'gurugram',
    'gurgaon',
    'noida',
    'faridabad',
    'ghaziabad',
  ],
  delhi: ['delhi', 'new delhi', 'ncr', 'gurugram', 'gurgaon', 'noida'],
  ncr: ['delhi', 'new delhi', 'ncr', 'gurugram', 'gurgaon', 'noida'],
  gurugram: ['gurugram', 'gurgaon', 'delhi ncr', 'ncr'],
  gurgaon: ['gurugram', 'gurgaon', 'delhi ncr', 'ncr'],
  mumbai: ['mumbai', 'bombay', 'navi mumbai', 'thane'],
  hyderabad: ['hyderabad', 'secunderabad', 'hyd'],
  pune: ['pune'],
  chennai: ['chennai', 'madras'],
  noida: ['noida', 'delhi ncr', 'ncr'],
  india: [
    'india',
    'bengaluru',
    'bangalore',
    'gurugram',
    'gurgaon',
    'noida',
    'mumbai',
    'hyderabad',
    'pune',
    'chennai',
    'delhi',
  ],
};

const FOREIGN_GEO_MARKERS: Array<{ label: string; regex: RegExp; allowedIfPrefMatches: RegExp }> = [
  {
    label: 'United States',
    regex:
      /\b(us[\s-]*only|usa|united states|u\.s\.a?\.?|san francisco|new york|austin|seattle|boston|chicago|california|texas)\b/i,
    allowedIfPrefMatches:
      /\b(us|usa|united states|america|san francisco|sf|new york|nyc|austin|seattle|boston|california|texas)\b/i,
  },
  {
    label: 'Europe / UK',
    regex:
      /\b(emea|europe[\s-]*only|eu[\s-]*only|uk[\s-]*only|united kingdom|germany|berlin|france|paris|london)\b/i,
    allowedIfPrefMatches:
      /\b(uk|united kingdom|london|europe|eu|emea|germany|berlin|france|paris)\b/i,
  },
  {
    label: 'Canada',
    regex: /\b(canada|toronto|vancouver|montreal|ottawa)\b/i,
    allowedIfPrefMatches: /\b(canada|toronto|vancouver|montreal|ottawa)\b/i,
  },
  {
    label: 'Australia',
    regex: /\b(australia|sydney|melbourne|brisbane|new zealand|auckland)\b/i,
    allowedIfPrefMatches: /\b(australia|sydney|melbourne|new zealand|auckland)\b/i,
  },
];

const SENIORITY_RANK: Record<string, number> = {
  intern: 0,
  entry: 1,
  junior: 2,
  mid: 3,
  senior: 4,
  lead: 5,
  manager: 5,
  executive: 6,
};

const BUILTIN_EXCLUDED_UNRELATED = [
  'account executive',
  'sales representative',
  'business development',
  'bdr',
  'sdr',
  'customer support',
  'service desk',
  'helpdesk',
  'recruiter',
  'talent acquisition',
  'deployment strategist',
  'nurse',
  'physician',
  'accountant',
  'paralegal',
];

function containsToken(text: string, token: string): boolean {
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${esc}\\b`, 'i').test(text);
}

/**
 * Evaluates deterministic hard gates BEFORE any LLM scoring call.
 * Unknown fields do NOT auto-reject — they add warnings and lower downstream confidence.
 */
export function evaluateHardGates(
  job: Pick<Job, 'title' | 'company' | 'location' | 'remote' | 'description'>,
  requirements: JobRequirements,
  candidate: CandidateExperienceSummary,
  preferences: ProfilePreferences,
): GateResult {
  const unknownWarnings: string[] = [];
  if (requirements.minYears === null)
    unknownWarnings.push('Required experience years unknown in JD');
  if (requirements.seniority === 'unknown') unknownWarnings.push('Job seniority level unknown');
  if (requirements.employmentType === 'unknown')
    unknownWarnings.push('Employment type unspecified');
  if (requirements.mustHaveSkills.length === 0)
    unknownWarnings.push('No explicit required skills extracted');

  const titleLower = job.title.toLowerCase();
  const companyLower = job.company.toLowerCase();
  const hayLower = `${job.title}\n${job.location}\n${job.description}`.toLowerCase();

  // 1. Blocked companies
  for (const blocked of preferences.blockedCompanies ?? []) {
    const b = blocked.trim().toLowerCase();
    if (b && (companyLower === b || companyLower.includes(b))) {
      return {
        passed: false,
        gateName: 'company_blocked',
        reason: `Company "${job.company}" is on your blocklist`,
        evidence: job.company,
        unknownWarnings,
      };
    }
  }

  // 2. Deal-breakers
  for (const breaker of preferences.dealBreakers ?? []) {
    const br = breaker.trim().toLowerCase();
    if (br && hayLower.includes(br)) {
      return {
        passed: false,
        gateName: 'deal_breaker',
        reason: `Deal-breaker matched: "${breaker}"`,
        evidence: breaker,
        unknownWarnings,
      };
    }
  }

  // 3. Excluded title keywords
  const targetsCombined = (preferences.targetRoles ?? []).join(' ').toLowerCase();
  for (const kw of preferences.excludedTitleKeywords ?? []) {
    const k = kw.trim().toLowerCase();
    if (k && containsToken(titleLower, k)) {
      return {
        passed: false,
        gateName: 'excluded_title_keyword',
        reason: `Title contains excluded keyword "${kw}"`,
        evidence: job.title,
        unknownWarnings,
      };
    }
  }
  for (const bad of BUILTIN_EXCLUDED_UNRELATED) {
    if (titleLower.includes(bad) && !targetsCombined.includes(bad)) {
      return {
        passed: false,
        gateName: 'excluded_title_keyword',
        reason: `Unrelated non-target role "${job.title}"`,
        evidence: job.title,
        unknownWarnings,
      };
    }
  }

  // 4. Role alignment (targetRoles + synonyms)
  if ((preferences.targetRoles ?? []).length > 0) {
    const allowedPhrases = new Set<string>();
    for (const r of preferences.targetRoles) {
      const rl = r.trim().toLowerCase();
      if (!rl) continue;
      allowedPhrases.add(rl);
      for (const syn of preferences.roleSynonyms?.[rl] ?? preferences.roleSynonyms?.[r] ?? []) {
        allowedPhrases.add(syn.toLowerCase());
      }
      for (const syn of DEFAULT_ROLE_SYNONYMS[rl] ?? []) {
        allowedPhrases.add(syn);
      }
    }

    const titleMatchesPhrase = Array.from(allowedPhrases).some((phrase) => {
      if (titleLower.includes(phrase)) return true;
      const tokens = phrase.split(/[\s/,]+/).filter((t) => t.length >= 2);
      return (
        tokens.length > 0 &&
        tokens.filter((t) => containsToken(titleLower, t)).length >= Math.ceil(tokens.length * 0.6)
      );
    });

    if (!titleMatchesPhrase && requirements.roleFamily === 'support_sales') {
      return {
        passed: false,
        gateName: 'role_mismatch',
        reason: `Role "${job.title}" (${requirements.roleFamily}) does not match target roles`,
        evidence: requirements.evidence.roleFamily ?? job.title,
        unknownWarnings,
      };
    }
    if (!titleMatchesPhrase && preferences.targetRoles.length > 0) {
      // Allow close engineering domain match only if roleFamily aligns with at least one target role family
      const targetFamilies = new Set<string>(
        preferences.targetRoles.map((r) => {
          const rl = r.toLowerCase();
          if (/\b(ai|ml|machine learning|llm|genai)\b/.test(rl)) return 'ai_ml';
          if (/\bfull\s*stack\b/.test(rl)) return 'fullstack';
          if (/\bback\s*end\b/.test(rl)) return 'backend';
          if (/\bfront\s*end\b/.test(rl)) return 'frontend';
          if (/\bdata\b/.test(rl)) return 'data';
          if (/\b(devops|cloud|sre)\b/.test(rl)) return 'devops_cloud';
          if (/\bproduct\b/.test(rl)) return 'product';
          return 'software';
        }),
      );
      if (!targetFamilies.has(requirements.roleFamily)) {
        return {
          passed: false,
          gateName: 'role_mismatch',
          reason: `Title "${job.title}" (family=${requirements.roleFamily}) does not match target roles (${preferences.targetRoles.join(', ')})`,
          evidence: job.title,
          unknownWarnings,
        };
      }
    }
  }

  // 5. Work authorization conflict
  if (requirements.workAuthorization) {
    const reqAuth = requirements.workAuthorization.toLowerCase();
    const userAuth = (preferences.workAuthorization ?? '').toLowerCase();
    const isUsClearanceOrCit =
      /ts\/sci|top\s+secret|secret\s+clearance|security\s+clearance|u\.?s\.?\s+citizen|green\s+card/i.test(
        reqAuth,
      );
    if (isUsClearanceOrCit && !/\b(us\s*citizen|green\s*card|clearance)\b/i.test(userAuth)) {
      return {
        passed: false,
        gateName: 'work_authorization',
        reason: `Work authorization/clearance conflict: requires "${requirements.workAuthorization}"`,
        evidence: requirements.evidence.workAuthorization ?? requirements.workAuthorization,
        unknownWarnings,
      };
    }
  }

  // 6. Employment type check (skip unknown cleanly)
  const allowedEmpTypes = preferences.employmentTypes ?? ['full_time'];
  if (
    requirements.employmentType !== 'unknown' &&
    allowedEmpTypes.length > 0 &&
    !allowedEmpTypes.includes(requirements.employmentType)
  ) {
    return {
      passed: false,
      gateName: 'employment_type',
      reason: `Employment type "${requirements.employmentType}" not in allowed (${allowedEmpTypes.join(', ')})`,
      evidence: requirements.evidence.employmentType ?? requirements.employmentType,
      unknownWarnings,
    };
  }

  // 7. Seniority check
  const allowedSeniorities = (preferences.seniority ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (requirements.seniority !== 'unknown') {
    if (allowedSeniorities.length > 0) {
      if (!allowedSeniorities.includes(requirements.seniority)) {
        return {
          passed: false,
          gateName: 'seniority_mismatch',
          reason: `Job seniority "${requirements.seniority}" is outside target seniority (${allowedSeniorities.join(', ')})`,
          evidence: requirements.evidence.seniority ?? job.title,
          unknownWarnings,
        };
      }
    } else if (
      candidate.effectiveYears < 2 &&
      (SENIORITY_RANK[requirements.seniority] ?? 0) >= SENIORITY_RANK.senior!
    ) {
      return {
        passed: false,
        gateName: 'seniority_mismatch',
        reason: `Seniority "${requirements.seniority}" exceeds candidate effective experience (${candidate.effectiveYears} yrs)`,
        evidence: requirements.evidence.seniority ?? job.title,
        unknownWarnings,
      };
    }
  }

  // 8. Required minYears above candidate.effectiveYears + tolerance
  const tolerance = preferences.maxYearsGap ?? 1;
  if (
    requirements.minYears !== null &&
    requirements.minYears > candidate.effectiveYears + tolerance
  ) {
    return {
      passed: false,
      gateName: 'years_gap',
      reason: `Requires ${requirements.minYears}+ yrs; candidate has ${candidate.effectiveYears} yrs (tolerance ${tolerance} yr)`,
      evidence: requirements.evidence.years ?? `${requirements.minYears}+ years required`,
      unknownWarnings,
    };
  }

  // 9. Location & Remote gate
  const jobLocLower = (job.location ?? '').toLowerCase();
  const userLocs = (preferences.locations ?? []).map((l) => l.trim().toLowerCase()).filter(Boolean);
  const specificCities = userLocs.filter(
    (l) => !['remote', 'anywhere', 'worldwide', 'global', 'any'].includes(l),
  );
  const allowsRemote =
    preferences.remotePreference === 'remote_only' ||
    userLocs.some((l) => ['remote', 'anywhere', 'worldwide', 'global'].includes(l));
  const isRemote =
    job.remote || requirements.remote === 'remote' || /\bremote\b/i.test(jobLocLower);

  if (preferences.remotePreference === 'remote_only' && !isRemote) {
    return {
      passed: false,
      gateName: 'location_mismatch',
      reason: 'Job is not remote while remote-only preference is set',
      evidence: job.location || 'Onsite/unspecified',
      unknownWarnings,
    };
  }

  if (userLocs.length > 0 && specificCities.length > 0) {
    const cityMatched = specificCities.some((c) => {
      const aliases = CITY_ALIASES[c] ?? [c];
      return aliases.some((a) => containsToken(jobLocLower, a));
    });
    const prefsJoined = userLocs.join(' ');
    const foreignMatch = FOREIGN_GEO_MARKERS.find(
      (g) =>
        g.regex.test(`${jobLocLower} ${job.description.slice(0, 400)}`) &&
        !g.allowedIfPrefMatches.test(prefsJoined),
    );
    if (!cityMatched && (!isRemote || !allowsRemote || Boolean(foreignMatch))) {
      return {
        passed: false,
        gateName: 'location_mismatch',
        reason: `Location "${job.location || 'Unspecified'}" does not match preferred locations (${preferences.locations.join(', ')})`,
        evidence: job.location || foreignMatch?.label || 'Location mismatch',
        unknownWarnings,
      };
    }
  }

  return {
    passed: true,
    gateName: null,
    reason: null,
    evidence: null,
    unknownWarnings,
  };
}
