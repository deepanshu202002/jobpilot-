import { z } from 'zod';
import {
  APPLICATION_MODES,
  APPLICATION_STATUSES,
  APPROVAL_STATUSES,
  AUDIT_ACTORS,
  CONNECTION_STATUSES,
  CONNECTION_TYPES,
  CONTACT_CONFIDENCE_LEVELS,
  CONTACT_MX_STATUSES,
  CONTACT_STATUSES,
  CONTACT_TYPES,
  DEFAULT_APPLY_SCORE_THRESHOLD,
  DEFAULT_BORDERLINE_BAND,
  DEFAULT_DAILY_PROACTIVE_CAP,
  DEFAULT_REVIEW_SCORE_THRESHOLD,
  EMAIL_CLASSIFICATIONS,
  FACT_KINDS,
  JOB_STATUSES,
  MATCH_DECISION_BANDS,
  MATCH_TIERS,
  MAX_DAILY_OUTREACH_SEND_CAP,
  MAX_DAILY_PROACTIVE_CAP,
  OUTREACH_EVENT_TYPES,
  OUTREACH_KINDS,
  OUTREACH_STATUSES,
  OUTREACH_TONES,
  RETRIEVAL_STRATEGIES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  type SCHEDULED_TASK_KINDS,
  type TAKEOVER_REASONS,
  type TAKEOVER_STATUSES,
  CREDENTIAL_AUTH_TYPES,
  CREDENTIAL_LOGIN_OUTCOMES,
  GOOGLE_SESSION_POLICIES,
  PERMISSION_CAPABILITIES,
  PERMISSION_DECISION_OUTCOMES,
  PERMISSION_RULE_STATUSES,
  SKIP_REASON_TAGS,
  TRUST_ACTIONS,
  TRUST_PROFILES,
  AGENT_MEMORY_KINDS,
  AGENT_NOTIFICATION_TYPES,
  AGENT_TASK_KINDS,
  AGENT_TASK_STATUSES,
  AGENT_TOKEN_SCOPES,
  APPROVAL_KINDS,
  FACT_PROVENANCE_SOURCES,
  SENIORITY_LEVELS,
  SUPPRESSION_REASONS,
  VALIDATION_STATUSES,
} from './constants.js';
import { EMPLOYMENT_TYPES } from './constants.js';
import { EXPERIENCE_FILTER_RANGES } from './experience.js';

export const jobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const factKindSchema = z.enum(FACT_KINDS);
export type FactKind = z.infer<typeof factKindSchema>;

export const approvalStatusSchema = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const applicationModeSchema = z.enum(APPLICATION_MODES);
export type ApplicationMode = z.infer<typeof applicationModeSchema>;

export const applicationStatusSchema = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof applicationStatusSchema>;

export const validationStatusSchema = z.enum(VALIDATION_STATUSES);
export type ValidationStatus = z.infer<typeof validationStatusSchema>;

export const emailClassificationSchema = z.enum(EMAIL_CLASSIFICATIONS);
export type EmailClassification = z.infer<typeof emailClassificationSchema>;

export const contactTypeSchema = z.enum(CONTACT_TYPES);
export type ContactType = z.infer<typeof contactTypeSchema>;

export const contactMxStatusSchema = z.enum(CONTACT_MX_STATUSES);
export type ContactMxStatus = z.infer<typeof contactMxStatusSchema>;

export const contactConfidenceLevelSchema = z.enum(CONTACT_CONFIDENCE_LEVELS);
export type ContactConfidenceLevel = z.infer<typeof contactConfidenceLevelSchema>;

export const contactStatusSchema = z.enum(CONTACT_STATUSES);
export type ContactStatus = z.infer<typeof contactStatusSchema>;

export const outreachKindSchema = z.enum(OUTREACH_KINDS);
export type OutreachKind = z.infer<typeof outreachKindSchema>;

export const outreachToneSchema = z.enum(OUTREACH_TONES);
export type OutreachTone = z.infer<typeof outreachToneSchema>;

export const outreachStatusSchema = z.enum(OUTREACH_STATUSES);
export type OutreachStatus = z.infer<typeof outreachStatusSchema>;

export const outreachEventTypeSchema = z.enum(OUTREACH_EVENT_TYPES);
export type OutreachEventType = z.infer<typeof outreachEventTypeSchema>;

export const suppressionReasonSchema = z.enum(SUPPRESSION_REASONS);
export type SuppressionReason = z.infer<typeof suppressionReasonSchema>;

export const auditActorSchema = z.enum(AUDIT_ACTORS);
export type AuditActor = z.infer<typeof auditActorSchema>;

export const runTriggerSchema = z.enum(RUN_TRIGGERS);
export type RunTrigger = z.infer<typeof runTriggerSchema>;

export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

// Auth
export const authLoginInputSchema = z.object({
  passcode: z.string().min(4).max(128),
});
export type AuthLoginInput = z.infer<typeof authLoginInputSchema>;

export const authMeSchema = z.object({
  authenticated: z.boolean(),
  expiresAt: z.string().optional(),
});
export type AuthMe = z.infer<typeof authMeSchema>;

// Setup
export const setupStatusSchema = z.object({
  completed: z.boolean(),
  steps: z.object({
    providerConfigured: z.boolean(),
    resumeUploaded: z.boolean(),
    profileReviewed: z.boolean(),
    preferencesSet: z.boolean(),
  }),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;

// Providers
export const llmErrorCategorySchema = z.enum([
  'network',
  'dns',
  'proxy',
  'tls',
  'timeout',
  'auth',
  'bad_request',
  'quota',
  'server',
  'region_unsupported',
  'bad_base_url',
  'config',
  'unknown',
]);
export type LlmErrorCategory = z.infer<typeof llmErrorCategorySchema>;

export function validateProviderBaseUrl(
  providerId: string,
  rawBaseUrl: string,
): { ok: true; normalized: string } | { ok: false; message: string } {
  const trimmed = rawBaseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: 'baseUrl must be a valid URL including http:// or https://' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      message: `Unsupported baseUrl scheme "${parsed.protocol}"; use https:// or http://`,
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: 'Do not embed credentials inside provider baseUrl' };
  }
  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      message: 'Provider baseUrl must not contain query parameters or fragments',
    };
  }
  if (providerId === 'gemini') {
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1';
    if (!isLoopback && parsed.protocol !== 'https:') {
      return { ok: false, message: 'Google Gemini baseUrl must use https://' };
    }
    if (!parsed.pathname.endsWith('/')) {
      return {
        ok: false,
        message:
          'Google Gemini OpenAI-compatible baseUrl must end with a trailing slash: https://generativelanguage.googleapis.com/v1beta/openai/',
      };
    }
    if (
      parsed.hostname === 'generativelanguage.googleapis.com' &&
      parsed.pathname !== '/v1beta/openai/'
    ) {
      return {
        ok: false,
        message:
          'Google Gemini OpenAI-compatible baseUrl must be https://generativelanguage.googleapis.com/v1beta/openai/',
      };
    }
  }
  return { ok: true, normalized: trimmed };
}

