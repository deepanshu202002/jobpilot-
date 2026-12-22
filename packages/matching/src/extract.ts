import { z } from 'zod';
import { type Job, type JobRequirements, jobRequirementsSchema } from '@jobpilot/shared';
import type { LlmService } from '@jobpilot/llm';

export interface ExtractRequirementsOptions {
  llm?: LlmService;
  cache?: {
    getCachedRequirements(dedupeHash: string): JobRequirements | null;
    setCachedRequirements(dedupeHash: string, req: JobRequirements): void;
  };
  localOnlyMode?: boolean;
  skipCache?: boolean;
}

const KNOWN_SKILLS = [
  'python',
  'typescript',
  'javascript',
  'node.js',
  'nodejs',
  'react',
  'next.js',
  'nextjs',
  'fastapi',
  'django',
  'flask',
  'pytorch',
  'tensorflow',
  'scikit-learn',
  'langchain',
  'langgraph',
  'llamaindex',
  'rag',
  'llm',
  'llms',
  'genai',
  'generative ai',
  'openai',
  'gemini',
  'anthropic',
  'hugging face',
  'transformers',
  'fine-tuning',
  'prompt engineering',
  'vector database',
  'pinecone',
  'weaviate',
  'qdrant',
  'chromadb',
  'pgvector',
  'postgresql',
  'postgres',
  'mongodb',
  'redis',
  'sql',
  'nosql',
  'docker',
  'kubernetes',
  'aws',
  'gcp',
  'azure',
  'terraform',
  'ci/cd',
  'git',
  'linux',
  'java',
  'go',
  'golang',
  'rust',
  'c++',
  'graphql',
  'rest api',
  'microservices',
  'kafka',
  'spark',
  'airflow',
  'dbt',
  'snowflake',
  'tableau',
  'power bi',
  'pandas',
  'numpy',
  'mlops',
  'mlflow',
  'evals',
];

const ROLE_FAMILY_RULES: Array<{ family: string; patterns: RegExp[]; isNonTech?: boolean }> = [
  {
    family: 'hr_recruiting',
    isNonTech: true,
    patterns: [/\b(recruit(?:er|ing)|talent\s+acquisition|sourcer|hrbp|people\s+ops)\b/i],
  },
  {
    family: 'marketing_pr',
    isNonTech: true,
    patterns: [
      /\b(marketing|public\s+relations|demand\s+gen|communications|brand\s+manager|designer\s+advocate|evangelist)\b/i,
    ],
  },
  {
    family: 'finance_tax',
    isNonTech: true,
    patterns: [/\b(tax\s+data|tax\s+manager|accountant|accounting|controller|treasury|auditor)\b/i],
  },
  {
    family: 'ops_strategy',
    isNonTech: true,
    patterns: [
      /\b(strategy\s*&\s*operations|business\s+operations|workplace\s+manager|chief\s+of\s+staff|customer\s+success)\b/i,
    ],
  },
  {
    family: 'support_sales',
    isNonTech: true,
    patterns: [
      /\b(customer\s+support|service\s+desk|technical\s+support|helpdesk|sales|account\s+executive|business\s+development|bdr|sdr|deployment\s+strategist|pre-?sales)\b/i,
    ],
  },
  {
    family: 'design',
    isNonTech: true,
    patterns: [/\b(product\s+designer|ux\s+designer|ui\/ux|graphic\s+design|visual\s+design)\b/i],
  },
  {
    family: 'solutions_arch',
    isNonTech: true,
    patterns: [/\b(solutions\s+architect|enterprise\s+architect|field\s+architect)\b/i],
  },
  {
    family: 'ai_ml',
    patterns: [
      /\b(ai|ml|machine\s+learning|deep\s+learning|gen\s*ai|generative\s+ai|llm|nlp|computer\s+vision|agentic|rag|mlops|applied\s+ai|applied\s+scientist|ai\/ml)\b/i,
    ],
  },
  {
    family: 'data',
    patterns: [
      /\b(data\s+scien|data\s+analy|business\s+analy|data\s+engineer|analytics\s+engineer|bi\s+engineer|engineer\s+data)\b/i,
    ],
  },
  {
    family: 'fullstack',
    patterns: [/\b(full[\s-]*stack|mern|mean)\b/i],
  },
  {
    family: 'backend',
    patterns: [/\b(back[\s-]*end|api\s+engineer|distributed\s+systems|platform\s+engineer)\b/i],
  },
  {
    family: 'frontend',
    patterns: [/\b(front[\s-]*end|ui\s+engineer|react\s+developer|web\s+developer)\b/i],
  },
  {
    family: 'devops_cloud',
    patterns: [/\b(devops|sre|site\s+reliability|cloud\s+engineer|infrastructure\s+engineer)\b/i],
  },
  {
    family: 'product',
    patterns: [/\b(product\s+manager|associate\s+product|apm|product\s+owner)\b/i],
  },
  {
    family: 'software',
    patterns: [/\b(software\s+engineer|software\s+developer|sde|swe|application\s+developer)\b/i],
  },
  {
    family: 'qa_test',
    patterns: [/\b(qa\s+|quality\s+assurance|sdet|test\s+engineer|automation\s+tester)\b/i],
  },
  {
    family: 'mobile',
    patterns: [
      /\b(ios|android|flutter|react\s+native|swift|kotlin|mobile\s+(?:engineer|developer))\b/i,
    ],
  },
  {
    family: 'embedded',
    patterns: [/\b(embedded|firmware|fpga|asic|hardware\s+engineer)\b/i],
  },
  {
    family: 'security',
    patterns: [/\b(cybersecurity|infosec|appsec|soc\s+analyst|security\s+engineer)\b/i],
  },
];

