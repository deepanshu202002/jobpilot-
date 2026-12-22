export const EXPERIENCE_FILTER_RANGES = [
  'all',
  'fresher',
  '0_1',
  '1_3',
  '3_5',
  '5_8',
  '8_plus',
  'unspecified',
] as const;

export type ExperienceFilterRange = (typeof EXPERIENCE_FILTER_RANGES)[number];

export interface JobExperienceMeta {
  minYears: number | null;
  maxYears: number | null;
  freshersAllowed: boolean | null;
  seniority: string;
  label: string | null;
}

const EXPERIENCE_RANGE_BOUNDS: Record<
  Exclude<ExperienceFilterRange, 'all' | 'fresher' | 'unspecified'>,
  { lo: number; hi: number | null; seniorities: readonly string[] }
> = {
  '0_1': { lo: 0, hi: 1, seniorities: ['intern', 'entry'] },
  '1_3': { lo: 1, hi: 3, seniorities: ['junior'] },
  '3_5': { lo: 3, hi: 5, seniorities: ['mid'] },
  '5_8': { lo: 5, hi: 8, seniorities: ['senior'] },
  '8_plus': { lo: 8, hi: null, seniorities: ['lead', 'manager', 'executive'] },
};

function stripHtmlFast(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferSeniorityFromTitle(title: string): string {
  const t = title.toLowerCase();
  if (/\b(intern|internship|trainee|apprentice)\b/.test(t)) return 'intern';
  if (/\b(vp|vice\s+president|chief|cto|ceo|cio|cpo|head\s+of)\b/.test(t)) return 'executive';
  if (/\b(engineering\s+manager|manager|director)\b/.test(t) && !/\bproduct\s+manager\b/.test(t)) {
    return 'manager';
  }
  if (/\b(principal|staff|distinguished|architect|team\s+lead|tech\s+lead|\blead\b)\b/.test(t)) {
    return 'lead';
  }
  if (/\b(senior|sr\.?|sde[\s-]*(?:iii|3)|l[56])\b/.test(t)) return 'senior';
  if (/\b(junior|jr\.?|associate|sde[\s-]*(?:i|1)|swe[\s-]*1|graduate\s+engineer)\b/.test(t)) {
    return 'junior';
  }
  if (/\b(entry[\s-]*level|fresher|new\s+grad)\b/.test(t)) return 'entry';
  return 'unknown';
}

function formatExperienceLabel(
  minYears: number | null,
  maxYears: number | null,
  freshersAllowed: boolean | null,
  seniority: string,
): string | null {
  if (minYears !== null && maxYears !== null) {
    return minYears === maxYears ? `${minYears} yrs` : `${minYears}–${maxYears} yrs`;
  }
  if (minYears !== null) {
    return minYears === 0 ? 'Fresher / 0+ yrs' : `${minYears}+ yrs`;
  }
  if (maxYears !== null) {
    return `Up to ${maxYears} yrs`;
  }
  if (freshersAllowed) return 'Fresher / Entry';
  if (seniority && seniority !== 'unknown') {
    return seniority.charAt(0).toUpperCase() + seniority.slice(1);
  }
  return null;
}

/**
 * Extracts structured years/seniority experience metadata from stored requirements
 * with a lightweight deterministic fallback on title + description for unscored jobs.
 */
export function inferJobExperienceMeta(
  job: { title: string; description: string },
  requirements?: {
    minYears?: number | null;
    maxYears?: number | null;
    freshersAllowed?: boolean | null;
    seniority?: string | null;
  } | null,
): JobExperienceMeta {
  let minYears = requirements?.minYears ?? null;
  let maxYears = requirements?.maxYears ?? null;
  let freshersAllowed = requirements?.freshersAllowed ?? null;
  let seniority = (requirements?.seniority ?? '').trim() || 'unknown';

  const cleanText = stripHtmlFast(`${job.title}\n${job.description.slice(0, 4000)}`);

  if (freshersAllowed === null) {
    if (
      /\b(freshers?\s*(?:can\s+apply|welcome|eligible|only)?|new\s+grad(?:uate)?s?|entry[\s-]*level|no\s+prior\s+experience|0\s*(?:-|–|—|to)\s*[12]\s*(?:years?|yrs?))\b/i.test(
        cleanText,
      )
    ) {
      freshersAllowed = true;
    }
  }

  if (minYears === null && maxYears === null) {
    const candidates: Array<{ min: number; max: number | null }> = [];

    const rangeRe =
      /(?:^|[^\d.])(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b([^\n.;]{0,70})/gi;
    for (const m of cleanText.matchAll(rangeRe)) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      const ctxStart = Math.max(0, (m.index ?? 0) - 50);
      const snippet = cleanText.slice(ctxStart, (m.index ?? 0) + m[0].length + 40);
      if (/in\s+business|since|founded|established|history|serving/i.test(snippet)) continue;
      if (a >= 0 && b >= a && b <= 25) {
        if (
          /experience|exp\b|required|qualification|background|working|software|engineering|developer|analyst|engineer/i.test(
            snippet,
          ) ||
          cleanText.length < 400
        ) {
          candidates.push({ min: a, max: b });
        }
      }
    }

    const minRe =
      /(?:(minimum(?:\s+of)?|min\.?|at\s+least|requires?|requiring)\s+)?(\d{1,2})\s*(\+|plus)?\s*(?:years?|yrs?)\s*(?:of\s+)?([^\n.;]{0,70})/gi;
    for (const m of cleanText.matchAll(minRe)) {
      const prefix = m[1] ?? '';
      const val = Number(m[2]);
      const plus = m[3] ?? '';
      const tail = m[4] ?? '';
      const ctxStart = Math.max(0, (m.index ?? 0) - 50);
      const snippet = cleanText.slice(ctxStart, (m.index ?? 0) + m[0].length + 40);
      if (!prefix && !plus && !/\b(?:experience|exp)\b/i.test(tail)) continue;
      if (/in\s+business|founded|established|warranty|401k|pto|sabbatical/i.test(snippet)) {
        continue;
      }
      if (val >= 0 && val <= 25) {
        candidates.push({ min: val, max: null });
      }
    }

    const upToRe = /(?:up\s+to|maximum\s+of|max\.?)\s*(\d{1,2})\s*(?:years?|yrs?)\b/gi;
    for (const m of cleanText.matchAll(upToRe)) {
      const val = Number(m[1]);
      if (val >= 0 && val <= 10) {
        candidates.push({ min: 0, max: val });
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.min - b.min);
      minYears = candidates[0]!.min;
      maxYears = candidates[0]!.max;
      if (minYears === 0) freshersAllowed = true;
    } else if (freshersAllowed) {
      minYears = 0;
    }
  }

  if (seniority === 'unknown') {
    seniority = inferSeniorityFromTitle(job.title);
  }

  return {
    minYears,
    maxYears,
    freshersAllowed,
    seniority,
    label: formatExperienceLabel(minYears, maxYears, freshersAllowed, seniority),
  };
}

export function matchesExperienceFilter(
  meta: JobExperienceMeta,
  options: {
    expRange?: ExperienceFilterRange;
    minExpYears?: number;
    maxExpYears?: number;
  },
): boolean {
  const { expRange, minExpYears, maxExpYears } = options;

  if (minExpYears !== undefined || maxExpYears !== undefined) {
    if (meta.minYears === null && meta.maxYears === null) {
      return false;
    }
    const jobMin = meta.minYears ?? 0;
    const jobMax = meta.maxYears ?? jobMin;
    if (minExpYears !== undefined && jobMax < minExpYears) return false;
    if (maxExpYears !== undefined && jobMin > maxExpYears) return false;
  }

  if (!expRange || expRange === 'all') return true;

  if (expRange === 'unspecified') {
    return (
      meta.minYears === null &&
      meta.maxYears === null &&
      !meta.freshersAllowed &&
      (!meta.seniority || meta.seniority === 'unknown')
    );
  }

  if (expRange === 'fresher') {
    if (meta.freshersAllowed === true || meta.minYears === 0) return true;
    if (
      meta.minYears !== null &&
      meta.minYears <= 1 &&
      (meta.maxYears === null || meta.maxYears <= 2)
    ) {
      return true;
    }
    return meta.minYears === null && (meta.seniority === 'intern' || meta.seniority === 'entry');
  }

  const bracket = EXPERIENCE_RANGE_BOUNDS[expRange];
  if (meta.minYears !== null) {
    if (bracket.hi === null) {
      // 8+ yrs: either minimum is >= 8 or bounded range extends to >= 8
      return meta.minYears >= bracket.lo || (meta.maxYears !== null && meta.maxYears >= bracket.lo);
    }
    if (meta.maxYears !== null) {
      return meta.minYears <= bracket.hi && meta.maxYears >= bracket.lo;
    }
    // Open minimum ("N+ years"): matches bracket containing N (plus 0+ inside 0-1)
    return meta.minYears >= bracket.lo && meta.minYears <= bracket.hi;
  }

  if (meta.maxYears !== null) {
    return bracket.hi === null
      ? meta.maxYears >= bracket.lo
      : meta.maxYears >= bracket.lo && meta.maxYears <= bracket.hi;
  }

  if (expRange === '0_1' && meta.freshersAllowed === true) return true;
  return bracket.seniorities.includes(meta.seniority);
}