export const llmNetworkConfigSchema = z.object({
  proxyUrl: z
    .string()
    .trim()
    .nullable()
    .default(null)
    .refine((val) => {
      if (!val) return true;
      try {
        const u = new URL(val);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch {
        return false;
      }
    }, 'Proxy URL must use http:// or https://'),
  noProxy: z.string().trim().nullable().default(null),
  preferIpv4: z.boolean().default(false),
  connectTimeoutMs: z.number().int().min(1000).max(60000).default(10000),
  totalTimeoutMs: z.number().int().min(2000).max(600000).default(60000),
});
export type LlmNetworkConfig = z.infer<typeof llmNetworkConfigSchema>;

export const providerHealthSchema = z.object({
  providerId: z.string(),
  status: z.enum(['unknown', 'healthy', 'degraded', 'cooldown', 'misconfigured']),
  lastErrorCategory: llmErrorCategorySchema.nullable().default(null),
  lastErrorMessage: z.string().nullable().default(null),
  lastFixHint: z.string().nullable().default(null),
  consecutiveFailures: z.number().int().nonnegative().default(0),
  cooldownUntil: z.string().nullable().default(null),
  lastSuccessAt: z.string().nullable().default(null),
  lastFailureAt: z.string().nullable().default(null),
  lastLatencyMs: z.number().int().nonnegative().nullable().default(null),
});
export type ProviderHealth = z.infer<typeof providerHealthSchema>;

export const providerConfigInputSchema = z
  .object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(100),
    baseUrl: z.string().url(),
    model: z.string().min(1).max(200),
    embeddingModel: z.string().max(200).nullable().optional(),
    priority: z.number().int().min(0).max(1000).default(10),
    enabled: z.boolean().default(true),
    localOnly: z.boolean().default(false),
    apiKey: z.string().max(500).optional(),
    rpmLimit: z.number().int().min(1).max(10000).default(30),
    dailyLimit: z.number().int().min(1).max(1000000).default(1000),
  })
  .superRefine((val, ctx) => {
    const check = validateProviderBaseUrl(val.id, val.baseUrl);
    if (!check.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseUrl'],
        message: check.message,
      });
    }
  });
export type ProviderConfigInput = z.infer<typeof providerConfigInputSchema>;

export const providerConfigSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(100),
  baseUrl: z.string().url(),
  model: z.string().min(1).max(200),
  embeddingModel: z.string().max(200).nullable().optional(),
  priority: z.number().int().min(0).max(1000).default(10),
  enabled: z.boolean().default(true),
  localOnly: z.boolean().default(false),
  rpmLimit: z.number().int().min(1).max(10000).default(30),
  dailyLimit: z.number().int().min(1).max(1000000).default(1000),
  hasApiKey: z.boolean(),
  keySecretRef: z.string().nullable(),
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export const providerUsageSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  day: z.string(),
  requests: z.number().int(),
  tokens: z.number().int(),
  errors: z.number().int(),
});
export type ProviderUsage = z.infer<typeof providerUsageSchema>;

// Profile & Preferences
export const trustProfileSchema = z.enum(TRUST_PROFILES);
export type TrustProfile = z.infer<typeof trustProfileSchema>;

export const trustActionSchema = z.enum(TRUST_ACTIONS);
export type TrustAction = z.infer<typeof trustActionSchema>;

export const profilePreferencesSchema = z.object({
  targetRoles: z.array(z.string()).default([]),
  roleResumeMap: z.record(z.string(), z.string()).default({}),
  locations: z.array(z.string()).default([]),
  remotePreference: z.enum(['any', 'remote_only', 'hybrid', 'onsite']).default('any'),
  seniority: z.array(z.string()).default([]),
  yearsOfExperience: z.number().min(0).max(50).nullable().default(null),
  maxYearsGap: z.number().min(0).max(10).default(1),
  countInternshipsAsExperience: z.boolean().default(false),
  countProjectsAsExperience: z.boolean().default(false),
  roleSynonyms: z.record(z.string(), z.array(z.string())).default({}),
  excludedTitleKeywords: z.array(z.string()).default([]),
  employmentTypes: z.array(z.string()).default(['full_time']),
  maxJobAgeDays: z.number().int().min(1).max(365).nullable().default(30),
  scraperSlowMode: z.boolean().default(false),
  scraperActiveHoursStart: z.number().int().min(0).max(23).nullable().default(null),
  scraperActiveHoursEnd: z.number().int().min(1).max(24).nullable().default(null),
  minSalary: z.number().int().nonnegative().nullable().default(null),
  salaryCurrency: z.string().default('USD'),
  dealBreakers: z.array(z.string()).default([]),
  blockedCompanies: z.array(z.string()).default([]),
  workAuthorization: z.string().default(''),
  scoreThreshold: z.number().int().min(0).max(100).default(DEFAULT_APPLY_SCORE_THRESHOLD),
  reviewThreshold: z.number().int().min(0).max(100).default(DEFAULT_REVIEW_SCORE_THRESHOLD),
  borderlineBand: z.number().int().min(0).max(25).default(DEFAULT_BORDERLINE_BAND),
  dailyProactiveCap: z.number().int().min(1).max(MAX_DAILY_PROACTIVE_CAP).optional(),
  highRecallMode: z.boolean().optional(),
  dailyApplicationCap: z.number().int().min(1).max(100).default(10),
  dailyOutreachCap: z.number().int().min(0).max(MAX_DAILY_OUTREACH_SEND_CAP).default(10),
  mailSendMode: z.enum(['draft', 'send']).optional(),
  mailDomainCooldownDays: z.number().int().min(0).max(90).optional(),
  mailActiveHoursStart: z.number().int().min(0).max(23).nullable().optional(),
  mailActiveHoursEnd: z.number().int().min(1).max(24).nullable().optional(),
  mailTone: outreachToneSchema.optional(),
  mailSignature: z.string().max(1000).optional(),
  mailIncludePhone: z.boolean().optional(),
  mailIncludeLinkedIn: z.boolean().optional(),
  mailEligibleContactTypes: z.array(contactTypeSchema).optional(),
  mailFollowUpEnabled: z.boolean().optional(),
  mailFollowUpWaitDays: z.number().int().min(1).max(30).optional(),
  scheduleCron: z.string().default('0 12,17,21 * * *'),
  approvalExpiryHours: z.number().int().min(1).max(168).default(48),
  trustProfile: trustProfileSchema.default('guarded').optional(),
  googleSessionPolicy: z.enum(GOOGLE_SESSION_POLICIES).default('keep_session').optional(),
  liveMode: z.boolean().default(false),
  autoApplyEnabled: z.boolean().default(false),
  autoApplyMinScore: z.number().int().min(0).max(100).default(85),
  applyHoldSeconds: z.number().int().min(0).max(60).default(15).optional(),
  localOnlyMode: z.boolean().default(false),
  enabledSources: z
    .array(z.string())
    .default([
      'remotive',
      'greenhouse',
      'lever',
      'ashby',
      'arbeitnow',
      'himalayas',
      'jobicy',
      'remoteok',
    ]),
});
export type ProfilePreferences = z.infer<typeof profilePreferencesSchema>;

export interface MatchingThresholds {
  applyThreshold: number;
  reviewThreshold: number;
  borderlineBand: number;
  dailyProactiveCap: number;
}

/**
 * Resolves normalized apply/review thresholds and outbound proactive limits
 * from user preferences. Guarantees reviewThreshold <= applyThreshold so
 * review-band jobs (e.g. score=68 with applyThreshold=75) are counted cleanly
 * in digests without triggering approval pushes.
 */