export function stripHtmlToText(input: string): string {
  return input
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|li|div|h\d|br|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function findSentenceEvidence(text: string, matchIndex: number, matchLen: number): string {
  const start = Math.max(0, text.lastIndexOf('\n', matchIndex));
  const endNl = text.indexOf('\n', matchIndex + matchLen);
  const end =
    endNl >= 0 ? Math.min(text.length, endNl) : Math.min(text.length, matchIndex + matchLen + 100);
  return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 180);
}

/**
 * Deterministic years-of-experience extractor supporting ranges ("3-5 years"),
 * minimums ("minimum 2 yrs", "at least 4 years"), fresher/0-1 yr phrasings,
 * and common non-English / hyphenated variants while filtering out company-age phrases.
 */
export function extractYearsDeterministic(
  title: string,
  cleanDescription: string,
): {
  minYears: number | null;
  maxYears: number | null;
  freshersAllowed: boolean | null;
  evidence: string | null;
} {
  const fullText = `${title}\n${cleanDescription}`;
  let freshersAllowed: boolean | null = null;
  let fresherEvidence: string | null = null;

  const fresherMatch = fullText.match(
    /\b(freshers?\s*(?:can\s+apply|welcome|eligible|only)?|new\s+grad(?:uate)?s?|entry[\s-]*level|no\s+prior\s+experience|0[\s]*[-–—to]{1,3}[\s]*[12]\s*(?:years?|yrs?))\b/i,
  );
  if (fresherMatch && fresherMatch.index !== undefined) {
    freshersAllowed = true;
    fresherEvidence = findSentenceEvidence(fullText, fresherMatch.index, fresherMatch[0].length);
  }

  // Filter out company-history boilerplate like "10+ years in business" / "over 15 years of innovation"
  const candidates: Array<{ min: number; max: number | null; snippet: string }> = [];
  const coveredSpans: Array<[number, number]> = [];

  // Pattern A: ranges like "0-2 years", "3 - 5 yrs", "2 to 4 years of experience", "2–5 years"
  const rangeRe =
    /(?:^|[^\d.])(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?|ans|jahre|años)\b([^\n.;]{0,70})/gi;
  for (const m of fullText.matchAll(rangeRe)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const tail = m[3] ?? '';
    const idx = m.index ?? 0;
    const snippet = findSentenceEvidence(fullText, idx, m[0].length);
    if (/in\s+business|since|founded|established|history|serving/i.test(snippet)) continue;
    if (a >= 0 && b >= a && b <= 25) {
      if (
        /experience|exp\b|required|qualification|background|working|software|engineering|python|ml|ai|development/i.test(
          `${snippet} ${tail}`,
        ) ||
        fullText.length < 400
      ) {
        candidates.push({ min: a, max: b, snippet });
        coveredSpans.push([idx, idx + m[0].length]);
      }
    }
  }

  // Pattern B: minimums ("5+ years", "minimum 3 years", "at least 2 yrs", "min 4 years")
  const minRe =
    /(?:(minimum(?:\s+of)?|min\.?|at\s+least|requires?|requiring)\s+)?(\d{1,2})\s*(\+|plus)?\s*(?:years?|yrs?|ans|jahre|años)\s*(?:of\s+)?([^\n.;]{0,70})/gi;
  for (const m of fullText.matchAll(minRe)) {
    const prefix = m[1] ?? '';
    const val = Number(m[2]);
    const plus = m[3] ?? '';
    const tail = m[4] ?? '';
    const idx = m.index ?? 0;
    if (coveredSpans.some(([s, e]) => idx >= s && idx < e) && !prefix) continue;
    const snippet = findSentenceEvidence(fullText, idx, m[0].length);
    if (!prefix && !plus && !/\b(?:experience|exp)\b/i.test(tail)) continue;
    if (
      /in\s+business|founded|established|warranty|401k|pto|sabbatical|anniversary/i.test(snippet)
    ) {
      continue;
    }
    if (val >= 0 && val <= 25) {
      if (
        prefix ||
        plus ||
        /\b(?:experience|exp|work|industry|professional|relevant|software|engineering|development|hands-on|required|sales)\b/i.test(
          `${snippet} ${tail}`,
        )
      ) {
        candidates.push({ min: val, max: null, snippet });
      }
    }
  }

  // Pattern C: "up to 2 years" / "max 1 year"
  const upToRe = /(?:up\s+to|maximum\s+of|max\.?)\s*(\d{1,2})\s*(?:years?|yrs?)\b/gi;
  for (const m of fullText.matchAll(upToRe)) {
    const val = Number(m[1]);
    if (val >= 0 && val <= 10) {
      const snippet = findSentenceEvidence(fullText, m.index ?? 0, m[0].length);
      candidates.push({ min: 0, max: val, snippet });
    }
  }

  if (candidates.length === 0) {
    return {
      minYears: freshersAllowed ? 0 : null,
      maxYears: null,
      freshersAllowed,
      evidence: fresherEvidence,
    };
  }

  // Prefer authoritative overall-experience requirement when present alongside minor skill bullets
  candidates.sort((a, b) => {
    const aAuth = /\b(minimum|at\s+least|min\.?|overall|professional|industry|qualifications?|required)\b/i.test(
      a.snippet,
    )
      ? 1
      : 0;
    const bAuth = /\b(minimum|at\s+least|min\.?|overall|professional|industry|qualifications?|required)\b/i.test(
      b.snippet,
    )
      ? 1
      : 0;
    if (aAuth !== bAuth) return bAuth - aAuth;
    // If title explicitly indicates senior/staff/lead/manager/director, keep highest required year bar
    if (
      /\b(senior|sr\.?|staff|principal|lead|manager|director|architect|vp|phd)\b/i.test(title)
    ) {
      return b.min - a.min;
    }
    return a.min - b.min;
  });
  const picked = candidates[0]!;
  if (picked.min === 0) freshersAllowed = true;
  if (picked.min >= 2 && freshersAllowed === null) freshersAllowed = false;

  return {
    minYears: picked.min,
    maxYears: picked.max,
    freshersAllowed,
    evidence: picked.snippet,
  };
}

