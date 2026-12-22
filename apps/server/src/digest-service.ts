import {
  cleanJobFieldText,
  computeFriendlyDigestPostedLabel,
  type DigestCountEntry,
  type DigestPickItem,
  type DigestRecord,
  type DigestSummary,
  formatPermissionModeLabel,
  humanizeRejectionReason,
  humanizeRoleFamily,
  renderDigestMessages,
  resolveMatchingThresholds,
  validateJobForMessage,
} from '@jobpilot/shared';
import type {
  DigestRepository,
  JobRepository,
  PermissionLearningRepository,
  ProfileRepository,
  RunRepository,
} from '@jobpilot/db';

function startOfDayInTzMs(nowMs: number, timeZone?: string): number {
  try {
    const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const d = new Date(nowMs);
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const yr = parts.find((p) => p.type === 'year')?.value;
    const mo = parts.find((p) => p.type === 'month')?.value;
    const dy = parts.find((p) => p.type === 'day')?.value;
    if (yr && mo && dy) {
      // Compute offset of tz at that midnight via UTC difference
      const utcMidnight = Date.parse(`${yr}-${mo}-${dy}T00:00:00.000Z`);
      const formattedAtUtcMid = new Date(utcMidnight).toLocaleString('en-US', {
        timeZone: tz,
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      });
      const [hh, mm] = formattedAtUtcMid.split(':').map(Number);
      if (Number.isFinite(hh) && Number.isFinite(mm)) {
        const offsetMinutes = hh! * 60 + mm!;
        // Shift backward/forward cleanly to find local midnight
        const diffMs =
          offsetMinutes >= 720 ? (offsetMinutes - 1440) * 60_000 : offsetMinutes * 60_000;
        return utcMidnight - diffMs;
      }
    }
  } catch {
    // Fallback below
  }
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function toSortedCounts(map: Map<string, number>): DigestCountEntry[] {
  return Array.from(map.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function inferRoleFromTitle(title: string): string {
  const lower = title.toLowerCase();
  if (/\b(ai|ml|machine\s+learning|applied\s+scientist|llm|gen\s*ai|nlp)\b/.test(lower)) {
    return 'ai_ml';
  }
  if (/\bfull[\s-]*stack\b/.test(lower)) return 'fullstack';
  if (/\b(back[\s-]*end|backend)\b/.test(lower)) return 'backend';
  if (/\b(front[\s-]*end|frontend|react)\b/.test(lower)) return 'frontend';
  if (/\b(data\s+analyst|business\s+analyst|data\s+scien)\b/.test(lower)) return 'data';
  if (/\b(devops|sre|cloud|aws|kubernetes|platform)\b/.test(lower)) return 'devops_cloud';
  if (/\b(product\s+manager|apm)\b/.test(lower)) return 'product';
  return 'software';
}

export function buildAndPersistRunDigest(params: {
  repos: {
    jobs: JobRepository;
    profile: ProfileRepository;
    runs: RunRepository;
    digests: DigestRepository;
    permissions?: PermissionLearningRepository;
  };
  runId?: string | null;
  kind?: 'run' | 'daily' | 'filtered';
  stats?: Record<string, unknown>;
  timeZone?: string;
  nowMs?: number;
}): { digest: DigestRecord; messages: string[] } {
  const nowMs = params.nowMs ?? Date.now();
  if (params.runId) {
    const existing = params.repos.digests.getByRunId(params.runId);
    if (existing) {
      return { digest: existing, messages: existing.messages };
    }
  }

  const profile = params.repos.profile.getProfile();
  const { applyThreshold, reviewThreshold } = resolveMatchingThresholds(profile?.preferences);
  const run = params.runId ? params.repos.runs.getRun(params.runId) : null;
  const runStats = (params.stats ?? run?.stats ?? {}) as Record<string, unknown>;

  const windowStartMs = run?.startedAt ? Date.parse(run.startedAt) - 5_000 : nowMs - 86_400_000;
  const todayStartMs = startOfDayInTzMs(nowMs, params.timeZone);
  const threeDaysAgoMs = nowMs - 3 * 86_400_000;

  // Query real DB rows (up to 5,000 recent jobs so 1,000+ job runs compute exact real counts)
  const { items: allRows } = params.repos.jobs.list({
    page: 1,
    pageSize: 5_000,
    sortBy: 'fetchedAt',
    sortDir: 'desc',
  });

  // Never include 'incomplete' rows in user digests or actionable counts
  const validRows = allRows.filter((j) => {
    if (j.status === 'incomplete') return false;
    const v = validateJobForMessage({
      title: j.title,
      company: j.company,
      url: j.url,
      postedAt: j.postedAt,
    });
    return v.valid;
  });

  const windowRows = params.runId
    ? validRows.filter((j) => Date.parse(j.fetchedAt) >= windowStartMs)
    : validRows;
  const poolRows = windowRows.length > 0 ? windowRows : validRows;

  // New vs earlier in window
  const newRows = params.runId
    ? poolRows
    : validRows.filter((j) => Date.parse(j.fetchedAt) >= nowMs - 86_400_000);
  let newToday = 0;
  let newEarlier = 0;
  for (const j of newRows) {
    const pTs = j.postedAt ? Date.parse(j.postedAt) : Date.parse(j.fetchedAt);
    if (!Number.isNaN(pTs) && pTs >= todayStartMs) {
      newToday += 1;
    } else {
      newEarlier += 1;
    }
  }

  // Real counts from DB + run telemetry
  const sourcesMapStats = (runStats.sources ?? {}) as Record<
    string,
    { stopReason?: string; error?: string }
  >;
  const distinctSources = new Set<string>([
    ...Object.keys(sourcesMapStats),
    ...poolRows.map((j) => j.source),
  ]);
  const sourcesCount = Math.max(
    distinctSources.size,
    profile?.preferences.enabledSources.length ? distinctSources.size : 0,
  );

  const ingestedStat = Number(runStats.discovered ?? runStats.ingested ?? 0);
  const found = params.runId
    ? Math.max(Number.isFinite(ingestedStat) ? ingestedStat : 0, poolRows.length)
    : validRows.length;

  let passedGate = 0;
  let aboveThreshold = 0;
  let reviewBandCount = 0;
  let rejectedCount = 0;
  let unverifiedCount = 0;
  let freshnessToday = 0;
  let freshnessLast3Days = 0;

  const roleMap = new Map<string, number>();
  const seniorityMap = new Map<string, number>();
  const modeMap = new Map<string, number>();
  const sourceMap = new Map<string, number>();
  const reasonMap = new Map<string, number>();

  const eligibleForPicks: Array<{
    row: (typeof poolRows)[number];
    score: number | null;
    band: 'apply' | 'review';
    roleFamily: string;
    seniority: string;
  }> = [];

  for (const row of poolRows) {
    if (row.status === 'unverified') {
      unverifiedCount += 1;
      continue;
    }
    const sc = row.latestScore?.score ?? null;
    const gatePassed =
      row.status !== 'rejected_gate' &&
      row.status !== 'incomplete' &&
      row.latestScore?.gate?.passed !== false;
    const decision = row.latestScore?.subScores?.decision;

    const isApply =
      row.status === 'pending_approval' ||
      row.status === 'approved' ||
      row.status === 'applied' ||
      row.status === 'scored' ||
      (gatePassed &&
        sc !== null &&
        sc >= applyThreshold &&
        decision !== 'review' &&
        decision !== 'reject');

    const isReview =
      !isApply &&
      gatePassed &&
      row.status !== 'rejected_gate' &&
      row.status !== 'skipped' &&
      row.status !== 'failed' &&
      sc !== null &&
      sc >= reviewThreshold;

    if (isApply || isReview) {
      passedGate += 1;
      if (isApply) aboveThreshold += 1;
      else reviewBandCount += 1;

      const roleFamily = row.latestScore?.requirements?.roleFamily ?? inferRoleFromTitle(row.title);
      const roleLabel = humanizeRoleFamily(roleFamily);
      roleMap.set(roleLabel, (roleMap.get(roleLabel) ?? 0) + 1);

      const senRaw = row.latestScore?.requirements?.seniority ?? 'unknown';
      if (senRaw && senRaw !== 'unknown') {
        const senLabel = senRaw.charAt(0).toUpperCase() + senRaw.slice(1);
        seniorityMap.set(senLabel, (seniorityMap.get(senLabel) ?? 0) + 1);
      }

      const modeLabel = row.remote
        ? 'Remote'
        : row.latestScore?.requirements?.remote === 'hybrid'
          ? 'Hybrid'
          : 'On-site';
      modeMap.set(modeLabel, (modeMap.get(modeLabel) ?? 0) + 1);

      const srcLabel = row.source.charAt(0).toUpperCase() + row.source.slice(1);
      sourceMap.set(srcLabel, (sourceMap.get(srcLabel) ?? 0) + 1);

      const pTs = row.postedAt ? Date.parse(row.postedAt) : NaN;
      if (!Number.isNaN(pTs)) {
        if (pTs >= todayStartMs) freshnessToday += 1;
        if (pTs >= threeDaysAgoMs) freshnessLast3Days += 1;
      }

      eligibleForPicks.push({
        row,
        score: sc,
        band: isApply ? 'apply' : 'review',
        roleFamily,
        seniority: senRaw,
      });
    } else if (
      row.status === 'rejected_gate' ||
      row.status === 'below_threshold' ||
      row.status === 'skipped'
    ) {
      rejectedCount += 1;
      const rawReason =
        row.latestScore?.gate?.gateName ??
        row.latestScore?.gate?.reason ??
        row.latestScore?.hardMismatches?.[0] ??
        row.latestScore?.subScores?.capsApplied?.[0] ??
        row.latestScore?.reasons?.[0] ??
        'below score bar';
      const label = humanizeRejectionReason(rawReason);
      reasonMap.set(label, (reasonMap.get(label) ?? 0) + 1);
    }
  }

  // Warnings from sources telemetry
  const warnings: string[] = [];
  for (const [src, st] of Object.entries(sourcesMapStats)) {
    if (st?.stopReason === 'session_expired' || st?.stopReason === 'challenge') {
      warnings.push(`${src} needs login`);
    } else if (st?.stopReason === 'backoff' || st?.stopReason === 'selector_error') {
      warnings.push(`${src} failed (${st.stopReason})`);
    } else if (st?.error) {
      warnings.push(`${src} error`);
    }
  }

  // Sort picks: apply-band first, highest score first, newest posted first
  eligibleForPicks.sort((a, b) => {
    if (a.band !== b.band) return a.band === 'apply' ? -1 : 1;
    const scoreDiff = (b.score ?? -1) - (a.score ?? -1);
    if (scoreDiff !== 0) return scoreDiff;
    return (b.row.postedAt ?? b.row.fetchedAt).localeCompare(a.row.postedAt ?? a.row.fetchedAt);
  });

  // Persist up to 25 numbered picks so follow-ups ("show more", "details 4") map to this digest
  const items: DigestPickItem[] = eligibleForPicks.slice(0, 25).map((entry, idx) => ({
    itemNumber: idx + 1,
    jobId: entry.row.id,
    title: cleanJobFieldText(entry.row.title, 'title') || entry.row.title,
    company: cleanJobFieldText(entry.row.company, 'company') || entry.row.company,
    location: cleanJobFieldText(entry.row.location, 'location') || 'See posting',
    remote: entry.row.remote,
    source: entry.row.source,
    url: entry.row.url,
    score: entry.score,
    band: entry.band,
    postedFriendly: computeFriendlyDigestPostedLabel(
      entry.row.postedAt,
      entry.row.sourcePostedText,
      params.timeZone,
      nowMs,
    ),
    roleFamily: entry.roleFamily,
    seniority: entry.seniority,
    experienceText:
      entry.row.latestScore?.requirements?.minYears !== null &&
      entry.row.latestScore?.requirements?.minYears !== undefined
        ? `${entry.row.latestScore.requirements.minYears}+ yrs`
        : undefined,
    keySkills: entry.row.latestScore?.matchExplanation?.directMatchedSkills?.slice(0, 3),
  }));

  const summary: DigestSummary = {
    found,
    sourcesCount,
    newTotal: newRows.length,
    newToday,
    newEarlier,
    passedGate,
    aboveThreshold,
    reviewBandCount,
    applyThreshold,
    reviewThreshold,
    roleBreakdown: toSortedCounts(roleMap),
    seniorityBreakdown: toSortedCounts(seniorityMap),
    workModeBreakdown: toSortedCounts(modeMap),
    sourceBreakdown: toSortedCounts(sourceMap),
    freshnessToday,
    freshnessLast3Days,
    rejectedCount,
    unverifiedCount,
    topRejectionReasons: toSortedCounts(reasonMap).slice(0, 2),
    warnings,
    modeLabel: params.repos.permissions
      ? formatPermissionModeLabel(params.repos.permissions.getActiveGrant(nowMs).effectiveGrant, nowMs)
      : undefined,
  };

  const messages = renderDigestMessages(summary, items, {
    maxCharsPerMessage: 700,
    topPicksCount: 5,
  });

  const digest = params.repos.digests.saveDigest({
    runId: params.runId ?? null,
    kind: params.kind ?? (params.runId ? 'run' : 'daily'),
    summary,
    items,
    messages,
  });

  return { digest, messages };
}
