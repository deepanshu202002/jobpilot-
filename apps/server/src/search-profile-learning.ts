import crypto from 'node:crypto';
import {
  DEFAULT_APPLY_SCORE_THRESHOLD,
  DEFAULT_BORDERLINE_BAND,
  DEFAULT_REVIEW_SCORE_THRESHOLD,
  GOOGLE_ACCOUNT_SITE_KEY,
  type ProfilePreferences,
  profilePreferencesSchema,
} from '@jobpilot/shared';
import type { ServerContext } from './context.js';

export type LearnedProposalField =
  | 'targetRoles'
  | 'locations'
  | 'seniority'
  | 'dealBreakers'
  | 'blockedCompanies'
  | 'excludedTitleKeywords'
  | 'remotePreference'
  | 'yearsOfExperience'
  | 'maxYearsGap'
  | 'maxJobAgeDays'
  | 'scoreThreshold'
  | 'reviewThreshold'
  | 'minSalary';

export interface LearnedProfileProposal {
  id: string;
  field: LearnedProposalField;
  action: 'add' | 'remove' | 'set';
  proposedValue: string | number;
  reason: string;
  source: 'chat' | 'decision_pattern';
  status: 'proposed' | 'accepted' | 'rejected';
  createdAt: string;
  decidedAt: string | null;
}

const UNDO_STACK_KEY = 'search_profile_undo_stack';
const PROPOSALS_KEY = 'learned_profile_proposals';
const MAX_UNDO_STACK = 10;

export function getSearchProfileUndoStack(ctx: ServerContext): ProfilePreferences[] {
  const raw = ctx.repos.settings.get<ProfilePreferences[]>(UNDO_STACK_KEY);
  return Array.isArray(raw) ? raw : [];
}

function pushSearchProfileUndoSnapshot(ctx: ServerContext, prefs: ProfilePreferences): void {
  const stack = getSearchProfileUndoStack(ctx);
  stack.push(prefs);
  if (stack.length > MAX_UNDO_STACK) {
    stack.splice(0, stack.length - MAX_UNDO_STACK);
  }
  ctx.repos.settings.set(UNDO_STACK_KEY, stack);
}

export interface SearchProfilePatchInput {
  targetRoles?: string[];
  locations?: string[];
  remotePreference?: ProfilePreferences['remotePreference'];
  seniority?: string[];
  yearsOfExperience?: number | null;
  maxYearsGap?: number;
  countInternshipsAsExperience?: boolean;
  countProjectsAsExperience?: boolean;
  excludedTitleKeywords?: string[];
  employmentTypes?: string[];
  maxJobAgeDays?: number | null;
  minSalary?: number | null;
  salaryCurrency?: string;
  dealBreakers?: string[];
  blockedCompanies?: string[];
  workAuthorization?: string;
  scoreThreshold?: number;
  reviewThreshold?: number;
  borderlineBand?: number;
  dailyProactiveCap?: number;
  highRecallMode?: boolean;
}

export function classifySearchProfilePatchRisk(patch: SearchProfilePatchInput): {
  risk: 'low' | 'high';
  reasons: string[];
} {
  const reasons: string[] = [];
  if (patch.scoreThreshold !== undefined && patch.scoreThreshold < 55) {
    reasons.push(`Lowering scoreThreshold to ${patch.scoreThreshold} allows weak matches`);
  }
  if (patch.maxYearsGap !== undefined && patch.maxYearsGap > 5) {
    reasons.push(`Increasing maxYearsGap to ${patch.maxYearsGap} years relaxes seniority gating`);
  }
  return { risk: reasons.length > 0 ? 'high' : 'low', reasons };
}