export function extractSeniorityDeterministic(
  title: string,
  cleanDescription: string,
  minYears: number | null,
  freshersAllowed: boolean | null,
  maxYears?: number | null,
): { seniority: JobRequirements['seniority']; evidence: string | null } {
  const titleLower = title.toLowerCase();
  const introLower = cleanDescription.slice(0, 240).toLowerCase();

  if (/\b(intern|internship|trainee|apprentice)\b/i.test(titleLower)) {
    return { seniority: 'intern', evidence: `Title: "${title}"` };
  }
  if (
    /\b(vp|vice\s+president|chief|cto|ceo|cio|cpo|cmo|cfo|head\s+of|engineering\s+head)\b/i.test(
      titleLower,
    ) ||
    /\bhead\s*[,:-]/i.test(titleLower)
  ) {
    return { seniority: 'executive', evidence: `Title: "${title}"` };
  }
  if (
    /\b(engineering\s+manager|associate\s+director|senior\s+manager|sr\.?\s*manager|director|\bmanager\b)\b/i.test(
      titleLower,
    ) &&
    !/\b(product\s+manager|associate\s+product)\b/i.test(titleLower)
  ) {
    return { seniority: 'manager', evidence: `Title: "${title}"` };
  }
  if (/\b(product\s+manager)\b/i.test(titleLower) && !/\bassociate\b/i.test(titleLower)) {
    if (/\b(senior|sr\.?|lead|principal|group|director)\b/i.test(titleLower)) {
      return { seniority: 'senior', evidence: `Title: "${title}"` };
    }
    return { seniority: 'mid', evidence: `Title: "${title}"` };
  }
  if (
    /\b(principal|staff\+?|\bstaff\b|distinguished|architect|team\s+lead|tech\s+lead|\blead\b|l7|ic[56]|sde[\s-]*(?:iv|4))\b/i.test(
      titleLower,
    )
  ) {
    return { seniority: 'lead', evidence: `Title: "${title}"` };
  }
  if (
    /\b(senior|sr\.?|sde[\s-]*(?:iii|3)|swe[\s-]*(?:iii|3)|l[56]|ic[4]|systems\s+phd|\bphd\b)\b/i.test(
      titleLower,
    ) ||
    /\b(?:scientist|engineer|developer)\s+(?:iii|iv)\b/i.test(titleLower)
  ) {
    return { seniority: 'senior', evidence: `Title: "${title}"` };
  }
  if (
    /\b(?:scientist|engineer|developer|analyst)\s+ii\b/i.test(titleLower) ||
    /\b(sde|swe)[\s-]*(?:ii|2)\b/i.test(titleLower)
  ) {
    return { seniority: 'mid', evidence: `Title: "${title}"` };
  }
  if (
    /\b(junior|jr\.?|associate|sde[\s-]*(?:i|1)|swe[\s-]*1|l3|graduate\s+engineer)\b/i.test(
      titleLower,
    )
  ) {
    return { seniority: 'junior', evidence: `Title: "${title}"` };
  }
  if (/\b(entry[\s-]*level|fresher|new\s+grad)\b/i.test(titleLower)) {
    return { seniority: 'entry', evidence: `Title: "${title}"` };
  }

  // Check opening summary sentence before years fallback when title has no explicit level
  if (/\b(junior|jr\.?)\b/i.test(introLower)) {
    return { seniority: 'junior', evidence: 'Opening description specifies Junior role' };
  }
  if (
    /\b(entry[\s-]*level|freshers?\s*(?:welcome|eligible|can\s+apply)?|new\s+grad(?:uate)?s?)\b/i.test(
      introLower,
    )
  ) {
    return {
      seniority: 'entry',
      evidence: 'Opening description specifies Entry-level / Fresher role',
    };
  }

  // Fall back to explicit years or explicit JD seniority headings
  if (minYears !== null) {
    if (minYears >= 8) {
      return { seniority: 'lead', evidence: `Requires ${minYears}+ years experience` };
    }
    if (minYears >= 5) {
      return { seniority: 'senior', evidence: `Requires ${minYears}+ years experience` };
    }
    if (minYears >= 3) {
      return { seniority: 'mid', evidence: `Requires ${minYears}+ years experience` };
    }
    if (minYears >= 1) {
      return { seniority: 'junior', evidence: `Requires ${minYears}+ years experience` };
    }
    if (
      maxYears !== null &&
      maxYears !== undefined &&
      maxYears >= 2 &&
      !/\b(fresher|entry[\s-]*level|new\s+grad)\b/i.test(`${titleLower} ${introLower}`)
    ) {
      return { seniority: 'junior', evidence: `Requires ${minYears}-${maxYears} years experience` };
    }
    return { seniority: 'entry', evidence: `Requires ${minYears} years experience` };
  }

  if (freshersAllowed) {
    return { seniority: 'entry', evidence: 'JD indicates freshers / entry-level eligible' };
  }

  const jdSen = cleanDescription.match(
    /\b(senior[\s-]*level|mid[\s-]*level|junior[\s-]*level|entry[\s-]*level|internship)\b/i,
  );
  if (jdSen) {
    const tok = jdSen[1]!.toLowerCase();
    if (tok.startsWith('intern')) return { seniority: 'intern', evidence: jdSen[0] };
    if (tok.startsWith('entry')) return { seniority: 'entry', evidence: jdSen[0] };
    if (tok.startsWith('junior')) return { seniority: 'junior', evidence: jdSen[0] };
    if (tok.startsWith('mid')) return { seniority: 'mid', evidence: jdSen[0] };
    if (tok.startsWith('senior')) return { seniority: 'senior', evidence: jdSen[0] };
  }

  return { seniority: 'unknown', evidence: null };
}