export function resolveMatchingThresholds(
  prefs?: Partial<ProfilePreferences> | null,
): MatchingThresholds {
  const applyThreshold = Math.max(
    0,
    Math.min(100, Math.round(prefs?.scoreThreshold ?? DEFAULT_APPLY_SCORE_THRESHOLD)),
  );
  const rawReview = Math.max(
    0,
    Math.min(100, Math.round(prefs?.reviewThreshold ?? DEFAULT_REVIEW_SCORE_THRESHOLD)),
  );
  const reviewThreshold = Math.min(rawReview, applyThreshold);
  const borderlineBand = Math.max(
    0,
    Math.min(25, Math.round(prefs?.borderlineBand ?? DEFAULT_BORDERLINE_BAND)),
  );
  const dailyProactiveCap = Math.max(
    1,
    Math.min(
      MAX_DAILY_PROACTIVE_CAP,
      Math.round(prefs?.dailyProactiveCap ?? DEFAULT_DAILY_PROACTIVE_CAP),
    ),
  );
  return {
    applyThreshold,
    reviewThreshold,
    borderlineBand,
    dailyProactiveCap,
  };
}

export const profileLinksSchema = z.object({
  github: z.string().optional(),
  linkedin: z.string().optional(),
  portfolio: z.string().optional(),
  twitter: z.string().optional(),
  other: z.array(z.string()).optional(),
});
export type ProfileLinks = z.infer<typeof profileLinksSchema>;

export const profileInputSchema = z.object({
  fullName: z.string().min(1).max(200),
  email: z.string().email().or(z.literal('')).default(''),
  phone: z.string().max(50).default(''),
  location: z.string().max(200).default(''),
  links: profileLinksSchema.default({}),
  preferences: profilePreferencesSchema.optional(),
});
export type ProfileInput = z.infer<typeof profileInputSchema>;

export const profileSchema = profileInputSchema.extend({
  id: z.literal(1),
  preferences: profilePreferencesSchema,
  updatedAt: z.string(),
});
export type Profile = z.infer<typeof profileSchema>;

const optStr = z
  .string()
  .nullish()
  .transform((v) => (v && v.trim().length > 0 ? v : undefined));

const optStrArray = z
  .array(z.string())
  .nullish()
  .transform((v) => v ?? []);