export function applySearchProfilePatch(
  ctx: ServerContext,
  patch: SearchProfilePatchInput,
): {
  preferences: ProfilePreferences;
  changedFields: string[];
  summaryText: string;
} {
  let profile = ctx.repos.profile.getProfile();
  if (!profile) {
    profile = ctx.repos.profile.upsertProfile({
      fullName: 'Jobpilot User',
      email: '',
      phone: '',
      location: patch.locations?.[0] ?? '',
      links: {},
    });
  }

  pushSearchProfileUndoSnapshot(ctx, profile.preferences);

  const nextApply = patch.scoreThreshold ?? profile.preferences.scoreThreshold ?? DEFAULT_APPLY_SCORE_THRESHOLD;
  const rawReview = patch.reviewThreshold ?? profile.preferences.reviewThreshold ?? DEFAULT_REVIEW_SCORE_THRESHOLD;
  const clampedReview = Math.min(rawReview, nextApply);

  const nextPrefs = profilePreferencesSchema.parse({
    ...profile.preferences,
    ...patch,
    scoreThreshold: nextApply,
    reviewThreshold: clampedReview,
    borderlineBand: patch.borderlineBand ?? profile.preferences.borderlineBand ?? DEFAULT_BORDERLINE_BAND,
  });

  ctx.repos.profile.updatePreferences(nextPrefs);

  const changedFields = Object.entries(patch)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k);

  return {
    preferences: nextPrefs,
    changedFields,
    summaryText: `Updated Search Profile (${changedFields.join(', ') || 'preferences'}).`,
  };
}

export function undoSearchProfilePatch(ctx: ServerContext): {
  undone: boolean;
  preferences: ProfilePreferences | null;
  remainingUndoCount: number;
} {
  const stack = getSearchProfileUndoStack(ctx);
  if (stack.length === 0) {
    return {
      undone: false,
      preferences: ctx.repos.profile.getProfile()?.preferences ?? null,
      remainingUndoCount: 0,
    };
  }
  const previous = stack.pop()!;
  ctx.repos.settings.set(UNDO_STACK_KEY, stack);
  const updated = ctx.repos.profile.updatePreferences(previous);
  return {
    undone: true,
    preferences: updated.preferences,
    remainingUndoCount: stack.length,
  };
}

export function listLearningProposals(ctx: ServerContext): LearnedProfileProposal[] {
  const raw = ctx.repos.settings.get<LearnedProfileProposal[]>(PROPOSALS_KEY);
  return Array.isArray(raw) ? raw : [];
}

export function createLearningProposal(
  ctx: ServerContext,
  input: {
    field: LearnedProposalField;
    action: 'add' | 'remove' | 'set';
    proposedValue: string | number;
    reason: string;
    source: 'chat' | 'decision_pattern';
  },
): LearnedProfileProposal {
  const list = listLearningProposals(ctx);
  const existing = list.find(
    (p) =>
      p.status === 'proposed' &&
      p.field === input.field &&
      p.action === input.action &&
      String(p.proposedValue).toLowerCase() === String(input.proposedValue).toLowerCase(),
  );
  if (existing) return existing;

  const proposal: LearnedProfileProposal = {
    id: crypto.randomUUID(),
    field: input.field,
    action: input.action,
    proposedValue: input.proposedValue,
    reason: input.reason.trim(),
    source: input.source,
    status: 'proposed',
    createdAt: new Date().toISOString(),
    decidedAt: null,
  };
  list.unshift(proposal);
  ctx.repos.settings.set(PROPOSALS_KEY, list.slice(0, 60));
  return proposal;
}

export function decideLearningProposal(
  ctx: ServerContext,
  id: string,
  decision: 'accepted' | 'rejected',
): {
  proposal: LearnedProfileProposal | null;
  appliedPatchSummary: string | null;
} {
  const list = listLearningProposals(ctx);
  const idx = list.findIndex((p) => p.id === id);
  if (idx === -1) return { proposal: null, appliedPatchSummary: null };

  const target = { ...list[idx]!, status: decision, decidedAt: new Date().toISOString() };
  list[idx] = target;
  ctx.repos.settings.set(PROPOSALS_KEY, list);

  if (decision !== 'accepted') {
    return { proposal: target, appliedPatchSummary: null };
  }

  const profile = ctx.repos.profile.getProfile();
  const prefs = profilePreferencesSchema.parse(profile?.preferences ?? {});
  const patch: SearchProfilePatchInput = {};
  const valStr = String(target.proposedValue).trim();

  if (
    target.field === 'targetRoles' ||
    target.field === 'locations' ||
    target.field === 'seniority' ||
    target.field === 'dealBreakers' ||
    target.field === 'blockedCompanies' ||
    target.field === 'excludedTitleKeywords'
  ) {
    const current = [...(prefs[target.field] ?? [])];
    if (target.action === 'remove') {
      patch[target.field] = current.filter((x) => x.toLowerCase() !== valStr.toLowerCase());
    } else if (!current.some((x) => x.toLowerCase() === valStr.toLowerCase())) {
      patch[target.field] = [...current, valStr];
    } else {
      patch[target.field] = current;
    }
  } else if (target.field === 'remotePreference') {
    if (
      valStr === 'any' ||
      valStr === 'remote_only' ||
      valStr === 'hybrid' ||
      valStr === 'onsite'
    ) {
      patch.remotePreference = valStr;
    }
  } else {
    const num = Number(target.proposedValue);
    if (Number.isFinite(num)) {
      if (target.field === 'yearsOfExperience') patch.yearsOfExperience = num;
      if (target.field === 'maxYearsGap') patch.maxYearsGap = Math.round(num);
      if (target.field === 'maxJobAgeDays') patch.maxJobAgeDays = Math.round(num);
      if (target.field === 'scoreThreshold') patch.scoreThreshold = Math.round(num);
      if (target.field === 'reviewThreshold') patch.reviewThreshold = Math.round(num);
      if (target.field === 'minSalary') patch.minSalary = Math.round(num);
    }
  }

  const applied = applySearchProfilePatch(ctx, patch);
  return { proposal: target, appliedPatchSummary: applied.summaryText };
}

