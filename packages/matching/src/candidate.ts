import type { Profile, ProfileFact, ProfilePreferences, Resume } from '@jobpilot/shared';

export interface CandidateExperienceSummary {
  fullTimeMonths: number;
  internshipMonths: number;
  projectCount: number;
  monthsByRoleFamily: Record<string, number>;
  fullTimeYears: number;
  internshipYears: number;
  effectiveYears: number;
  skills: string[];
}

function classifyFactRoleFamily(text: string): string {
  if (/\b(ai|ml|machine\s+learning|llm|rag|nlp|gen\s*ai|pytorch|tensorflow)\b/i.test(text)) {
    return 'ai_ml';
  }
  if (/\b(full[\s-]*stack|mern)\b/i.test(text)) return 'fullstack';
  if (/\b(back[\s-]*end|fastapi|express|django|spring|node\.js|api)\b/i.test(text)) {
    return 'backend';
  }
  if (/\b(front[\s-]*end|react|next\.js|vue|angular)\b/i.test(text)) return 'frontend';
  if (/\b(data\s+scien|data\s+analy|business\s+analy|sql|tableau|power\s*bi)\b/i.test(text)) {
    return 'data';
  }
  if (/\b(devops|sre|cloud|kubernetes|docker|aws|terraform)\b/i.test(text)) return 'devops_cloud';
  if (/\b(product\s+manager|apm|roadmap)\b/i.test(text)) return 'product';
  return 'software';
}

function parseDateMonthCount(startRaw?: string, endRaw?: string, fallbackText = ''): number {
  const parseYm = (val?: string): number | null => {
    if (!val) return null;
    const clean = val.trim();
    if (/present|current|now|till\s+date/i.test(clean)) {
      const now = new Date();
      return now.getFullYear() * 12 + now.getMonth();
    }
    const iso = clean.match(/^(\d{4})[-/](\d{1,2})/);
    if (iso) {
      return Number(iso[1]) * 12 + (Number(iso[2]) - 1);
    }
    const yearOnly = clean.match(/\b(20\d{2}|19\d{2})\b/);
    const monthNames: Record<string, number> = {
      jan: 0,
      feb: 1,
      mar: 2,
      apr: 3,
      may: 4,
      jun: 5,
      jul: 6,
      aug: 7,
      sep: 8,
      sept: 8,
      oct: 9,
      nov: 10,
      dec: 11,
    };
    const mName = clean
      .toLowerCase()
      .match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/);
    if (yearOnly) {
      const mo = mName ? (monthNames[mName[1]!] ?? 0) : 0;
      return Number(yearOnly[1]) * 12 + mo;
    }
    return null;
  };

  const s = parseYm(startRaw);
  const e = parseYm(endRaw);
  if (s !== null && e !== null && e >= s) {
    return Math.max(1, e - s + 1);
  }

  // Fallback range from text like "(May 2024 - Aug 2024)" or "(2022 - 2024)"
  const range = fallbackText.match(
    /\b((?:[A-Za-z]{3,9}\s+)?(?:20\d{2}|19\d{2}))\s*[-–—to]+\s*((?:[A-Za-z]{3,9}\s+)?(?:20\d{2}|19\d{2})|present|current|now)\b/i,
  );
  if (range) {
    const rs = parseYm(range[1]);
    const re = parseYm(range[2]);
    if (rs !== null && re !== null && re >= rs) {
      return Math.max(1, re - rs + 1);
    }
  }
  const durMonths = fallbackText.match(/(\d{1,2})\s*(?:months?|mos?)\b/i);
  if (durMonths) return Number(durMonths[1]);
  return 6; // conservative default per listed role when dates omit month precision
}

/**
 * Computes structured candidate experience from profile facts and parsed resumes,
 * tracking months per role family and separating internships and projects cleanly.
 */
export function computeCandidateExperience(
  profile: Profile | null,
  facts: readonly ProfileFact[],
  resumes: readonly Resume[],
  prefsOverride?: Partial<ProfilePreferences>,
): CandidateExperienceSummary {
  const prefs = { ...profile?.preferences, ...prefsOverride };
  const monthsByRoleFamily: Record<string, number> = {};
  let fullTimeMonths = 0;
  let internshipMonths = 0;
  let projectCount = 0;

  const seenExpKeys = new Set<string>();

  const recordExperience = (
    titleOrText: string,
    company: string,
    startDate: string | undefined,
    endDate: string | undefined,
    explicitMonths?: number,
    explicitIntern?: boolean,
  ) => {
    const normCompany = company.toLowerCase().trim();
    const normStart = (startDate ?? '').toLowerCase().trim();
    const normEnd = (endDate ?? '').toLowerCase().trim();
    const key =
      normCompany && (normStart || normEnd)
        ? `${normCompany}|${normStart}|${normEnd}`
        : `${normCompany}|${titleOrText.toLowerCase().slice(0, 30)}`;
    if (seenExpKeys.has(key)) return;
    seenExpKeys.add(key);

    const months = explicitMonths ?? parseDateMonthCount(startDate, endDate, titleOrText);
    const isIntern =
      explicitIntern ?? /\b(intern|internship|trainee|apprentice)\b/i.test(titleOrText);
    const family = classifyFactRoleFamily(titleOrText);
    if (isIntern) {
      internshipMonths += months;
    } else {
      fullTimeMonths += months;
      monthsByRoleFamily[family] = (monthsByRoleFamily[family] ?? 0) + months;
    }
  };

  for (const r of resumes) {
    for (const ex of r.parsed?.experiences ?? []) {
      recordExperience(`${ex.title} ${ex.bullets.join(' ')}`, ex.company, ex.startDate, ex.endDate);
    }
    projectCount += r.parsed?.projects?.length ?? 0;
  }

  for (const f of facts) {
    if (f.kind === 'experience') {
      const st = (f.structured ?? {}) as {
        company?: string;
        title?: string;
        startDate?: string;
        endDate?: string;
        durationMonths?: number;
        isInternship?: boolean;
      };
      recordExperience(
        `${st.title ?? ''} ${f.text}`,
        st.company ?? '',
        st.startDate,
        st.endDate,
        typeof st.durationMonths === 'number' ? st.durationMonths : undefined,
        typeof st.isInternship === 'boolean' ? st.isInternship : undefined,
      );
    } else if (f.kind === 'project') {
      projectCount += 1;
    }
  }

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
        if (n.length >= 2 && n.length <= 40) skillSet.add(n);
      }
    }
  }

  const fullTimeYears = Number((fullTimeMonths / 12).toFixed(2));
  const internshipYears = Number((internshipMonths / 12).toFixed(2));

  let effectiveYears = fullTimeYears;
  if (prefs.countInternshipsAsExperience) {
    effectiveYears += internshipYears;
  }
  if (prefs.countProjectsAsExperience) {
    effectiveYears += Math.min(1, projectCount * 0.25);
  }
  // Only fall back to manual preferences.yearsOfExperience if no experience records exist at all
  if (
    fullTimeMonths === 0 &&
    internshipMonths === 0 &&
    prefs.yearsOfExperience !== null &&
    prefs.yearsOfExperience !== undefined
  ) {
    effectiveYears = prefs.yearsOfExperience;
  }

  return {
    fullTimeMonths,
    internshipMonths,
    projectCount,
    monthsByRoleFamily,
    fullTimeYears,
    internshipYears,
    effectiveYears: Number(effectiveYears.toFixed(2)),
    skills: Array.from(skillSet),
  };
}