export const parsedResumeSchema = z.object({
  fullName: optStr,
  email: optStr,
  phone: optStr,
  location: optStr,
  summary: optStr,
  skills: optStrArray,
  experiences: z
    .array(
      z.object({
        company: z.string(),
        title: z.string(),
        startDate: optStr,
        endDate: optStr,
        location: optStr,
        bullets: optStrArray,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  projects: z
    .array(
      z.object({
        name: z.string(),
        description: optStr,
        technologies: optStrArray,
        bullets: optStrArray,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  education: z
    .array(
      z.object({
        institution: z.string(),
        degree: optStr,
        field: optStr,
        graduationDate: optStr,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  certifications: optStrArray,
  achievements: optStrArray,
  links: optStrArray,
});
export type ParsedResume = z.infer<typeof parsedResumeSchema>;

export const resumeSchema = z.object({
  id: z.string(),
  roleTag: z.string(),
  label: z.string(),
  filename: z.string(),
  filePath: z.string(),
  parsed: parsedResumeSchema.nullable(),
  isDefault: z.boolean(),
  createdAt: z.string(),
});
export type Resume = z.infer<typeof resumeSchema>;

export const factProvenanceSourceSchema = z.enum(FACT_PROVENANCE_SOURCES);
export type FactProvenanceSource = z.infer<typeof factProvenanceSourceSchema>;

export const factInputSchema = z.object({
  kind: factKindSchema,
  text: z.string().min(1).max(4000),
  structured: z.record(z.string(), z.unknown()).default({}),
  sourceResumeId: z.string().nullable().optional(),
});
export type FactInput = z.infer<typeof factInputSchema>;

export const profileFactSchema = factInputSchema.extend({
  id: z.string(),
  provenanceSource: factProvenanceSourceSchema.optional(),
  provenanceChannel: z.string().optional(),
  provenanceActor: z.string().optional(),
  version: z.number().int().positive().optional(),
  confirmedAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type ProfileFact = z.infer<typeof profileFactSchema>;

export const skillRelationshipEntrySchema = z.object({
  skill: z.string(),
  equivalents: z.array(z.string()).default([]),
  related: z.array(z.string()).default([]),
  transferableCapabilities: z.array(z.string()).default([]),
  domains: z.array(z.string()).default([]),
});
export type SkillRelationshipEntry = z.infer<typeof skillRelationshipEntrySchema>;

export const candidateProfileInsightSchema = z.object({
  demonstratedSkills: z.array(z.string()).default([]),
  listedOnlySkills: z.array(z.string()).default([]),
  languages: z.array(z.string()).default([]),
  backendFrontend: z.array(z.string()).default([]),
  cloudDevOps: z.array(z.string()).default([]),
  aiMlLlm: z.array(z.string()).default([]),
  databases: z.array(z.string()).default([]),
  businessProduct: z.array(z.string()).default([]),
  projectsSummary: z
    .array(
      z.object({
        name: z.string(),
        capabilities: z.array(z.string()).default([]),
        technologies: z.array(z.string()).default([]),
        summary: z.string(),
      }),
    )
    .default([]),
  experiencesSummary: z
    .array(
      z.object({
        role: z.string(),
        company: z.string(),
        capabilities: z.array(z.string()).default([]),
        responsibilities: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  educationCertifications: z.array(z.string()).default([]),
  suitableSeniorities: z.array(z.string()).default([]),
  expandedRoles: z
    .object({
      direct: z.array(z.string()).default([]),
      adjacent: z.array(z.string()).default([]),
      emergingHybrid: z.array(z.string()).default([]),
    })
    .default({ direct: [], adjacent: [], emergingHybrid: [] }),
  skillRelationships: z.array(skillRelationshipEntrySchema).default([]),
  capabilitySummary: z.string().default(''),
  generatedAt: z.string(),
  source: z.enum(['llm', 'deterministic']).default('deterministic'),
  fingerprint: z.string().default(''),
});
export type CandidateProfileInsight = z.infer<typeof candidateProfileInsightSchema>;

// Jobs & Scoring
export const jobRequirementsSchema = z.object({
  minYears: z.number().min(0).max(40).nullable().default(null),
  maxYears: z.number().min(0).max(40).nullable().default(null),
  seniority: z.enum(SENIORITY_LEVELS).default('unknown'),
  employmentType: z.enum(EMPLOYMENT_TYPES).default('unknown'),
  roleFamily: z.string().default('unknown'),
  mustHaveSkills: z.array(z.string()).default([]),
  niceToHaveSkills: z.array(z.string()).default([]),
  bonusSkills: z.array(z.string()).default([]),
  responsibilities: z.array(z.string()).default([]),
  education: z.string().nullable().default(null),
  location: z.string().nullable().default(null),
  remote: z.enum(['remote', 'hybrid', 'onsite', 'unknown']).default('unknown'),
  workAuthorization: z.string().nullable().default(null),
  freshersAllowed: z.boolean().nullable().default(null),
  evidence: z.record(z.string(), z.string()).default({}),
  confidence: z.number().min(0).max(1).default(0.5),
  extractionSource: z.enum(['deterministic', 'hybrid_llm']).default('deterministic'),
});
export type JobRequirements = z.infer<typeof jobRequirementsSchema>;

export const gateResultSchema = z.object({
  passed: z.boolean(),
  gateName: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
  evidence: z.string().nullable().default(null),
  unknownWarnings: z.array(z.string()).default([]),
  failedGates: z
    .array(
      z.object({
        gateName: z.string(),
        reason: z.string(),
        evidence: z.string().nullable().default(null),
      }),
    )
    .optional(),
  nonBypassableFailed: z.boolean().optional(),
});
export type GateResult = z.infer<typeof gateResultSchema>;

export const requirementMatchRowSchema = z.object({
  requirement: z.string(),
  category: z
    .enum(['role', 'must_skill', 'nice_skill', 'experience', 'domain', 'other'])
    .default('other'),
  matchedFactIds: z.array(z.string()).default([]),
  status: z.enum(['matched', 'partial', 'missing']).default('missing'),
  confidence: z.number().min(0).max(1).default(0.5),
  evidence: z.string().default(''),
});
export type RequirementMatchRow = z.infer<typeof requirementMatchRowSchema>;

export const rubricSubScoresSchema = z.object({
  roleFit: z.number().min(0).max(30),
  skillsCoverage: z.number().min(0).max(30),
  experienceFit: z.number().min(0).max(25),
  domainFit: z.number().min(0).max(15),
  rawTotal: z.number().min(0).max(100),
  finalScore: z.number().min(0).max(100),
  capsApplied: z.array(z.string()).default([]),
  decision: z.enum(MATCH_DECISION_BANDS),
  borderlineSecondPass: z.boolean().default(false),
  disagreementFlag: z.boolean().default(false),
  resumeReason: z.string().default(''),
  confidence: z.number().min(0).max(1).default(1),
  matchTier: z.enum(MATCH_TIERS).optional(),
});
export type RubricSubScores = z.infer<typeof rubricSubScoresSchema>;

export const transferableSkillMatchSchema = z.object({
  candidateSkill: z.string(),
  targetRequirement: z.string(),
  rationale: z.string(),
});
export type TransferableSkillMatch = z.infer<typeof transferableSkillMatchSchema>;

export const matchExplanationSchema = z.object({
  summary: z.string(),
  directMatchedSkills: z.array(z.string()).default([]),
  transferableSkills: z.array(transferableSkillMatchSchema).default([]),
  missingRequirements: z.array(z.string()).default([]),
  projectRelevance: z.array(z.string()).default([]),
  matchTier: z.enum(MATCH_TIERS).default('adjacent'),
  retrievalStrategies: z.array(z.enum(RETRIEVAL_STRATEGIES)).default([]),
  retrievalScore: z.number().min(0).max(100).default(0),
});
export type MatchExplanation = z.infer<typeof matchExplanationSchema>;

export const jobMatchFeedbackSchema = z.object({
  label: z.enum(['good_match', 'wrong_match']),
  reason: z.string().max(500).default(''),
  updatedAt: z.string(),
});
export type JobMatchFeedback = z.infer<typeof jobMatchFeedbackSchema>;

export const alternateJobLinkSchema = z.object({
  source: z.string(),
  url: z.string(),
  fetchedAt: z.string().optional(),
});
export type AlternateJobLink = z.infer<typeof alternateJobLinkSchema>;

export const jobSchema = z.object({
  id: z.string(),
  source: z.string(),
  externalId: z.string(),
  url: z.string().url(),
  company: z.string(),
  title: z.string(),
  location: z.string(),
  remote: z.boolean(),
  description: z.string(),
  salaryText: z.string().nullable(),
  postedAt: z.string().nullable(),
  sourcePostedText: z.string().nullable().optional(),
  fetchedAt: z.string(),
  dedupeHash: z.string(),
  status: jobStatusSchema,
  searchQuery: z.string().nullable().default(null),
  alternateLinks: z.array(alternateJobLinkSchema).optional(),
});
export type Job = z.infer<typeof jobSchema>;

export const jobScoreSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  resumeId: z.string().nullable(),
  score: z.number().min(0).max(100),
  reasons: z.array(z.string()),
  hardMismatches: z.array(z.string()),
  model: z.string(),
  createdAt: z.string(),
  requirements: jobRequirementsSchema.nullable().optional(),
  gate: gateResultSchema.nullable().optional(),
  requirementTable: z.array(requirementMatchRowSchema).optional(),
  subScores: rubricSubScoresSchema.nullable().optional(),
  matchExplanation: matchExplanationSchema.nullable().optional(),
  feedback: jobMatchFeedbackSchema.nullable().optional(),
});
export type JobScore = z.infer<typeof jobScoreSchema>;

export const jobQuerySchema = z.object({
  status: z.union([jobStatusSchema, z.enum(['rejected_all', 'non_rejected'])]).optional(),
  source: z.string().optional(),
  location: z.string().max(200).optional(),
  remote: z.enum(['all', 'remote', 'onsite']).optional(),
  relevantOnly: z.coerce.boolean().optional(),
  gate: z.enum(['all', 'passed', 'rejected', 'location_rejected']).optional(),
  seniority: z.string().max(40).optional(),
  expRange: z.enum(EXPERIENCE_FILTER_RANGES).optional(),
  minExpYears: z.coerce.number().min(0).max(40).optional(),
  maxExpYears: z.coerce.number().min(0).max(40).optional(),
  band: z.enum(MATCH_DECISION_BANDS).optional(),
  matchTier: z.enum(MATCH_TIERS).optional(),
  maxAgeDays: z.coerce.number().int().min(1).max(365).optional(),
  fetchedFrom: z.string().max(64).optional(),
  fetchedTo: z.string().max(64).optional(),
  postedFrom: z.string().max(64).optional(),
  postedTo: z.string().max(64).optional(),
  minScore: z.coerce.number().min(0).max(100).optional(),
  search: z.string().max(200).optional(),
  sortBy: z.enum(['postedAt', 'fetchedAt', 'score', 'company']).default('fetchedAt'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type JobQuery = z.infer<typeof jobQuerySchema>;

export function isLocationRejectedJob(
  status: JobStatus,
  score: Pick<JobScore, 'gate' | 'hardMismatches'> | null | undefined,
): boolean {
  if (score?.gate?.gateName === 'location_mismatch') return true;
  if (status !== 'rejected_gate' && status !== 'below_threshold') return false;
  return (score?.hardMismatches ?? []).some((m) =>
    /\b(location|outside preferred|country|foreign|onsite in)\b/i.test(m),
  );
}

// Tailoring
export const citedItemSchema = z.object({
  text: z.string(),
  factIds: z.array(z.string()).min(1),
});
export type CitedItem = z.infer<typeof citedItemSchema>;

export const tailoredContentSchema = z.object({
  headline: z.string(),
  summary: z.array(citedItemSchema),
  skills: z.array(citedItemSchema),
  experience: z.array(
    z.object({
      company: z.string(),
      title: z.string(),
      dates: z.string(),
      factId: z.string(),
      bullets: z.array(citedItemSchema),
    }),
  ),
  projects: z
    .array(
      z.object({
        name: z.string(),
        factId: z.string(),
        bullets: z.array(citedItemSchema),
      }),
    )
    .default([]),
  education: z.array(citedItemSchema).default([]),
  coverLetterParagraphs: z.array(citedItemSchema),
});
export type TailoredContent = z.infer<typeof tailoredContentSchema>;

export const documentGenerationStatusSchema = z.enum(['generating', 'ready', 'failed']);
export type DocumentGenerationStatus = z.infer<typeof documentGenerationStatusSchema>;

export const tailoredDocumentSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  resumeId: z.string(),
  resumePdfPath: z.string().nullable(),
  coverLetterPdfPath: z.string().nullable(),
  content: tailoredContentSchema,
  factIds: z.array(z.string()),
  validationStatus: validationStatusSchema,
  status: documentGenerationStatusSchema.optional(),
  errorMessage: z.string().nullable().optional(),
  violations: z.array(z.string()).optional(),
  resumePdfBytes: z.number().int().nonnegative().nullable().optional(),
  resumePdfPages: z.number().int().nonnegative().nullable().optional(),
  coverLetterPdfBytes: z.number().int().nonnegative().nullable().optional(),
  coverLetterPdfPages: z.number().int().nonnegative().nullable().optional(),
  generationMs: z.number().int().nonnegative().nullable().optional(),
  isStale: z.boolean().optional(),
  updatedAt: z.string().optional(),
  createdAt: z.string(),
});
export type TailoredDocument = z.infer<typeof tailoredDocumentSchema>;

// Approvals & Applications
export const approvalDecisionInputSchema = z.object({
  decision: z.enum(['approved', 'skipped']),
});
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionInputSchema>;

export const approvalKindSchema = z.enum(APPROVAL_KINDS);
export type ApprovalKind = z.infer<typeof approvalKindSchema>;

export const approvalSchema = z.object({
  id: z.string(),
  jobId: z.string().nullable(),
  kind: approvalKindSchema.optional(),
  targetId: z.string().nullable().optional(),
  actionHash: z.string().nullable().optional(),
  renderedSummary: z.string().nullable().optional(),
  codeExpiresAt: z.string().nullable().optional(),
  codeConsumedAt: z.string().nullable().optional(),
  channel: z.string(),
  status: approvalStatusSchema,
  messageRef: z.string().nullable(),
  requestedAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const applicationSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  tailoredDocumentId: z.string().nullable(),
  resumeId: z.string().nullable().optional(),
  resumeVersionId: z.string().nullable().optional(),
  ats: z.string().nullable().optional(),
  submitKey: z.string().nullable().optional(),
  confirmationRef: z.string().nullable().optional(),
  confirmationCode: z.string().nullable().optional(),
  confirmationText: z.string().nullable().optional(),
  finalUrl: z.string().nullable().optional(),
  answers: z.record(z.string()).nullable().optional(),
  mode: applicationModeSchema,
  status: applicationStatusSchema,
  startedAt: z.string().nullable().optional(),
  submittedAt: z.string().nullable(),
  screenshotPath: z.string().nullable(),
  error: z.string().nullable(),
});
export type Application = z.infer<typeof applicationSchema>;

// Answer bank, Templates, Outreach, Emails
export const answerBankInputSchema = z.object({
  questionText: z.string().min(1).max(1000),
  answerText: z.string().min(1).max(4000),
  factIds: z.array(z.string()).default([]),
});
export type AnswerBankInput = z.infer<typeof answerBankInputSchema>;

export const answerBankEntrySchema = answerBankInputSchema.extend({
  id: z.string(),
  questionNorm: z.string(),
  createdAt: z.string(),
});
export type AnswerBankEntry = z.infer<typeof answerBankEntrySchema>;

export const emailTemplateInputSchema = z.object({
  roleTag: z.string().min(1).max(100),
  subjectTemplate: z.string().min(1).max(500),
  bodyTemplate: z.string().min(1).max(10000),
  tone: outreachToneSchema.optional(),
  kind: outreachKindSchema.optional(),
  variables: z.array(z.string()).optional(),
});
export type EmailTemplateInput = z.infer<typeof emailTemplateInputSchema>;

export const emailTemplateSchema = emailTemplateInputSchema.extend({
  id: z.string(),
  tone: outreachToneSchema.default('concise'),
  kind: outreachKindSchema.default('application'),
  variables: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export const companyContextFactSchema = z.object({
  id: z.string(),
  text: z.string(),
  sourceUrl: z.string(),
  fetchedAt: z.string(),
});
export type CompanyContextFact = z.infer<typeof companyContextFactSchema>;

export const companyRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  normName: z.string(),
  domain: z.string().nullable(),
  careersUrl: z.string().nullable(),
  contextFacts: z.array(companyContextFactSchema).default([]),
  fetchedAt: z.string(),
  expiresAt: z.string(),
});
export type CompanyRecord = z.infer<typeof companyRecordSchema>;

export const contactSchema = z.object({
  id: z.string(),
  companyId: z.string().nullable().optional(),
  companyName: z.string(),
  jobId: z.string().nullable().optional(),
  email: z.string().email(),
  name: z.string().nullable().optional(),
  roleTitle: z.string().nullable().optional(),
  type: contactTypeSchema,
  sourceUrl: z.string(),
  sourceSnippet: z.string(),
  verifiedMx: contactMxStatusSchema,
  roleBased: z.boolean(),
  domainMatch: z.boolean(),
  confidence: contactConfidenceLevelSchema,
  confidenceScore: z.number().min(0).max(1),
  reason: z.string(),
  status: contactStatusSchema,
  foundAt: z.string(),
  lastChecked: z.string(),
  expiresAt: z.string().nullable().optional(),
});
export type Contact = z.infer<typeof contactSchema>;

export const manualContactInputSchema = z.object({
  companyName: z.string().min(1).max(200),
  jobId: z.string().optional(),
  email: z.string().email(),
  name: z.string().max(200).optional(),
  roleTitle: z.string().max(200).optional(),
  type: contactTypeSchema.optional(),
  notes: z.string().max(500).optional(),
});
export type ManualContactInput = z.infer<typeof manualContactInputSchema>;

export const outreachAttachmentSchema = z.object({
  kind: z.enum(['resume', 'cover_letter', 'other']),
  filename: z.string(),
  filePath: z.string(),
  sizeBytes: z.number().int().nonnegative().optional(),
});
export type OutreachAttachment = z.infer<typeof outreachAttachmentSchema>;

export const groundingCitationSchema = z.object({
  sentence: z.string(),
  factIds: z.array(z.string()).default([]),
  companyFactIds: z.array(z.string()).default([]),
});
export type GroundingCitation = z.infer<typeof groundingCitationSchema>;

export const outreachSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  companyId: z.string().nullable().optional(),
  contactId: z.string().nullable().optional(),
  toEmail: z.string().email(),
  templateId: z.string().nullable(),
  kind: outreachKindSchema.default('application'),
  subject: z.string().default(''),
  subjectOptions: z.array(z.string()).default([]),
  body: z.string().default(''),
  tone: outreachToneSchema.default('concise'),
  coverLetterText: z.string().default(''),
  coverLetterPath: z.string().nullable().optional(),
  attachments: z.array(outreachAttachmentSchema).default([]),
  factIds: z.array(z.string()).default([]),
  companyFactIds: z.array(z.string()).default([]),
  grounding: z.array(groundingCitationSchema).default([]),
  validationStatus: z.enum(['passed', 'warning', 'failed']).default('passed'),
  violations: z.array(z.string()).default([]),
  approvalHash: z.string().nullable().optional(),
  approvalId: z.string().nullable().optional(),
  confirmedSensitiveContact: z.boolean().default(false),
  gmailDraftId: z.string().nullable(),
  gmailMessageId: z.string().nullable().optional(),
  gmailThreadId: z.string().nullable().optional(),
  status: outreachStatusSchema,
  sentAt: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
  createdAt: z.string(),
});
export type Outreach = z.infer<typeof outreachSchema>;

export const outreachEventSchema = z.object({
  id: z.string(),
  outreachId: z.string(),
  type: outreachEventTypeSchema,
  payload: z.record(z.string(), z.unknown()).default({}),
  ts: z.string(),
});
export type OutreachEvent = z.infer<typeof outreachEventSchema>;

export const suppressionEntrySchema = z.object({
  id: z.string(),
  emailOrDomain: z.string(),
  kind: z.enum(['email', 'domain']),
  reason: suppressionReasonSchema,
  sourceMessageId: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type SuppressionEntry = z.infer<typeof suppressionEntrySchema>;

export const suppressionInputSchema = z.object({
  emailOrDomain: z.string().min(3).max(320),
  reason: suppressionReasonSchema.default('user_blocked'),
});
export type SuppressionInput = z.infer<typeof suppressionInputSchema>;

export const emailRecordSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  threadId: z.string().nullable(),
  fromAddr: z.string(),
  subject: z.string(),
  bodyText: z.string().optional(),
  classification: emailClassificationSchema,
  applicationId: z.string().nullable(),
  outreachId: z.string().nullable().optional(),
  direction: z.enum(['inbound', 'outbound']).default('inbound'),
  receivedAt: z.string(),
});
export type EmailRecord = z.infer<typeof emailRecordSchema>;

export interface ResolvedMailPreferences {
  mailSendMode: 'draft' | 'send';
  dailyOutreachCap: number;
  mailDomainCooldownDays: number;
  mailActiveHoursStart: number | null;
  mailActiveHoursEnd: number | null;
  mailTone: OutreachTone;
  mailSignature: string;
  mailIncludePhone: boolean;
  mailIncludeLinkedIn: boolean;
  mailEligibleContactTypes: ContactType[];
  mailFollowUpEnabled: boolean;
  mailFollowUpWaitDays: number;
}

export function resolveMailPreferences(
  prefs?: Partial<ProfilePreferences> | null,
): ResolvedMailPreferences {
  const capRaw = prefs?.dailyOutreachCap ?? 10;
  return {
    mailSendMode: prefs?.mailSendMode ?? 'draft',
    dailyOutreachCap: Math.max(0, Math.min(MAX_DAILY_OUTREACH_SEND_CAP, capRaw)),
    mailDomainCooldownDays: prefs?.mailDomainCooldownDays ?? 7,
    mailActiveHoursStart: prefs?.mailActiveHoursStart ?? null,
    mailActiveHoursEnd: prefs?.mailActiveHoursEnd ?? null,
    mailTone: prefs?.mailTone ?? 'concise',
    mailSignature: prefs?.mailSignature ?? '',
    mailIncludePhone: prefs?.mailIncludePhone ?? false,
    mailIncludeLinkedIn: prefs?.mailIncludeLinkedIn ?? true,
    mailEligibleContactTypes:
      prefs?.mailEligibleContactTypes && prefs.mailEligibleContactTypes.length > 0
        ? prefs.mailEligibleContactTypes
        : ['application_inbox', 'named_recruiter'],
    mailFollowUpEnabled: prefs?.mailFollowUpEnabled ?? true,
    mailFollowUpWaitDays: prefs?.mailFollowUpWaitDays ?? 7,
  };
}

// Runs, Audit, SSE, Health
export const runRecordSchema = z.object({
  id: z.string(),
  trigger: runTriggerSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: runStatusSchema,
  stats: z.record(z.string(), z.unknown()),
});
export type RunRecord = z.infer<typeof runRecordSchema>;

export const auditLogEntrySchema = z.object({
  id: z.string(),
  ts: z.string(),
  runId: z.string().nullable(),
  actor: auditActorSchema,
  action: z.string(),
  target: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;

export const sseEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('run.started'),
    ts: z.string(),
    runId: z.string(),
    trigger: runTriggerSchema,
  }),
  z.object({
    type: z.literal('run.log'),
    ts: z.string(),
    runId: z.string().nullable(),
    level: z.enum(['info', 'warn', 'error']),
    stage: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal('run.finished'),
    ts: z.string(),
    runId: z.string(),
    status: runStatusSchema,
    stats: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal('approval.requested'),
    ts: z.string(),
    approvalId: z.string(),
    jobId: z.string(),
  }),
  z.object({
    type: z.literal('approval.decided'),
    ts: z.string(),
    approvalId: z.string(),
    status: approvalStatusSchema,
  }),
  z.object({
    type: z.literal('job.updated'),
    ts: z.string(),
    jobId: z.string(),
    status: jobStatusSchema,
  }),
  z.object({
    type: z.literal('document.updated'),
    ts: z.string(),
    jobId: z.string(),
    documentId: z.string().nullable(),
    status: documentGenerationStatusSchema,
    validationStatus: validationStatusSchema.optional(),
    errorMessage: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('application.updated'),
    ts: z.string(),
    applicationId: z.string(),
    jobId: z.string(),
    status: applicationStatusSchema,
  }),
  z.object({
    type: z.literal('outreach.updated'),
    ts: z.string(),
    outreachId: z.string(),
    jobId: z.string(),
    status: outreachStatusSchema,
  }),
  z.object({
    type: z.literal('mail.synced'),
    ts: z.string(),
    syncedCount: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('provider.alert'),
    ts: z.string(),
    providerId: z.string(),
    message: z.string(),
    category: llmErrorCategorySchema.optional(),
    cooldownUntil: z.string().nullable().optional(),
    fixHint: z.string().optional(),
  }),
]);
export type SSEEvent = z.infer<typeof sseEventSchema>;

// Agent API & Task / Notification Types
export const agentTokenScopeSchema = z.enum(AGENT_TOKEN_SCOPES);
export type AgentTokenScope = z.infer<typeof agentTokenScopeSchema>;

export const agentTaskKindSchema = z.enum(AGENT_TASK_KINDS);
export type AgentTaskKind = z.infer<typeof agentTaskKindSchema>;

export const agentTaskStatusSchema = z.enum(AGENT_TASK_STATUSES);
export type AgentTaskStatus = z.infer<typeof agentTaskStatusSchema>;

export const agentNotificationTypeSchema = z.enum(AGENT_NOTIFICATION_TYPES);
export type AgentNotificationType = z.infer<typeof agentNotificationTypeSchema>;

export interface AgentServiceTokenRecord {
  id: string;
  label: string;
  scopes: AgentTokenScope[];
  allowedIps: string[];
  revokedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export const agentTaskBudgetSchema = z.object({
  maxSteps: z.number().int().min(1).max(200).optional(),
  maxToolCalls: z.number().int().min(1).max(500).optional(),
  maxTokens: z.number().int().min(1000).optional(),
  maxWallMs: z.number().int().min(1000).optional(),
});
export type AgentTaskBudget = z.infer<typeof agentTaskBudgetSchema>;

export const agentTaskUsageSchema = z.object({
  toolCalls: z.number().int().min(0).default(0),
  tokens: z.number().int().min(0).default(0),
  wallMs: z.number().int().min(0).default(0),
  resumes: z.number().int().min(0).default(0),
});
export type AgentTaskUsage = z.infer<typeof agentTaskUsageSchema>;

export interface AgentTaskRecord {
  id: string;
  kind: AgentTaskKind;
  status: AgentTaskStatus;
  runId: string | null;
  jobId: string | null;
  idempotencyKey: string | null;
  goalText: string | null;
  conversationKey: string | null;
  stepIndex: number;
  cursor: Record<string, unknown> | null;
  blockedReason: string | null;
  checkpointedAt: string | null;
  budget: AgentTaskBudget | null;
  usage: AgentTaskUsage | null;
  progress: Record<string, unknown>;
  resultSummary: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface AgentNotificationRecord {
  id: string;
  eventType: AgentNotificationType;
  dedupeKey: string;
  verbatimText: string;
  metadata: Record<string, unknown>;
  status: 'pending' | 'delivered' | 'rate_limited' | 'expired';
  attempts: number;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export const connectionTypeSchema = z.enum(CONNECTION_TYPES);
export type ConnectionType = z.infer<typeof connectionTypeSchema>;

export const connectionStatusSchema = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

export interface AccountConnectionRecord {
  provider: string;
  connectionType: ConnectionType;
  status: ConnectionStatus;
  accountLabel: string | null;
  scopes: string[];
  pendingAuthUrl: string | null;
  pendingTaskIds: string[];
  lastCheckedAt: string | null;
  lastError: string | null;
  expiresAt: string | null;
  metadata: Record<string, unknown>;
  updatedAt: string;
}

export const agentMemoryKindSchema = z.enum(AGENT_MEMORY_KINDS);
export type AgentMemoryKind = z.infer<typeof agentMemoryKindSchema>;

export const agentMemoryInputSchema = z.object({
  kind: agentMemoryKindSchema,
  memoryKey: z.string().min(1).max(120),
  summary: z.string().min(1).max(1200),
  source: z.enum(['user', 'agent_observed', 'untrusted_external']).default('user'),
  untrusted: z.boolean().default(false),
});

export type ScheduledTaskKind = (typeof SCHEDULED_TASK_KINDS)[number];

export interface ScheduledAgentTaskRecord {
  id: string;
  name: string;
  kind: ScheduledTaskKind;
  prompt: string;
  cron: string | null;
  tz: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  enabled: boolean;
  oneShot: boolean;
  quietStartHour: number | null;
  quietEndHour: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentMemoryRecord {
  id: string;
  kind: AgentMemoryKind;
  memoryKey: string;
  summary: string;
  source: 'user' | 'agent_observed' | 'untrusted_external';
  untrusted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TakeoverSessionRecord {
  id: string;
  provider: string;
  taskId: string | null;
  jobId: string | null;
  reason: (typeof TAKEOVER_REASONS)[number];
  targetUrl: string;
  status: (typeof TAKEOVER_STATUSES)[number];
  detail: string;
  screenshotPath: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export const compactJobSummarySchema = z.object({
  shortRef: z.string(),
  id: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remote: z.boolean(),
  source: z.string(),
  postedAt: z.string().nullable(),
  score: z.number().nullable(),
  status: jobStatusSchema,
});
export type CompactJobSummary = z.infer<typeof compactJobSummarySchema>;

export const credentialAuthTypeSchema = z.enum(CREDENTIAL_AUTH_TYPES);
export type CredentialAuthType = z.infer<typeof credentialAuthTypeSchema>;

export const credentialLoginOutcomeSchema = z.enum(CREDENTIAL_LOGIN_OUTCOMES);
export type CredentialLoginOutcome = z.infer<typeof credentialLoginOutcomeSchema>;

export const googleSessionPolicySchema = z.enum(GOOGLE_SESSION_POLICIES);
export type GoogleSessionPolicy = z.infer<typeof googleSessionPolicySchema>;

export const googleAccountInputSchema = z.object({
  email: z.string().trim().email().max(240),
  password: z.string().min(1).max(500).optional(),
});
export type GoogleAccountInput = z.infer<typeof googleAccountInputSchema>;

export interface GoogleAccountSummary {
  saved: boolean;
  emailMasked: string | null;
  hasPassword: boolean;
  lastUsedAt: string | null;
  lastLoginStatus: CredentialLoginOutcome | null;
  updatedAt: string | null;
}

export const siteCredentialInputSchema = z.object({
  siteKey: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
  label: z.string().trim().min(1).max(120),
  domain: z.string().trim().min(3).max(200),
  allowedDomains: z.array(z.string().trim().min(3).max(200)).max(12).default([]),
  loginUrl: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || /^https?:\/\/.+/i.test(v),
      'Login URL must start with http:// or https://',
    )
    .default(''),
  username: z.string().trim().min(1).max(240),
  password: z.string().min(1).max(500).optional(),
  authType: credentialAuthTypeSchema.default('password'),
});
export type SiteCredentialInput = z.infer<typeof siteCredentialInputSchema>;

export interface SiteCredentialSummary {
  id: string;
  userId: string;
  siteKey: string;
  label: string;
  domain: string;
  allowedDomains: string[];
  loginUrl: string;
  usernameMasked: string;
  hasPassword: boolean;
  authType: CredentialAuthType;
  hasActiveSession: boolean;
  sessionExpiresAt: string | null;
  lastUsedAt: string | null;
  lastLoginStatus: CredentialLoginOutcome | null;
  createdAt: string;
  updatedAt: string;
}

export interface SiteLoginResult {
  outcome: CredentialLoginOutcome;
  siteKey: string;
  domain: string;
  verificationKind?:
    | 'captcha'
    | 'otp'
    | 'mfa'
    | 'passkey'
    | 'google_approval'
    | 'consent_scope'
    | 'browser_blocked'
    | 'recovery'
    | 'login'
    | null;
  promptNumber?: string | null;
  requestedScopes?: string[];
  takeoverId?: string | null;
  sessionExpiresAt?: string | null;
  message: string;
}

export const permissionCapabilitySchema = z.enum(PERMISSION_CAPABILITIES);
export type PermissionCapability = z.infer<typeof permissionCapabilitySchema>;

export const permissionDecisionOutcomeSchema = z.enum(PERMISSION_DECISION_OUTCOMES);
export type PermissionDecisionOutcome = z.infer<typeof permissionDecisionOutcomeSchema>;

export const permissionRuleStatusSchema = z.enum(PERMISSION_RULE_STATUSES);
export type PermissionRuleStatus = z.infer<typeof permissionRuleStatusSchema>;

export const skipReasonTagSchema = z.enum(SKIP_REASON_TAGS);
export type SkipReasonTag = z.infer<typeof skipReasonTagSchema>;

export const permissionGrantSchema = z.object({
  mode: trustProfileSchema.default('guarded'),
  allowedCapabilities: z.array(permissionCapabilitySchema).default(['discovery', 'tailor']),
  allowedSites: z.array(z.string().trim().min(1)).default([]),
  dailyApplicationCap: z.number().int().min(1).max(50).default(20),
  expiresAt: z.string().nullable().default(null),
  paused: z.boolean().default(false),
  updatedAt: z.string().default(() => new Date().toISOString()),
  grantedByMessageId: z.string().nullable().default(null),
  lastReason: z.string().nullable().default(null),
});
export type PermissionGrant = z.infer<typeof permissionGrantSchema>;

export const permissionDecisionInputSchema = z.object({
  jobId: z.string().min(1).optional().nullable(),
  kind: z.string().min(1).default('application'),
  outcome: permissionDecisionOutcomeSchema,
  reasonTag: z.string().max(80).nullable().optional(),
  roleFamily: z.string().max(80).default('unknown'),
  seniority: z.string().max(40).default('unknown'),
  score: z.number().min(0).max(100).nullable().optional(),
  source: z.string().max(80).default('unknown'),
  remote: z.boolean().default(false),
  companyType: z.string().max(80).default('unknown'),
});
export type PermissionDecisionInput = z.input<typeof permissionDecisionInputSchema>;

export interface PermissionDecisionRecord {
  id: string;
  jobId: string | null;
  kind: string;
  outcome: PermissionDecisionOutcome;
  reasonTag: string | null;
  roleFamily: string;
  seniority: string;
  score: number | null;
  source: string;
  remote: boolean;
  companyType: string;
  createdAt: string;
}

export interface AutomationRuleRecord {
  id: string;
  name: string;
  description: string;
  roleFamily: string;
  seniority: string | null;
  minScore: number;
  remoteOnly: boolean;
  source: string | null;
  status: PermissionRuleStatus;
  evidenceCount: number;
  sampleJobIds: string[];
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
}

/**
 * Formats an active PermissionGrant into a concise plain-text label for iMessage and UI.
 */
export function formatPermissionModeLabel(
  grant: Pick<
    PermissionGrant,
    'mode' | 'paused' | 'allowedSites' | 'allowedCapabilities' | 'dailyApplicationCap' | 'expiresAt'
  >,
  nowMs = Date.now(),
): string {
  if (grant.paused) {
    return 'paused (all automatic actions halted)';
  }
  if (
    grant.expiresAt &&
    Number.isFinite(Date.parse(grant.expiresAt)) &&
    Date.parse(grant.expiresAt) <= nowMs
  ) {
    return 'asking before every application (timed grant expired)';
  }
  if (grant.mode === 'guarded') {
    return 'asking before every application';
  }
  const siteScope =
    grant.allowedSites.length > 0 ? `on ${grant.allowedSites.join(', ')}` : 'on all enabled sites';
  const emailAllowed = grant.allowedCapabilities.includes('send_application_inbox');
  const expSuffix = grant.expiresAt
    ? `, ends ${new Date(grant.expiresAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
    : '';
  const modeName = grant.mode === 'full_auto_test' ? 'full auto' : 'balanced auto-apply';
  return `${modeName} ${siteScope} (cap ${grant.dailyApplicationCap}/day${emailAllowed ? ', email allowed' : ''}${expSuffix})`;
}

// Conversational Apply & Approval Flow (Phase 2)
export const PROPOSAL_STATUSES = ['open', 'approved', 'cancelled', 'executed', 'expired'] as const;
export const proposalStatusSchema = z.enum(PROPOSAL_STATUSES);
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

export const PROPOSAL_ACTION_KINDS = [
  'apply',
  'tailor',
  'send_email',
  'send_followup',
  'create_account',
  'update_fact',
  'update_resume',
  'settings_change',
  'standing_instruction',
  'delete_record',
] as const;
export const proposalActionKindSchema = z.enum(PROPOSAL_ACTION_KINDS);
export type ProposalActionKind = z.infer<typeof proposalActionKindSchema>;

export const CONVERSATION_INTENTS = [
  'approve',
  'modify',
  'skip',
  'reject',
  'question',
  'details',
  'settings_change',
  'standing_instruction',
  'status',
  'pause_stop',
  'small_talk',
] as const;
export const conversationIntentSchema = z.enum(CONVERSATION_INTENTS);
export type ConversationIntent = z.infer<typeof conversationIntentSchema>;

export const proposalSchema = z.object({
  id: z.string(),
  threadKey: z.string(),
  approvalId: z.string().nullable(),
  actionKind: proposalActionKindSchema,
  jobIds: z.array(z.string()),
  resumeId: z.string().nullable(),
  answers: z.record(z.string()),
  payload: z.record(z.unknown()),
  summary: z.string(),
  shownInMessageId: z.string().nullable(),
  shownAt: z.string().nullable(),
  status: proposalStatusSchema,
  expiresAt: z.string(),
  evidenceMessageId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Proposal = z.infer<typeof proposalSchema>;

export const shownListItemSchema = z.object({
  number: z.number().int().positive(),
  jobId: z.string(),
  title: z.string(),
  company: z.string(),
  proposalId: z.string().nullable().optional(),
});
export type ShownListItem = z.infer<typeof shownListItemSchema>;

export const conversationMessageSchema = z.object({
  id: z.string(),
  threadKey: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  topic: z.string().nullable(),
  proposalIds: z.array(z.string()),
  externalMessageId: z.string().nullable(),
  createdAt: z.string(),
});
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;

export const conversationStateSchema = z.object({
  threadKey: z.string(),
  activeJobIds: z.array(z.string()),
  activeProposalIds: z.array(z.string()),
  lastAssistantTopic: z.string().nullable(),
  lastAssistantMessageId: z.string().nullable(),
  lastShownItems: z.array(shownListItemSchema),
  updatedAt: z.string(),
});
export type ConversationState = z.infer<typeof conversationStateSchema>;

export const classifiedIntentItemSchema = z.object({
  intent: conversationIntentSchema,
  confidence: z.number().min(0).max(1).default(0.8),
  references: z.array(z.string()).default([]),
  isBareAffirmative: z.boolean().default(false),
  reason: z.string().nullable().optional(),
  modifyHint: z.string().nullable().optional(),
  resumeHint: z.string().nullable().optional(),
  questionText: z.string().nullable().optional(),
});
export type ClassifiedIntentItem = z.infer<typeof classifiedIntentItemSchema>;

export const intentClassificationSchema = z.object({
  intents: z.array(classifiedIntentItemSchema).min(1),
  source: z.enum(['llm', 'fallback']),
});
export type IntentClassification = z.infer<typeof intentClassificationSchema>;

export const referenceResolutionSchema = z.object({
  status: z.enum(['resolved', 'clarify', 'none', 'not_approval']),
  proposalIds: z.array(z.string()).default([]),
  jobIds: z.array(z.string()).default([]),
  clarifyingQuestion: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
});
export type ReferenceResolution = z.infer<typeof referenceResolutionSchema>;

export const inboundEvidenceMessageSchema = z.object({
  id: z.string(),
  threadKey: z.string(),
  sender: z.string(),
  channel: z.string(),
  text: z.string(),
  webhookVerified: z.boolean(),
  allowlistedSender: z.boolean(),
  sourceKind: z.enum(['webhook', 'tool', 'web', 'email']),
  receivedAt: z.string(),
  consumedAt: z.string().nullable(),
  consumedForProposalId: z.string().nullable(),
  consumedForAction: z.string().nullable(),
});
export type InboundEvidenceMessage = z.infer<typeof inboundEvidenceMessageSchema>;

// Phase 7: Standing Instructions (Mandatory Two-Message Rule + Hard Caps)
export const STANDING_ACTION_SCOPES = ['auto_apply', 'auto_followup', 'auto_prepare'] as const;
export const standingActionScopeSchema = z.enum(STANDING_ACTION_SCOPES);
export type StandingActionScope = z.infer<typeof standingActionScopeSchema>;

export const STANDING_STATUSES = ['pending_confirmation', 'active', 'revoked', 'expired'] as const;
export const standingStatusSchema = z.enum(STANDING_STATUSES);
export type StandingStatus = z.infer<typeof standingStatusSchema>;

export const STANDING_HARD_CAPS = {
  maxDailyCap: 20,
  minAutoApplyScore: 70,
  maxDurationDays: 30,
  defaultDailyCap: 10,
  defaultAutoApplyScore: 85,
} as const;

export const standingInstructionSchema = z.object({
  id: z.string(),
  threadKey: z.string(),
  label: z.string(),
  actionScope: standingActionScopeSchema,
  minScore: z.number().int().min(0).max(100),
  roleFamilies: z.array(z.string()).default([]),
  allowedSites: z.array(z.string()).default([]),
  dailyCap: z.number().int().min(1).max(STANDING_HARD_CAPS.maxDailyCap),
  durationDays: z.number().int().min(1).max(STANDING_HARD_CAPS.maxDurationDays).nullable(),
  expiresAt: z.string().nullable(),
  readBackText: z.string(),
  status: standingStatusSchema,
  proposalMessageId: z.string().nullable(),
  confirmMessageId: z.string().nullable(),
  createdAt: z.string(),
  confirmedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  revokedBy: z.string().nullable(),
});
export type StandingInstruction = z.infer<typeof standingInstructionSchema>;