export function computeOnboardingStatus(ctx: ServerContext): {
  readyCount: number;
  totalCount: number;
  complete: boolean;
  missingSteps: Array<{ key: string; label: string; howToComplete: string }>;
  nextPrompt: string;
} {
  const profile = ctx.repos.profile.getProfile();
  const resumes = ctx.repos.profile.listResumes();
  const facts = ctx.repos.profile.listFacts(undefined, { confirmedOnly: true });
  const googleSaved = Boolean(ctx.repos.credentials.getSummary('owner', GOOGLE_ACCOUNT_SITE_KEY));
  const gmailConfigured = Boolean(
    ctx.gmailClient.getOAuthConfig() ||
      ctx.gmailClient.getProxyBridge() ||
      ctx.gmailClient.getCredentials(),
  );

  const missingSteps: Array<{ key: string; label: string; howToComplete: string }> = [];
  if (!profile || !profile.fullName.trim()) {
    missingSteps.push({
      key: 'profile',
      label: 'Basic profile name & email',
      howToComplete: 'Tell me your full name and email, or fill Profile -> Candidate Identity.',
    });
  }
  if (resumes.length === 0) {
    missingSteps.push({
      key: 'resume',
      label: 'Upload a CV / resume',
      howToComplete: 'Send your PDF/DOCX resume here on iMessage or upload it in Profile.',
    });
  } else if (facts.length === 0) {
    missingSteps.push({
      key: 'confirmed_facts',
      label: 'Confirm extracted CV facts',
      howToComplete: 'Reply yes after reviewing the extracted facts from your uploaded resume, or confirm them in Profile.',
    });
  }
  if (!profile || profile.preferences.targetRoles.length === 0) {
    missingSteps.push({
      key: 'target_roles',
      label: 'Target roles',
      howToComplete: 'Reply with your target roles (for example: "Target AI Engineer and Full Stack").',
    });
  }
  if (
    !profile ||
    (profile.preferences.locations.length === 0 && profile.preferences.remotePreference === 'any')
  ) {
    missingSteps.push({
      key: 'locations',
      label: 'Preferred cities or remote preference',
      howToComplete: 'Tell me your cities or remote preference (for example: "Bengaluru or remote").',
    });
  }
  if (!googleSaved) {
    missingSteps.push({
      key: 'google_login',
      label: 'Google login for portals (optional for Sign in with Google)',
      howToComplete: 'Add it securely in Settings -> Google account (never paste passwords in chat).',
    });
  }
  if (!gmailConfigured) {
    missingSteps.push({
      key: 'gmail_oauth',
      label: 'Gmail connection for verification codes & outreach',
      howToComplete: 'Connect Gmail in Settings -> Connections.',
    });
  }

  const totalCount = 6;
  const readyCount = Math.max(0, totalCount - missingSteps.length);
  const nextPrompt =
    missingSteps.length === 0
      ? 'Onboarding is complete! Ask me to search for matching jobs anytime.'
      : `Setup ${readyCount}/${totalCount} ready. Next step: ${missingSteps[0]!.label} — ${missingSteps[0]!.howToComplete}`;

  return {
    readyCount,
    totalCount,
    complete: missingSteps.length === 0,
    missingSteps,
    nextPrompt,
  };
}
