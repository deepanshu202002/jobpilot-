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

const NON_TECH_FAMILIES = new Set([
  'hr_recruiting',
  'marketing_pr',
  'finance_tax',
  'ops_strategy',
  'support_sales',
  'design',
  'solutions_arch',
]);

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
  'designer advocate',
  'demand gen',
  'public relations',
  'workplace manager',
  'customer success',
  'partner sales',
  'tax data',
  'tax manager',
  'strategic intelligence analyst',
  'marketing manager',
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
 * Evaluates ALL deterministic hard gates BEFORE any LLM scoring call without short-circuiting.
 * Non-bypassable gates (location, blocked company, deal-breaker, excluded title, work auth, employment type,
 * and unrelated non-engineering role families) are recorded independently so highRecallMode can never
 * bypass a location or deal-breaker check.
 */
const AGENCY_COMPANY_REGEX =
  /\b(staffing|placements|manpower|recruitment\s+agency|recruiting\s+agency|headhunter|hr\s+consultancy)\b/i;

const AGENCY_BODY_REGEX =
  /\b(staffing\s+(?:firm|agency|partner)|recruitment\s+agency|recruiting\s+agency|placement\s+agency|manpower\s+consultancy|hr\s+consultancy|hiring\s+for\s+(?:our|a)\s+client|on\s+behalf\s+of\s+(?:our|a)\s+client)\b/i;

export interface ExtractedCompensationInr {
  maxAnnualLpa: number | null;
  maxMonthlyInr: number | null;
  evidence: string | null;
}

/**
 * Extracts INR annual LPA and/or monthly stipend from full job description text.
 */