export function extractEmploymentType(
  title: string,
  cleanDescription: string,
): { employmentType: JobRequirements['employmentType']; evidence: string | null } {
  const full = `${title}\n${cleanDescription.slice(0, 2500)}`;
  if (
    /\b(intern|internship)\b/i.test(title) ||
    /\b(summer\s+intern|internship\s+program|seeking\s+an?\s+intern)\b/i.test(full)
  ) {
    return { employmentType: 'internship', evidence: 'Internship role indicator matched' };
  }
  if (/\b(part[\s-]*time)\b/i.test(full) && !/\bfull[\s-]*time\b/i.test(full)) {
    return { employmentType: 'part_time', evidence: 'Part-time stated' };
  }
  if (
    /\b(contract|contractor|c2c|corp-to-corp|fixed[\s-]*term|temporary\s+contract)\b/i.test(full)
  ) {
    return { employmentType: 'contract', evidence: 'Contract role indicator matched' };
  }
  if (/\b(freelance|freelancer)\b/i.test(full)) {
    return { employmentType: 'freelance', evidence: 'Freelance indicator matched' };
  }
  if (/\b(full[\s-]*time|permanent\s+role|fte)\b/i.test(full)) {
    return { employmentType: 'full_time', evidence: 'Full-time indicator matched' };
  }
  return { employmentType: 'unknown', evidence: null };
}

