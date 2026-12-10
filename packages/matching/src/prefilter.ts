import type { Job, ProfileFact, ProfilePreferences, Resume } from '@jobpilot/shared';
import { type EmbeddingService, cosineSimilarity } from '@jobpilot/rag';

export interface PrefilterResult {
  pass: boolean;
  prefilterScore: number;
  hardMismatches: string[];
  reasons: string[];
}

const PRIORITY_TITLE_PHRASES = [
  'full stack',
  'fullstack',
  'software engineer',
  'software developer',
  'sde',
  'swe',
  'backend engineer',
  'backend developer',
  'frontend engineer',
  'frontend developer',
  'front end',
  'back end',
  'web developer',
  'application developer',
  'founding engineer',
  'member of technical staff',
  'ai engineer',
  'ml engineer',
  'machine learning',
  'artificial intelligence',
  'deep learning',
  'llm',
  'genai',
  'generative ai',
  'nlp engineer',
  'data scientist',
  'data engineer',
  'devops',
  'site reliability',
  'sre',
  'mlops',
  'cloud engineer',
  'platform engineer',
  'infrastructure engineer',
  'associate product manager',
  'product manager',
];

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
  chennai: ['chennai', 'madras'],
  hyderabad: ['hyderabad', 'secunderabad', 'hyd'],
  pune: ['pune'],
  kolkata: ['kolkata', 'calcutta'],
  india: [
    'india',
    'bengaluru',
    'bangalore',
    'hyderabad',
    'pune',
    'mumbai',
    'delhi',
    'gurugram',
    'gurgaon',
    'noida',
    'chennai',
    'kolkata',
    'ahmedabad',
    'kochi',
    'jaipur',
    'indore',
    'chandigarh',
  ],
  'san francisco': ['san francisco', 'sf', 'bay area', 'silicon valley'],
  'new york': ['new york', 'nyc', 'manhattan', 'brooklyn'],
  london: ['london'],
  uk: ['uk', 'united kingdom', 'london', 'manchester', 'edinburgh', 'england'],
  'united kingdom': ['uk', 'united kingdom', 'london', 'manchester', 'edinburgh', 'england'],
  us: [
    'us',
    'usa',
    'united states',
    'san francisco',
    'new york',
    'austin',
    'seattle',
    'boston',
    'california',
    'texas',
  ],
  usa: ['us', 'usa', 'united states', 'san francisco', 'new york', 'austin', 'seattle', 'boston'],
  'united states': [
    'us',
    'usa',
    'united states',
    'san francisco',
    'new york',
    'austin',
    'seattle',
    'boston',
  ],
};

const FOREIGN_GEO_MARKERS: Array<{ label: string; regex: RegExp; allowedIfPrefMatches: RegExp }> = [
  {
    label: 'United States / North America',
    regex:
      /\b(us[\s-]*only|usa|united states|u\.s\.a?\.?|north america|san francisco|new york|austin|seattle|boston|chicago|los angeles|california|texas|atlanta|denver|est\/pst)\b/i,
    allowedIfPrefMatches:
      /\b(us|usa|united states|america|san francisco|sf|new york|nyc|austin|seattle|boston|chicago|california|texas)\b/i,
  },
  {
    label: 'Canada',
    regex: /\b(canada|toronto|vancouver|montreal|ottawa|waterloo)\b/i,
    allowedIfPrefMatches: /\b(canada|toronto|vancouver|montreal|ottawa)\b/i,
  },
  {
    label: 'Europe / EMEA / UK',
    regex:
      /\b(emea|europe[\s-]*only|eu[\s-]*only|uk[\s-]*only|united kingdom|germany|berlin|munich|france|paris|netherlands|amsterdam|spain|madrid|barcelona|poland|warsaw|ireland|dublin|switzerland|zurich|london)\b/i,
    allowedIfPrefMatches:
      /\b(uk|united kingdom|london|europe|eu|emea|germany|berlin|france|paris|netherlands|amsterdam|ireland|dublin|spain|poland|switzerland)\b/i,
  },
  {
    label: 'Australia / New Zealand',
    regex: /\b(australia|sydney|melbourne|brisbane|new zealand|auckland)\b/i,
    allowedIfPrefMatches: /\b(australia|sydney|melbourne|new zealand|auckland)\b/i,
  },
  {
    label: 'Latin America',
    regex: /\b(latam|latin america|brazil|mexico|argentina|colombia|chile)\b/i,
    allowedIfPrefMatches: /\b(latam|latin america|brazil|mexico|argentina|colombia|chile)\b/i,
  },
];