export function extractCompensationInr(text: string): ExtractedCompensationInr {
  let maxAnnualLpa: number | null = null;
  let maxMonthlyInr: number | null = null;
  let evidence: string | null = null;

  // Annual LPA patterns: e.g. "4 - 5.5 LPA", "6 LPA", "8 Lakhs per annum", "5.5 Lakhs p.a."
  const lpaRegex =
    /(?:(?:₹|rs\.?|inr)\s*)?(\d+(?:\.\d+)?)(?:\s*[-–to]+\s*(\d+(?:\.\d+)?))?\s*(?:lpa|lakhs?\s*(?:per\s+annum|p\.?\s*a\.?|\/\s*y(?:ea)?r|annum))\b/gi;
  for (const m of text.matchAll(lpaRegex)) {
    const high = Number(m[2] ?? m[1]);
    if (Number.isFinite(high) && high > 0 && high <= 200) {
      if (maxAnnualLpa === null || high > maxAnnualLpa) {
        maxAnnualLpa = high;
        evidence = m[0].trim();
      }
    }
  }

  // Raw annual INR patterns: e.g. "Rs 4,50,000 - 5,00,000 per annum"
  const rawAnnualRegex =
    /(?:₹|rs\.?|inr)\s*(\d[\d,]{4,9})(?:\s*[-–to]+\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]{4,9}))?\s*(?:per\s+annum|p\.?\s*a\.?|\/\s*y(?:ea)?r|annum)/gi;
  for (const m of text.matchAll(rawAnnualRegex)) {
    const rawNum = Number((m[2] ?? m[1] ?? '').replace(/,/g, ''));
    if (Number.isFinite(rawNum) && rawNum >= 100_000) {
      const lpa = rawNum / 100_000;
      if (maxAnnualLpa === null || lpa > maxAnnualLpa) {
        maxAnnualLpa = lpa;
        evidence = m[0].trim();
      }
    }
  }

  // Monthly stipend/salary patterns: e.g. "15k/month", "15,000/mo", "₹20k - ₹25k per month"
  const monthlyKRegex =
    /(?:(?:₹|rs\.?|inr)\s*)?(\d+(?:\.\d+)?)\s*k(?:\s*[-–to]+\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*k)?\s*(?:\/|\bper\s+|\b)\s*(?:month|mo|pm|p\.?\s*m\.?)\b/gi;
  for (const m of text.matchAll(monthlyKRegex)) {
    const high = Number(m[2] ?? m[1]) * 1_000;
    if (Number.isFinite(high) && high > 0) {
      if (maxMonthlyInr === null || high > maxMonthlyInr) {
        maxMonthlyInr = high;
        evidence = evidence ?? m[0].trim();
      }
    }
  }

  const monthlyFullRegex =
    /(?:₹|rs\.?|inr)\s*(\d[\d,]{3,7})(?:\s*[-–to]+\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]{3,7}))?\s*(?:\/|\bper\s+|\b)\s*(?:month|mo|pm|p\.?\s*m\.?)\b/gi;
  for (const m of text.matchAll(monthlyFullRegex)) {
    const high = Number((m[2] ?? m[1] ?? '').replace(/,/g, ''));
    if (Number.isFinite(high) && high >= 1_000) {
      if (maxMonthlyInr === null || high > maxMonthlyInr) {
        maxMonthlyInr = high;
        evidence = evidence ?? m[0].trim();
      }
    }
  }

  return { maxAnnualLpa, maxMonthlyInr, evidence };
}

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
  const comp = extractCompensationInr(`${job.title}\n${job.description}`);
  if (comp.maxAnnualLpa === null && comp.maxMonthlyInr === null) {
    unknownWarnings.push('Compensation/salary unspecified in JD');
  }
  if (/\b(?:6\s*day|six\s*day|mon(?:day)?\s*-\s*sat(?:urday)?)\b/i.test(job.description)) {
    unknownWarnings.push('Six-day workweek (Mon-Sat) mentioned');
  }

  const titleLower = job.title.toLowerCase();
  const companyLower = job.company.toLowerCase();
  const hayLower = `${job.title}\n${job.location}\n${job.description}`.toLowerCase();

  const failedGates: Array<{
    gateName: string;
    reason: string;
    evidence: string | null;
    nonBypassable: boolean;
  }> = [];

  const recordFail = (
    gateName: string,
    reason: string,
    evidence: string | null,
    nonBypassable: boolean,
  ) => {
    failedGates.push({ gateName, reason, evidence, nonBypassable });
  };

  // 1. Blocked companies (non-bypassable)
  for (const blocked of preferences.blockedCompanies ?? []) {
    const b = blocked.trim().toLowerCase();
    if (b && (companyLower === b || companyLower.includes(b))) {
      recordFail(
        'company_blocked',
        `Company "${job.company}" is on your blocklist`,
        job.company,
        true,
      );
      break;
    }
  }

  // 2. Deal-breakers (non-bypassable)
  for (const breaker of preferences.dealBreakers ?? []) {
    const br = breaker.trim().toLowerCase();
    if (br && hayLower.includes(br)) {
      recordFail('deal_breaker', `Deal-breaker matched: "${breaker}"`, breaker, true);
      break;
    }
  }

  // 3. Excluded title keywords (non-bypassable)
  const targetsCombined = (preferences.targetRoles ?? []).join(' ').toLowerCase();
  let excludedHit = false;
  for (const kw of preferences.excludedTitleKeywords ?? []) {
    const k = kw.trim().toLowerCase();
    if (k && containsToken(titleLower, k)) {
      recordFail(
        'excluded_title_keyword',
        `Title contains excluded keyword "${kw}"`,
        job.title,
        true,
      );
      excludedHit = true;
      break;
    }
  }
  if (!excludedHit) {
    for (const bad of BUILTIN_EXCLUDED_UNRELATED) {
      if (titleLower.includes(bad) && !targetsCombined.includes(bad)) {
        recordFail(
          'excluded_title_keyword',
          `Unrelated non-target role "${job.title}"`,
          job.title,
          true,
        );
        break;
      }
    }
  }

  // 4. Role alignment (targetRoles + synonyms + non-engineering rejection)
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

    if (!titleMatchesPhrase && NON_TECH_FAMILIES.has(requirements.roleFamily)) {
      recordFail(
        'role_mismatch',
        `Role "${job.title}" (${requirements.roleFamily}) does not match target roles`,
        requirements.evidence.roleFamily ?? job.title,
        true,
      );
    } else if (!titleMatchesPhrase) {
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
        recordFail(
          'role_mismatch',
          `Title "${job.title}" (family=${requirements.roleFamily}) does not match target roles (${preferences.targetRoles.join(', ')})`,
          job.title,
          false,
        );
      }
    }
  }

  // 5. Work authorization conflict (non-bypassable)
  if (requirements.workAuthorization) {
    const reqAuth = requirements.workAuthorization.toLowerCase();
    const userAuth = (preferences.workAuthorization ?? '').toLowerCase();
    const isUsClearanceOrCit =
      /ts\/sci|top\s+secret|secret\s+clearance|security\s+clearance|u\.?s\.?\s+citizen|green\s+card/i.test(
        reqAuth,
      );
    if (isUsClearanceOrCit && !/\b(us\s*citizen|green\s*card|clearance)\b/i.test(userAuth)) {
      recordFail(
        'work_authorization',
        `Work authorization/clearance conflict: requires "${requirements.workAuthorization}"`,
        requirements.evidence.workAuthorization ?? requirements.workAuthorization,
        true,
      );
    }
  }

  // 6. Employment type check (non-bypassable when explicitly mismatching)
  const allowedEmpTypes = preferences.employmentTypes ?? ['full_time'];
  if (
    requirements.employmentType !== 'unknown' &&
    allowedEmpTypes.length > 0 &&
    !allowedEmpTypes.includes(requirements.employmentType)
  ) {
    recordFail(
      'employment_type',
      `Employment type "${requirements.employmentType}" not in allowed (${allowedEmpTypes.join(', ')})`,
      requirements.evidence.employmentType ?? requirements.employmentType,
      true,
    );
  }

  // 7. Seniority check (combining extracted seniority + title cue words)
  const allowedSeniorities = (preferences.seniority ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const onlyJuniorTarget =
    allowedSeniorities.length > 0 &&
    allowedSeniorities.every((s) => s === 'intern' || s === 'entry' || s === 'junior');
  const titleHasSeniorWord =
    (/\b(senior|sr\.?|staff\+?|\bstaff\b|principal|distinguished|architect|manager|director|vp|vice\s+president|chief|head\s+of|engineering\s+head|\blead\b|tech\s+lead|systems\s+phd)\b/i.test(
      titleLower,
    ) ||
      /\b(?:scientist|engineer|developer)\s+(?:ii|iii|iv)\b/i.test(titleLower)) &&
    !/\b(intern|internship|entry|fresher|junior|associate\s+product)\b/i.test(titleLower);

  const effectiveJobSen =
    requirements.seniority !== 'unknown'
      ? requirements.seniority
      : titleHasSeniorWord
        ? 'senior'
        : 'unknown';

  if (effectiveJobSen !== 'unknown') {
    if (allowedSeniorities.length > 0) {
      if (!allowedSeniorities.includes(effectiveJobSen)) {
        const isMajorOverSeniority =
          onlyJuniorTarget && (SENIORITY_RANK[effectiveJobSen] ?? 0) >= SENIORITY_RANK.senior!;
        recordFail(
          'seniority_mismatch',
          `Job seniority "${effectiveJobSen}" is outside target seniority (${allowedSeniorities.join(', ')})`,
          requirements.evidence.seniority ?? job.title,
          isMajorOverSeniority,
        );
      }
    } else if (
      (preferences.yearsOfExperience ?? candidate.effectiveYears) < 2 &&
      (SENIORITY_RANK[effectiveJobSen] ?? 0) >= SENIORITY_RANK.senior!
    ) {
      recordFail(
        'seniority_mismatch',
        `Seniority "${effectiveJobSen}" exceeds candidate experience (${preferences.yearsOfExperience ?? candidate.effectiveYears} yrs)`,
        requirements.evidence.seniority ?? job.title,
        true,
      );
    }
  } else if (onlyJuniorTarget && titleHasSeniorWord) {
    recordFail(
      'seniority_mismatch',
      `Title "${job.title}" indicates senior/leadership role outside (${allowedSeniorities.join(', ')})`,
      job.title,
      true,
    );
  }

  // 8. Required minYears above experience + tolerance
  const prefYears =
    preferences.yearsOfExperience !== null && preferences.yearsOfExperience !== undefined
      ? Math.max(candidate.effectiveYears, preferences.yearsOfExperience)
      : candidate.effectiveYears;
  const tolerance = preferences.maxYearsGap ?? 1;
  if (requirements.minYears !== null && requirements.minYears > prefYears + tolerance) {
    recordFail(
      'years_gap',
      `Requires ${requirements.minYears}+ yrs; target/candidate has ${prefYears} yrs (tolerance ${tolerance} yr)`,
      requirements.evidence.years ?? `${requirements.minYears}+ years required`,
      requirements.minYears - prefYears >= 4,
    );
  }

  // 9. Location & Remote gate (ALWAYS evaluated; ALWAYS non-bypassable)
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
    recordFail(
      'location_mismatch',
      'Job is not remote while remote-only preference is set',
      job.location || 'Onsite/unspecified',
      true,
    );
  } else if (userLocs.length > 0 && specificCities.length > 0) {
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
      recordFail(
        'location_mismatch',
        `Location "${job.location || 'Unspecified'}" does not match preferred locations (${preferences.locations.join(', ')})`,
        job.location || foreignMatch?.label || 'Location mismatch',
        true,
      );
    }
  }

  // 10. Drop staffing / recruitment agency posts (non-bypassable)
  const companyAgencyMatch = job.company.match(AGENCY_COMPANY_REGEX);
  const bodyAgencyMatch = job.description.match(AGENCY_BODY_REGEX);
  if (companyAgencyMatch || bodyAgencyMatch) {
    recordFail(
      'agency_post',
      'Staffing/recruitment agency post excluded',
      (companyAgencyMatch?.[0] ?? bodyAgencyMatch?.[0] ?? 'agency').trim(),
      true,
    );
  }

  // 11. Compensation floor on full JD: >= 6 LPA (full-time) or >= 20k/month (internship)
  const isInternRole =
    requirements.employmentType === 'internship' || /\bintern(?:ship)?\b/i.test(titleLower);
  if (isInternRole) {
    if (comp.maxMonthlyInr !== null && comp.maxMonthlyInr < 20_000) {
      recordFail(
        'stipend_too_low',
        `Internship stipend (${Math.round(comp.maxMonthlyInr).toLocaleString('en-IN')}/month) is below 20,000/month minimum`,
        comp.evidence ?? `${comp.maxMonthlyInr}/month`,
        true,
      );
    }
  } else if (comp.maxAnnualLpa !== null && comp.maxAnnualLpa < 6) {
    recordFail(
      'compensation_too_low',
      `Full-time compensation (${comp.maxAnnualLpa} LPA) is below 6 LPA minimum`,
      comp.evidence ?? `${comp.maxAnnualLpa} LPA`,
      true,
    );
  }

  // 12. Payment / training-fee / paid-tool requests (non-bypassable)
  const paidMatch = job.description.match(
    /\b(registration\s+fee|training\s+fee|security\s+deposit|pay\s+to\s+apply|paid\s+internship\s+program|buy\s+a\s+(?:kit|laptop|course))\b/i,
  );
  if (paidMatch) {
    recordFail(
      'paid_tool',
      'Posting asks candidate for a fee, deposit, or paid training/kit',
      paidMatch[0],
      true,
    );
  }

  // 13. Excessive references gate (non-bypassable)
  const refMatch = job.description.match(
    /\b([3-9]|\d{2,})\+?\s+(?:professional\s+|manager\s+)?references\s+required\b/i,
  );
  if (refMatch) {
    recordFail('references_gate', `Requires ${refMatch[1]} references`, refMatch[0], true);
  }

  if (failedGates.length === 0) {
    return {
      passed: true,
      gateName: null,
      reason: null,
      evidence: null,
      unknownWarnings,
      failedGates: [],
      nonBypassableFailed: false,
    };
  }

  const nonBypassable = failedGates.find((g) => g.nonBypassable);
  const primary = failedGates[0]!;
  return {
    passed: false,
    gateName: primary.gateName,
    reason: primary.reason,
    evidence: primary.evidence,
    unknownWarnings,
    failedGates: failedGates.map(({ gateName, reason, evidence }) => ({
      gateName,
      reason,
      evidence,
    })),
    nonBypassableFailed: Boolean(nonBypassable),
  };
}
