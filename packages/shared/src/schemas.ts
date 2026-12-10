import { z } from 'zod';
import {
  APPLICATION_MODES,
  APPLICATION_STATUSES,
  APPROVAL_STATUSES,
  AUDIT_ACTORS,
  EMAIL_CLASSIFICATIONS,
  FACT_KINDS,
  JOB_STATUSES,
  MATCH_DECISION_BANDS,
  OUTREACH_STATUSES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  SENIORITY_LEVELS,
  VALIDATION_STATUSES,
} from './constants.js';
import { EMPLOYMENT_TYPES } from './constants.js';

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

export const outreachStatusSchema = z.enum(OUTREACH_STATUSES);
export type OutreachStatus = z.infer<typeof outreachStatusSchema>;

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
  scoreThreshold: z.number().int().min(0).max(100).default(75),
  reviewThreshold: z.number().int().min(0).max(100).default(55),
  borderlineBand: z.number().int().min(0).max(25).default(8),
  dailyApplicationCap: z.number().int().min(1).max(100).default(10),
  dailyOutreachCap: z.number().int().min(0).max(50).default(5),
  scheduleCron: z.string().default('interval:45m'),
  approvalExpiryHours: z.number().int().min(1).max(168).default(48),
  liveMode: z.boolean().default(false),
  autoApplyEnabled: z.boolean().default(false),
  autoApplyMinScore: z.number().int().min(50).max(100).default(85),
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

export const factInputSchema = z.object({
  kind: factKindSchema,
  text: z.string().min(1).max(4000),
  structured: z.record(z.string(), z.unknown()).default({}),
  sourceResumeId: z.string().nullable().optional(),
});
export type FactInput = z.infer<typeof factInputSchema>;

export const profileFactSchema = factInputSchema.extend({
  id: z.string(),
  createdAt: z.string(),
});
export type ProfileFact = z.infer<typeof profileFactSchema>;

// Jobs & Scoring
export const jobRequirementsSchema = z.object({
  minYears: z.number().min(0).max(40).nullable().default(null),
  maxYears: z.number().min(0).max(40).nullable().default(null),
  seniority: z.enum(SENIORITY_LEVELS).default('unknown'),
  employmentType: z.enum(EMPLOYMENT_TYPES).default('unknown'),
  roleFamily: z.string().default('unknown'),
  mustHaveSkills: z.array(z.string()).default([]),
  niceToHaveSkills: z.array(z.string()).default([]),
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
});
export type RubricSubScores = z.infer<typeof rubricSubScoresSchema>;

export const jobMatchFeedbackSchema = z.object({
  label: z.enum(['good_match', 'wrong_match']),
  reason: z.string().max(500).default(''),
  updatedAt: z.string(),
});
export type JobMatchFeedback = z.infer<typeof jobMatchFeedbackSchema>;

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
  fetchedAt: z.string(),
  dedupeHash: z.string(),
  status: jobStatusSchema,
  searchQuery: z.string().nullable().default(null),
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
  band: z.enum(MATCH_DECISION_BANDS).optional(),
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

export const tailoredDocumentSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  resumeId: z.string(),
  resumePdfPath: z.string().nullable(),
  coverLetterPdfPath: z.string().nullable(),
  content: tailoredContentSchema,
  factIds: z.array(z.string()),
  validationStatus: validationStatusSchema,
  createdAt: z.string(),
});
export type TailoredDocument = z.infer<typeof tailoredDocumentSchema>;

// Approvals & Applications
export const approvalDecisionInputSchema = z.object({
  decision: z.enum(['approved', 'skipped']),
});
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionInputSchema>;

export const approvalSchema = z.object({
  id: z.string(),
  jobId: z.string(),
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
  mode: applicationModeSchema,
  status: applicationStatusSchema,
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
});
export type EmailTemplateInput = z.infer<typeof emailTemplateInputSchema>;

export const emailTemplateSchema = emailTemplateInputSchema.extend({
  id: z.string(),
  updatedAt: z.string(),
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export const outreachSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  toEmail: z.string().email(),
  templateId: z.string().nullable(),
  gmailDraftId: z.string().nullable(),
  status: outreachStatusSchema,
  createdAt: z.string(),
});
export type Outreach = z.infer<typeof outreachSchema>;

export const emailRecordSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  threadId: z.string().nullable(),
  fromAddr: z.string(),
  subject: z.string(),
  classification: emailClassificationSchema,
  applicationId: z.string().nullable(),
  receivedAt: z.string(),
});
export type EmailRecord = z.infer<typeof emailRecordSchema>;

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
    type: z.literal('application.updated'),
    ts: z.string(),
    applicationId: z.string(),
    jobId: z.string(),
    status: applicationStatusSchema,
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