function containsToken(text: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
}

function matchesCityPref(
  jobLocLower: string,
  descIntroLower: string,
  prefLocLower: string,
): boolean {
  const terms = CITY_ALIASES[prefLocLower] ?? [prefLocLower];
  return terms.some(
    (term) =>
      containsToken(jobLocLower, term) ||
      (jobLocLower.trim() === '' && containsToken(descIntroLower, term)),
  );
}

const UNRELATED_TITLE_KEYWORDS = [
  'writer',
  'copywriter',
  'content editor',
  'content strategist',
  'journalist',
  'sales representative',
  'sales engineer',
  'pre-sales',
  'presales',
  'account executive',
  'account manager',
  'business development',
  'bdr',
  'sdr',
  'revenue operations',
  'telemarketer',
  'customer success',
  'customer support',
  'technical support',
  'support engineer',
  'helpdesk',
  'recruiter',
  'recruiting',
  'talent acquisition',
  'hr generalist',
  'human resources',
  'people partner',
  'marketing',
  'social media',
  'seo specialist',
  'growth manager',
  'brand manager',
  'solutions architect',
  'solutions engineer',
  'scrum master',
  'agile coach',
  'project manager',
  'salesforce',
  'workday',
  'sap ',
  'servicenow',
  'manual qa',
  'qa tester',
  'field engineer',
  'mechanical engineer',
  'electrical engineer',
  'civil engineer',
  'structural engineer',
  'manufacturing',
  'hardware engineer',
  'pcb',
  'graphic designer',
  'product designer',
  'ui/ux designer',
  'ux researcher',
  'video editor',
  'nurse',
  'physician',
  'pharmacist',
  'paralegal',
  'attorney',
  'legal counsel',
  'chef',
  'driver',
  'warehouse',
  'cashier',
  'call center',
  'bookkeeper',
  'accountant',
  'payroll',
  'executive assistant',
  'office manager',
  'data entry',
  'translator',
  'localization',
];

export function extractSalaryNumber(salaryText: string | null): number | null {
  if (!salaryText) return null;
  const matches = salaryText.replace(/,/g, '').match(/\d{4,7}/g);
  if (!matches || matches.length === 0) return null;
  const nums = matches.map((m) => Number(m)).filter((n) => !Number.isNaN(n));
  return nums.length > 0 ? Math.max(...nums) : null;
}

export function extractRequiredMinYears(description: string): number | null {
  const matches = [
    ...description.matchAll(
      /(?:minimum\s*(?:of)?\s*|at\s+least\s+)?(\d{1,2})\s*(?:\+|to|-|\u2013)?\s*\d{0,2}\s*\+?\s*(?:years?|yrs?)\s*(?:of\s+)?(?:experience|relevant|work|software|engineering|professional)?/gi,
    ),
  ];
  const years: number[] = [];
  for (const m of matches) {
    const val = Number(m[1]);
    if (!Number.isNaN(val) && val > 0 && val <= 25) {
      years.push(val);
    }
  }
  return years.length > 0 ? Math.min(...years) : null;
}

