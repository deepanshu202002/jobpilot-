import { z } from 'zod';
import {
  APPLICATION_MODES,
  APPLICATION_STATUSES,
  APPROVAL_STATUSES,
  AUDIT_ACTORS,
  EMAIL_CLASSIFICATIONS,
  FACT_KINDS,
  JOB_STATUSES,
  OUTREACH_STATUSES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  VALIDATION_STATUSES,
} from './constants.js';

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
export const providerConfigInputSchema = z.object({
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
});
export type ProviderConfigInput = z.infer<typeof providerConfigInputSchema>;

export const providerConfigSchema = providerConfigInputSchema.omit({ apiKey: true }).extend({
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
  minSalary: z.number().int().nonnegative().nullable().default(null),
  salaryCurrency: z.string().default('USD'),
  dealBreakers: z.array(z.string()).default([]),
  workAuthorization: z.string().default(''),
  scoreThreshold: z.number().int().min(0).max(100).default(70),
  dailyApplicationCap: z.number().int().min(1).max(100).default(10),
  dailyOutreachCap: z.number().int().min(0).max(50).default(5),
  scheduleCron: z.string().default('0 * * * *'),
  approvalExpiryHours: z.number().int().min(1).max(168).default(48),
  liveMode: z.boolean().default(false),
  autoApplyEnabled: z.boolean().default(false),
  autoApplyMinScore: z.number().int().min(50).max(100).default(85),
  localOnlyMode: z.boolean().default(false),
  enabledSources: z.array(z.string()).default(['remotive', 'greenhouse', 'lever', 'ashby']),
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

export const parsedResumeSchema = z.object({
  fullName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  location: z.string().optional(),
  summary: z.string().optional(),
  skills: z.array(z.string()).default([]),
  experiences: z
    .array(
      z.object({
        company: z.string(),
        title: z.string(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        location: z.string().optional(),
        bullets: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  projects: z
    .array(
      z.object({
        name: z.string(),
        description: z.string().optional(),
        technologies: z.array(z.string()).default([]),
        bullets: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  education: z
    .array(
      z.object({
        institution: z.string(),
        degree: z.string().optional(),
        field: z.string().optional(),
        graduationDate: z.string().optional(),
      }),
    )
    .default([]),
  certifications: z.array(z.string()).default([]),
  achievements: z.array(z.string()).default([]),
  links: z.array(z.string()).default([]),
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
});
export type JobScore = z.infer<typeof jobScoreSchema>;

export const jobQuerySchema = z.object({
  status: jobStatusSchema.optional(),
  source: z.string().optional(),
  minScore: z.coerce.number().min(0).max(100).optional(),
  search: z.string().max(200).optional(),
  sortBy: z.enum(['postedAt', 'fetchedAt', 'score', 'company']).default('fetchedAt'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type JobQuery = z.infer<typeof jobQuerySchema>;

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
  }),
]);
export type SSEEvent = z.infer<typeof sseEventSchema>;