export function extractRoleFamily(
  title: string,
  cleanDescription: string,
): { roleFamily: string; evidence: string | null } {
  for (const rule of ROLE_FAMILY_RULES) {
    if (rule.patterns.some((p) => p.test(title))) {
      return { roleFamily: rule.family, evidence: `Title "${title}" -> ${rule.family}` };
    }
  }
  // Prefer actual role summary / responsibilities headings over company-mission intro boilerplate
  const roleIdx = cleanDescription.search(
    /\b(the\s+role|about\s+the\s+role|your\s+role|responsibilities|what\s+you(?:'ll|\s+will)\s+do)\b/i,
  );
  const roleSlice =
    roleIdx >= 0
      ? cleanDescription.slice(roleIdx, roleIdx + 700)
      : cleanDescription.slice(0, 600);
  // Check non-tech families first so company AI boilerplate cannot misclassify marketing/ops/HR roles
  const orderedRules = [
    ...ROLE_FAMILY_RULES.filter((r) => r.isNonTech),
    ...ROLE_FAMILY_RULES.filter((r) => !r.isNonTech),
  ];
  for (const rule of orderedRules) {
    if (rule.patterns.some((p) => p.test(roleSlice))) {
      return { roleFamily: rule.family, evidence: `Role section -> ${rule.family}` };
    }
  }
  return { roleFamily: 'unknown', evidence: null };
}

function extractSkillsSections(cleanDescription: string): {
  mustHaveSkills: string[];
  niceToHaveSkills: string[];
  bonusSkills: string[];
  responsibilities: string[];
  evidence: string | null;
} {
  const bonusIdx = cleanDescription.search(
    /\b(bonus\b(?:\s*:|\s+points|\s+skills)|added\s+plus\b|optional\s+skills\b|pluses\b)/i,
  );
  const niceIdx = cleanDescription.search(
    /\b(nice\s+to\s+have|preferred\s+qualifications|good\s+to\s+have|preferred\s+skills|desired)\b/i,
  );
  const splitIdx =
    niceIdx > 0 && bonusIdx > 0 ? Math.min(niceIdx, bonusIdx) : Math.max(niceIdx, bonusIdx);
  const mustText = splitIdx > 0 ? cleanDescription.slice(0, splitIdx) : cleanDescription;
  const niceText =
    niceIdx > 0 ? cleanDescription.slice(niceIdx, bonusIdx > niceIdx ? bonusIdx : undefined) : '';
  const bonusText = bonusIdx > 0 ? cleanDescription.slice(bonusIdx) : '';

  const matchSkill = (text: string, skill: string): boolean => {
    const esc = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9+])${esc}(?:$|[^a-z0-9+])`, 'i').test(text);
  };

  const mustHave: string[] = [];
  const niceToHave: string[] = [];
  const bonus: string[] = [];
  for (const sk of KNOWN_SKILLS) {
    if (matchSkill(mustText, sk)) {
      mustHave.push(sk);
    } else if (niceText && matchSkill(niceText, sk)) {
      niceToHave.push(sk);
    } else if (bonusText && matchSkill(bonusText, sk)) {
      bonus.push(sk);
    }
  }

  // Extract concise responsibility bullets/clauses cleanly
  const respIdx = cleanDescription.search(
    /\b(responsibilities|what\s+you(?:'ll|\s+will)\s+do|your\s+role|key\s+duties|day\s+to\s+day)\b/i,
  );
  const responsibilities: string[] = [];
  if (respIdx >= 0) {
    const respSlice = cleanDescription.slice(respIdx, respIdx + 1400);
    for (const line of respSlice.split(/[\n•·]+/)) {
      const clean = line
        .replace(/^(?:responsibilities|what\s+you(?:'ll|\s+will)\s+do|your\s+role)[:\s-]*/i, '')
        .replace(/^[-*]\s*/, '')
        .trim();
      if (clean.length >= 18 && clean.length <= 180 && responsibilities.length < 8) {
        responsibilities.push(clean);
      }
    }
  }

  return {
    mustHaveSkills: mustHave.slice(0, 20),
    niceToHaveSkills: niceToHave.slice(0, 12),
    bonusSkills: bonus.slice(0, 10),
    responsibilities,
    evidence: mustHave.length > 0 ? `Extracted skills: ${mustHave.slice(0, 8).join(', ')}` : null,
  };
}

function extractEducationAndAuth(cleanDescription: string): {
  education: string | null;
  workAuthorization: string | null;
  educationEvidence: string | null;
  authEvidence: string | null;
} {
  let education: string | null = null;
  let educationEvidence: string | null = null;
  const eduMatch = cleanDescription.match(
    /\b(b\.?\s?tech|b\.?\s?e\.?|bachelor(?:'s)?|m\.?\s?tech|m\.?\s?s\.?|msc|master(?:'s)?|ph\.?\s?d\.?|computer\s+science\s+degree)\b/i,
  );
  if (eduMatch && eduMatch.index !== undefined) {
    education = eduMatch[0];
    educationEvidence = findSentenceEvidence(cleanDescription, eduMatch.index, eduMatch[0].length);
  }

  let workAuthorization: string | null = null;
  let authEvidence: string | null = null;
  const authMatch = cleanDescription.match(
    /\b(ts\/sci|top\s+secret|secret\s+clearance|security\s+clearance|u\.?s\.?\s+citizen(?:ship)?(?:\s+required|\s+only)?|green\s+card|work\s+authorization\s+(?:required|for\s+the\s+us)|no\s+visa\s+sponsorship|cannot\s+sponsor\s+visa|must\s+be\s+authorized\s+to\s+work\s+in\s+(?:the\s+)?[a-z\s]+)\b/i,
  );
  if (authMatch && authMatch.index !== undefined) {
    workAuthorization = authMatch[0];
    authEvidence = findSentenceEvidence(cleanDescription, authMatch.index, authMatch[0].length);
  }

  return { education, workAuthorization, educationEvidence, authEvidence };
}

const llmExtractSchema = z.object({
  minYears: z.number().min(0).max(40).nullable().optional(),
  maxYears: z.number().min(0).max(40).nullable().optional(),
  seniority: z
    .enum(['intern', 'entry', 'junior', 'mid', 'senior', 'lead', 'manager', 'executive', 'unknown'])
    .optional(),
  employmentType: z
    .enum(['full_time', 'part_time', 'contract', 'internship', 'freelance', 'unknown'])
    .optional(),
  roleFamily: z.string().optional(),
  mustHaveSkills: z.array(z.string()).optional(),
  niceToHaveSkills: z.array(z.string()).optional(),
  bonusSkills: z.array(z.string()).optional(),
  responsibilities: z.array(z.string()).optional(),
  workAuthorization: z.string().nullable().optional(),
  freshersAllowed: z.boolean().nullable().optional(),
  evidence: z.record(z.string(), z.string()).optional(),
});

/**
 * Extracts structured, evidence-backed JobRequirements for any job.
 * Runs deterministic rules first, invokes LLM at temperature 0 ONLY for critical unknown fields,
 * never guesses missing values, and caches results by `dedupeHash`.
 */
export async function extractJobRequirements(
  job: Pick<Job, 'title' | 'company' | 'location' | 'remote' | 'description' | 'dedupeHash'>,
  options: ExtractRequirementsOptions = {},
): Promise<JobRequirements> {
  if (!options.skipCache && options.cache && job.dedupeHash) {
    const cached = options.cache.getCachedRequirements(job.dedupeHash);
    if (cached) {
      return jobRequirementsSchema.parse(cached);
    }
  }

  const cleanText = stripHtmlToText(job.description);
  const yrs = extractYearsDeterministic(job.title, cleanText);
  const sen = extractSeniorityDeterministic(
    job.title,
    cleanText,
    yrs.minYears,
    yrs.freshersAllowed,
    yrs.maxYears,
  );
  const emp = extractEmploymentType(job.title, cleanText);
  const role = extractRoleFamily(job.title, cleanText);
  const skills = extractSkillsSections(cleanText);
  const eduAuth = extractEducationAndAuth(cleanText);

  const remoteStatus: JobRequirements['remote'] =
    job.remote || /\bremote\b/i.test(job.location)
      ? 'remote'
      : /\bhybrid\b/i.test(`${job.location} ${cleanText.slice(0, 500)}`)
        ? 'hybrid'
        : /\b(on-?site|in-?office)\b/i.test(`${job.location} ${cleanText.slice(0, 500)}`)
          ? 'onsite'
          : 'unknown';

  const evidence: Record<string, string> = {};
  if (yrs.evidence) evidence.years = yrs.evidence;
  if (sen.evidence) evidence.seniority = sen.evidence;
  if (emp.evidence) evidence.employmentType = emp.evidence;
  if (role.evidence) evidence.roleFamily = role.evidence;
  if (skills.evidence) evidence.mustHaveSkills = skills.evidence;
  if (eduAuth.educationEvidence) evidence.education = eduAuth.educationEvidence;
  if (eduAuth.authEvidence) evidence.workAuthorization = eduAuth.authEvidence;

  let req: JobRequirements = jobRequirementsSchema.parse({
    minYears: yrs.minYears,
    maxYears: yrs.maxYears,
    seniority: sen.seniority,
    employmentType: emp.employmentType,
    roleFamily: role.roleFamily,
    mustHaveSkills: skills.mustHaveSkills,
    niceToHaveSkills: skills.niceToHaveSkills,
    bonusSkills: skills.bonusSkills,
    responsibilities: skills.responsibilities,
    education: eduAuth.education,
    location: job.location || null,
    remote: remoteStatus,
    workAuthorization: eduAuth.workAuthorization,
    freshersAllowed: yrs.freshersAllowed,
    evidence,
    confidence: 0.5,
    extractionSource: 'deterministic',
  });

  // Only call LLM when description has real substance and deterministic rules left key fields unknown
  const needsLlmAssist =
    Boolean(options.llm) &&
    cleanText.length >= 250 &&
    ((req.minYears === null && req.seniority === 'unknown') ||
      req.mustHaveSkills.length === 0 ||
      req.roleFamily === 'unknown');

  if (needsLlmAssist && options.llm) {
    try {
      const llmRes = await options.llm.completeJson(
        {
          localOnlyMode: options.localOnlyMode,
          temperature: 0,
          maxTokens: 500,
          messages: [
            {
              role: 'system',
              content:
                'Extract ONLY explicitly stated job requirements from the job posting. NEVER guess or extrapolate. If a field is not explicitly written, return null or "unknown". Return JSON matching: {minYears:number|null, maxYears:number|null, seniority:"intern"|"entry"|"junior"|"mid"|"senior"|"lead"|"manager"|"executive"|"unknown", employmentType:"full_time"|"part_time"|"contract"|"internship"|"freelance"|"unknown", roleFamily:string, mustHaveSkills:string[], niceToHaveSkills:string[], workAuthorization:string|null, freshersAllowed:boolean|null, evidence:Record<string,string>}.',
            },
            {
              role: 'user',
              content: `Title: ${job.title}\nLocation: ${job.location}\n\n${cleanText.slice(0, 10000)}`,
            },
          ],
        },
        llmExtractSchema,
        1,
      );
      const d = llmRes.data;
      req = jobRequirementsSchema.parse({
        ...req,
        minYears: req.minYears ?? d.minYears ?? null,
        maxYears: req.maxYears ?? d.maxYears ?? null,
        seniority: req.seniority !== 'unknown' ? req.seniority : (d.seniority ?? 'unknown'),
        employmentType:
          req.employmentType !== 'unknown' ? req.employmentType : (d.employmentType ?? 'unknown'),
        roleFamily:
          req.roleFamily !== 'unknown' && !req.evidence.roleFamily?.startsWith('Role section')
            ? req.roleFamily
            : (d.roleFamily ?? req.roleFamily ?? 'unknown'),
        mustHaveSkills:
          req.mustHaveSkills.length > 0 ? req.mustHaveSkills : (d.mustHaveSkills ?? []),
        niceToHaveSkills:
          req.niceToHaveSkills.length > 0 ? req.niceToHaveSkills : (d.niceToHaveSkills ?? []),
        bonusSkills: req.bonusSkills.length > 0 ? req.bonusSkills : (d.bonusSkills ?? []),
        responsibilities:
          req.responsibilities.length > 0 ? req.responsibilities : (d.responsibilities ?? []),
        workAuthorization: req.workAuthorization ?? d.workAuthorization ?? null,
        freshersAllowed: req.freshersAllowed ?? d.freshersAllowed ?? null,
        evidence: { ...(d.evidence ?? {}), ...req.evidence },
        extractionSource: 'hybrid_llm',
      });
    } catch {
      // Keep deterministic extraction rather than crashing on non-critical extraction enrich
    }
  }

  // Calibrate confidence based on substance and known fields (never inflate on stub JDs)
  let knownSignals = 0;
  if (req.minYears !== null || req.freshersAllowed !== null) knownSignals += 1;
  if (req.seniority !== 'unknown') knownSignals += 1;
  if (req.roleFamily !== 'unknown') knownSignals += 1;
  if (req.mustHaveSkills.length > 0) knownSignals += 1;
  if (req.employmentType !== 'unknown') knownSignals += 1;
  const substanceFactor = cleanText.length < 120 ? 0.35 : cleanText.length < 300 ? 0.7 : 1;
  req.confidence = Number(Math.min(1, (knownSignals / 5) * substanceFactor).toFixed(2));

  if (options.cache && job.dedupeHash) {
    options.cache.setCachedRequirements(job.dedupeHash, req);
  }
  return req;
}