export async function prefilterJob(
  job: Pick<Job, 'title' | 'description' | 'location' | 'remote' | 'salaryText'> & {
    company?: string;
  },
  preferences: ProfilePreferences,
  facts: readonly ProfileFact[],
  embeddings?: EmbeddingService,
  resumes: readonly Resume[] = [],
): Promise<PrefilterResult> {
  const hardMismatches: string[] = [];
  const reasons: string[] = [];
  const titleLower = job.title.toLowerCase();
  const companyLower = (job.company ?? '').toLowerCase();
  const hay = `${job.title}\n${job.location}\n${job.description}`.toLowerCase();

  // Company blocklist ("Don't apply to this company again")
  for (const blocked of preferences.blockedCompanies ?? []) {
    const norm = blocked.trim().toLowerCase();
    if (norm && companyLower && (companyLower === norm || companyLower.includes(norm))) {
      hardMismatches.push(`Company "${job.company}" is on your blocklist`);
    }
  }

  // Deal-breaker checks
  for (const breaker of preferences.dealBreakers) {
    const norm = breaker.trim().toLowerCase();
    if (norm && hay.includes(norm)) {
      hardMismatches.push(`Deal-breaker matched: "${breaker}"`);
    }
  }

  // Location, City & Remote preference checks
  const jobLocLower = (job.location ?? '').toLowerCase();
  const descIntroLower = job.description.slice(0, 1000).toLowerCase();
  const userLocs = (preferences.locations ?? []).map((l) => l.trim().toLowerCase()).filter(Boolean);
  const specificCities = userLocs.filter(
    (l) => !['remote', 'anywhere', 'worldwide', 'global', 'any'].includes(l),
  );
  const explicitRemoteInCities = userLocs.some((l) =>
    ['remote', 'anywhere', 'worldwide', 'global'].includes(l),
  );
  const allowsRemote = preferences.remotePreference === 'remote_only' || explicitRemoteInCities;
  const isJobRemote = job.remote || /\bremote\b/i.test(jobLocLower);
  const cityMatched = specificCities.some((city) =>
    matchesCityPref(jobLocLower, descIntroLower, city),
  );

  const geoCheckText = `${jobLocLower}\n${descIntroLower.slice(0, 450)}`;
  const prefsCombined = userLocs.join(' ');
  const matchedForeignGeo = FOREIGN_GEO_MARKERS.find(
    (g) =>
      g.regex.test(geoCheckText) &&
      (!userLocs.length || !g.allowedIfPrefMatches.test(prefsCombined)),
  );

  if (preferences.remotePreference === 'remote_only' && !isJobRemote) {
    hardMismatches.push('Job is not marked remote (remote-only preference active)');
  } else if (preferences.remotePreference === 'onsite' && isJobRemote && !cityMatched) {
    hardMismatches.push('Job is remote-only while profile prefers onsite');
  }

  if (userLocs.length > 0) {
    if (specificCities.length > 0 && !cityMatched) {
      if (!isJobRemote || !allowsRemote || matchedForeignGeo) {
        hardMismatches.push(
          `Location "${job.location || 'Unspecified'}" does not match preferred cities (${preferences.locations.join(', ')})`,
        );
      } else if (
        jobLocLower.trim() !== '' &&
        !/\b(remote|anywhere|worldwide|global)\b/i.test(jobLocLower)
      ) {
        hardMismatches.push(
          `Location "${job.location}" does not match preferred cities (${preferences.locations.join(', ')})`,
        );
      }
    } else if (specificCities.length === 0 && allowsRemote && matchedForeignGeo && !cityMatched) {
      hardMismatches.push(
        `Geo-restricted location ("${job.location || matchedForeignGeo.label}") does not match your locations`,
      );
    }
  }

  if (cityMatched) {
    reasons.push(`Matches preferred location (${job.location || 'Target city'})`);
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

  // Experience years check
  if (preferences.yearsOfExperience !== null && preferences.yearsOfExperience !== undefined) {
    const reqYears = extractRequiredMinYears(job.description);
    if (reqYears !== null && reqYears >= preferences.yearsOfExperience + 2) {
      hardMismatches.push(
        `Requires ${reqYears}+ years experience (profile set to ${preferences.yearsOfExperience} yrs)`,
      );
    }
    if (
      preferences.yearsOfExperience < 2 &&
      /\b(senior|sr\.?|staff|principal|lead|director|vp|head of|architect)\b/i.test(job.title) &&
      !/\b(junior|associate|entry|fresher|intern)\b/i.test(job.title)
    ) {
      hardMismatches.push(
        `Seniority mismatch: "${job.title}" vs ${preferences.yearsOfExperience} yrs experience`,
      );
    }
  }

  // Reject obviously unrelated roles unless explicitly targeted by user
  const targetsJoined = preferences.targetRoles.join(' ').toLowerCase();
  for (const badRole of UNRELATED_TITLE_KEYWORDS) {
    if (titleLower.includes(badRole) && !targetsJoined.includes(badRole)) {
      hardMismatches.push(`Unrelated role category: "${job.title}"`);
      break;
    }
  }

  // Strict role relevance against target roles & priority tech/product domains IN TITLE
  let titleRoleHits = 0;
  let jdRoleHits = 0;
  for (const role of preferences.targetRoles) {
    const tokens = role
      .toLowerCase()
      .split(/[\s/,]+/)
      .filter((t) => t.length >= 2 && !['and', 'the', 'for', 'with', 'of'].includes(t));
    if (tokens.length === 0) continue;
    const titleMatched = tokens.filter(
      (t) => containsToken(titleLower, t) || titleLower.includes(t),
    ).length;
    const jdMatched = tokens.filter((t) => hay.includes(t)).length;
    titleRoleHits = Math.max(titleRoleHits, titleMatched / tokens.length);
    jdRoleHits = Math.max(jdRoleHits, jdMatched / tokens.length);
  }

  const titleDomainMatch = PRIORITY_TITLE_PHRASES.some((kw) => containsToken(titleLower, kw));
  if (titleRoleHits >= 0.45 || titleDomainMatch) {
    reasons.push('Job title aligns with your target engineering / AI / DevOps / Cloud / APM roles');
  }

  // Collect candidate technical skills from resumes & skill facts
  const skillSet = new Set<string>();
  for (const r of resumes) {
    for (const s of r.parsed?.skills ?? []) {
      const n = s.trim().toLowerCase();
      if (n.length >= 2) skillSet.add(n);
    }
  }
  for (const f of facts) {
    if (f.kind === 'skill') {
      for (const part of f.text.split(/[,;|]/)) {
        const n = part.trim().toLowerCase();
        if (n.length >= 2 && n.length <= 32) skillSet.add(n);
      }
    }
  }
  let skillMatches = 0;
  for (const skill of skillSet) {
    if (hay.includes(skill)) skillMatches += 1;
  }
  if (skillMatches >= 2) {
    reasons.push(`Matched ${skillMatches} skill(s) from your profile`);
  }

  // Require explicit title alignment with target roles or core tech domains (skills alone cannot rescue an unrelated role title)
  if (preferences.targetRoles.length > 0 && titleRoleHits < 0.4 && !titleDomainMatch) {
    hardMismatches.push(
      `Role title "${job.title}" does not match your target roles (${preferences.targetRoles.join(', ')})`,
    );
  } else if (
    preferences.targetRoles.length === 0 &&
    skillSet.size > 0 &&
    !titleDomainMatch &&
    skillMatches < 2
  ) {
    hardMismatches.push(
      `Role "${job.title}" does not align with engineering/AI/Cloud/DevOps/APM roles or skills`,
    );
  }

  // Embedding similarity against combined resume + fact text
  let embedScore = 0.4;
  if (embeddings && facts.length > 0) {
    const factSummary = [
      ...resumes.map(
        (r) => `${r.roleTag}: ${r.parsed?.summary ?? ''} ${(r.parsed?.skills ?? []).join(', ')}`,
      ),
      ...facts.slice(0, 25).map((f) => f.text),
    ]
      .filter(Boolean)
      .join('\n');
    const [jobEmb, factEmb] = await Promise.all([
      embeddings.embed(`${job.title}\n${job.description.slice(0, 2500)}`, {
        localOnlyMode: preferences.localOnlyMode,
      }),
      embeddings.embed(factSummary, {
        localOnlyMode: preferences.localOnlyMode,
      }),
    ]);
    embedScore = Math.max(0, cosineSimilarity(jobEmb.vector, factEmb.vector));
  }

  const skillFactor =
    skillSet.size > 0 ? Math.min(1, skillMatches / Math.min(6, skillSet.size)) : 0;
  const roleFactor = Math.max(titleRoleHits, titleDomainMatch ? 0.75 : jdRoleHits * 0.4);
  const prefilterScore = Math.min(
    100,
    Math.round(embedScore * 40 + roleFactor * 35 + skillFactor * 25),
  );

  return {
    pass: hardMismatches.length === 0 && prefilterScore >= 30,
    prefilterScore,
    hardMismatches,
    reasons,
  };
}
