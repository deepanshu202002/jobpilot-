import crypto from 'node:crypto';
import { z } from 'zod';

export const JOBPILOT_READ_TOOLS = [
  'get_digest_items',
  'hybrid_search',
  'search_jobs',
  'get_jobs',
  'get_job',
  'explain_job_match',
  'get_scraping_status',
  'get_task_status',
  'list_resumes',
  'get_resume',
  'get_company_context',
  'get_application_status',
  'generate_daily_report',
  'get_system_status',
] as const;

export const JOBPILOT_WRITE_TOOLS = [
  'start_job_scraping',
  'stop_scraping',
  'match_jobs_with_cv',
  'save_job',
  'skip_job',
  'update_search_filter',
  'tailor_documents',
  'prepare_application',
  'prepare_outreach_email',
  'track_application',
  'find_company_contact',
  'block_company',
  'stage_candidate_fact',
  'stage_settings_change',
  'stage_delete_record',
] as const;

export const JOBPILOT_GATED_TOOLS = [
  'submit_application',
  'send_email',
  'update_resume',
  'save_candidate_info',
  'update_live_settings',
  'delete_record',
] as const;

export const JOBPILOT_TOOL_NAMES = [
  ...JOBPILOT_READ_TOOLS,
  ...JOBPILOT_WRITE_TOOLS,
  ...JOBPILOT_GATED_TOOLS,
] as const;

export type JobPilotToolName = (typeof JOBPILOT_TOOL_NAMES)[number];

export interface JsonSchemaProperty {
  type: string;
  description?: string;
  enum?: readonly string[];
  items?: { type: string };
}

export interface JobPilotToolSpec {
  name: JobPilotToolName;
  label: string;
  description: string;
  scope: 'read' | 'write' | 'gated';
  timeoutMs: number;
  parameters: {
    type: 'object';
    properties: Record<string, JsonSchemaProperty>;
    required?: string[];
  };
  inputSchema: z.ZodTypeAny;
  buildRequest: (input: Record<string, unknown>) => {
    method: 'GET' | 'POST';
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  };
}

const DEFAULT_IDEMPOTENCY = () => `idem_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

const jobsQueryZod = z.object({
  search: z.string().optional(),
  status: z.string().optional(),
  remote: z.boolean().optional(),
  fresherOnly: z.boolean().optional(),
  minScore: z.number().min(0).max(100).optional(),
  postedAfterDays: z.number().int().min(1).max(365).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(25).optional(),
});

const jobsParamsSchema: JobPilotToolSpec['parameters'] = {
  type: 'object',
  properties: {
    search: { type: 'string', description: 'Role, company, or keyword query' },
    status: {
      type: 'string',
      description: 'Job status filter (new, scored, pending_approval, applied, etc.)',
    },
    remote: { type: 'boolean', description: 'Filter remote-only jobs' },
    fresherOnly: { type: 'boolean', description: 'Filter entry-level / 0-2 years jobs' },
    minScore: { type: 'number', description: 'Minimum match score (0-100)' },
    postedAfterDays: { type: 'number', description: 'Only jobs posted within the last N days' },
    page: { type: 'number', description: 'Page number (default 1)' },
    pageSize: { type: 'number', description: 'Items per page (max 25, default 10)' },
  },
};

function toQueryStrings(input: Record<string, unknown>): Record<string, string> {
  const q: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined && v !== null && v !== '') {
      q[k] = String(v);
    }
  }
  return q;
}

export const JOBPILOT_TOOL_SPECS: readonly JobPilotToolSpec[] = [
  {
    name: 'get_digest_items',
    label: 'Get Digest Items & Details Cards',
    description:
      'Read numbered items (1, 2, 3...) from the latest digest, filter by remote/role/company, show more pages (offset), view match explanations (view="why"), or render backend-grounded plain-text Details cards (view="cards", max 3 per reply unless allowMore=true).',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        itemNumbers: {
          type: 'string',
          description: 'Comma-separated item numbers like "1,2" or "3"',
        },
        onlyRemote: { type: 'boolean', description: 'Filter remote jobs only' },
        role: { type: 'string', description: 'Filter by role title or family (e.g. AI Engineer)' },
        company: { type: 'string', description: 'Filter by company name' },
        offset: { type: 'number', description: 'Pagination offset (e.g. 5 for "show more")' },
        limit: { type: 'number', description: 'Max items (default 5, max 10)' },
        view: {
          type: 'string',
          enum: ['list', 'cards', 'why'],
          description:
            'list for compact picks, cards for full Details cards, why for match explanation',
        },
        allowMore: {
          type: 'boolean',
          description: 'Set true only if user explicitly asked for >3 Details cards',
        },
      },
    },
    inputSchema: z.object({
      itemNumbers: z.union([z.string(), z.array(z.number())]).optional(),
      onlyRemote: z.boolean().optional(),
      role: z.string().optional(),
      company: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(10).optional(),
      view: z.enum(['list', 'cards', 'why']).optional(),
      allowMore: z.boolean().optional(),
    }),
    buildRequest: (input) => {
      const q = { ...input };
      if (Array.isArray(q.itemNumbers)) {
        q.itemNumbers = q.itemNumbers.join(',');
      }
      return {
        method: 'GET',
        path: '/api/agent/digest/items',
        query: toQueryStrings(q),
      };
    },
  },
  {
    name: 'hybrid_search',
    label: 'Hybrid JobPilot + Web Search',
    description:
      'Answer questions needing both stored JobPilot data (jobs, company notes, profile) and live web info (company reputation, current hiring, salary ranges, trends). Separates "From your jobs data" and "From the web" with source URLs.',
    scope: 'read',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Non-PII question to research' },
        scope: {
          type: 'string',
          enum: ['auto', 'internal', 'company', 'role', 'market'],
          description: 'Search focus',
        },
        company: { type: 'string', description: 'Optional company name' },
        itemNumber: { type: 'number', description: 'Optional item number from latest digest' },
        jobRef: { type: 'string', description: 'Optional job shortRef' },
      },
      required: ['question'],
    },
    inputSchema: z.object({
      question: z.string().min(2).max(500),
      scope: z.enum(['auto', 'internal', 'company', 'role', 'market']).optional(),
      company: z.string().max(120).optional(),
      itemNumber: z.number().int().positive().optional(),
      jobRef: z.string().optional(),
    }),
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/hybrid-search',
      query: toQueryStrings(input),
    }),
  },
  {
    name: 'search_jobs',
    label: 'Search Jobs',
    description:
      'Search and filter discovered jobs in JobPilot. Returns compact job summaries with shortRef.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: jobsParamsSchema,
    inputSchema: jobsQueryZod,
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/jobs',
      query: toQueryStrings(input),
    }),
  },
  {
    name: 'get_jobs',
    label: 'Get Jobs',
    description:
      'List jobs by status, score, or recency with pagination. Returns compact summaries with shortRef.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: jobsParamsSchema,
    inputSchema: jobsQueryZod,
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/jobs',
      query: toQueryStrings(input),
    }),
  },
  {
    name: 'get_job',
    label: 'Get Job Detail',
    description:
      'Fetch details and wrapped job description for a single job by shortRef (J-xxxxxxxx) or full ID.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Job shortRef (e.g. J-1a2b3c4d) or job UUID' },
      },
      required: ['ref'],
    },
    inputSchema: z.object({ ref: z.string().min(4) }),
    buildRequest: (input) => ({
      method: 'GET',
      path: `/api/agent/jobs/${encodeURIComponent(String(input.ref))}`,
    }),
  },
  {
    name: 'explain_job_match',
    label: 'Explain Job Match',
    description:
      'Get requirement-by-requirement match evidence, sub-scores, hard gates, and missing skills for a job.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: { ref: { type: 'string', description: 'Job shortRef or UUID' } },
      required: ['ref'],
    },
    inputSchema: z.object({ ref: z.string().min(4) }),
    buildRequest: (input) => ({
      method: 'GET',
      path: `/api/agent/jobs/${encodeURIComponent(String(input.ref))}/explain`,
    }),
  },
  {
    name: 'get_scraping_status',
    label: 'Get Scraping Status',
    description:
      'Check active scraping run lock, recent runs, and whether any portal needs desktop browser login.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'GET', path: '/api/agent/scraping/status' }),
  },
  {
    name: 'get_task_status',
    label: 'Get Task Status',
    description: 'Poll an async background scraping or matching task by taskId.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Task ID returned by start_job_scraping or match_jobs_with_cv',
        },
      },
      required: ['taskId'],
    },
    inputSchema: z.object({ taskId: z.string().min(3) }),
    buildRequest: (input) => ({
      method: 'GET',
      path: `/api/agent/tasks/${encodeURIComponent(String(input.taskId))}`,
    }),
  },
  {
    name: 'list_resumes',
    label: 'List Resumes',
    description: 'List uploaded resume variants with IDs, role tags, and skill counts.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'GET', path: '/api/agent/resumes' }),
  },
  {
    name: 'get_resume',
    label: 'Get Resume',
    description: 'Read structured metadata and parsed skills for a resume by ID.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Resume ID' } },
      required: ['id'],
    },
    inputSchema: z.object({ id: z.string().min(1) }),
    buildRequest: (input) => ({
      method: 'GET',
      path: `/api/agent/resumes/${encodeURIComponent(String(input.id))}`,
    }),
  },
  {
    name: 'get_company_context',
    label: 'Get Company Context',
    description:
      'Read sourced company facts and discovered hiring contacts for a company name or job shortRef.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: { ref: { type: 'string', description: 'Company name or job shortRef' } },
      required: ['ref'],
    },
    inputSchema: z.object({ ref: z.string().min(1) }),
    buildRequest: (input) => ({
      method: 'GET',
      path: `/api/agent/companies/${encodeURIComponent(String(input.ref))}`,
    }),
  },
  {
    name: 'get_application_status',
    label: 'Get Application Status',
    description:
      'List recent job applications and their statuses (filled, submitted, blocked, failed).',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max applications to return (default 10)' },
      },
    },
    inputSchema: z.object({ limit: z.number().int().min(1).max(25).optional() }),
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/applications',
      query: toQueryStrings(input),
    }),
  },
  {
    name: 'generate_daily_report',
    label: 'Generate Daily Report',
    description:
      'Get today’s concise summary of replies, bounces, pending approvals, and applications.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'GET', path: '/api/agent/reports/daily' }),
  },
  {
    name: 'get_system_status',
    label: 'Get System Status',
    description:
      'Check JobPilot DB health, active run lock, pending approvals, and enabled providers.',
    scope: 'read',
    timeoutMs: 10_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'GET', path: '/api/agent/status' }),
  },
  {
    name: 'start_job_scraping',
    label: 'Start Job Scraping',
    description:
      'Start background job discovery run (returns taskId immediately). Poll get_task_status before claiming done.',
    scope: 'write',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        keywords: { type: 'array', items: { type: 'string' }, description: 'Search role keywords' },
        sources: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional portal IDs (e.g. greenhouse, linkedin, naukri)',
        },
        maxAgeDays: { type: 'number', description: 'Recency window in days' },
        idempotencyKey: { type: 'string', description: 'Unique idempotency key' },
      },
    },
    inputSchema: z.object({
      keywords: z.array(z.string()).optional(),
      sources: z.array(z.string()).optional(),
      maxAgeDays: z.number().int().min(1).max(90).optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/scraping/start',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'stop_scraping',
    label: 'Stop Scraping',
    description: 'Stop any currently active scraping run cleanly.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'POST', path: '/api/agent/scraping/stop', body: {} }),
  },
  {
    name: 'match_jobs_with_cv',
    label: 'Match Jobs With CV',
    description:
      'Run two-stage retrieval + strict hard-gate rubric scoring in background. Returns taskId.',
    scope: 'write',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max jobs to score (default 20)' },
        query: { type: 'string', description: 'Optional role focus' },
        idempotencyKey: { type: 'string', description: 'Unique idempotency key' },
      },
    },
    inputSchema: z.object({
      limit: z.number().int().min(1).max(50).optional(),
      query: z.string().optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/matching/run',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'save_job',
    label: 'Save Job',
    description: 'Bookmark/save a job by shortRef or UUID.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Job shortRef or UUID' },
        idempotencyKey: { type: 'string', description: 'Unique idempotency key' },
      },
      required: ['ref'],
    },
    inputSchema: z.object({ ref: z.string().min(4), idempotencyKey: z.string().min(4).optional() }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/jobs/${encodeURIComponent(String(input.ref))}/save`,
      body: { idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'skip_job',
    label: 'Skip or Undo Skip Job',
    description: 'Skip a digest item number ("4") or jobRef (or pass undo=true to restore it).',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Digest item number like "4" or job shortRef' },
        undo: { type: 'boolean', description: 'Set true to restore a previously skipped job' },
      },
      required: ['ref'],
    },
    inputSchema: z.object({
      ref: z.union([z.string().min(1), z.number().int().positive()]),
      undo: z.boolean().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/jobs/${encodeURIComponent(String(input.ref))}/skip`,
      body: { undo: Boolean(input.undo) },
    }),
  },
  {
    name: 'update_search_filter',
    label: 'Update or Undo Search Filter',
    description:
      'Update low-risk search filters (remotePreference, locations, maxJobAgeDays) with read-back, or pass undo=true to revert.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        remotePreference: { type: 'string', enum: ['any', 'remote_only', 'hybrid', 'onsite'] },
        locations: { type: 'array', items: { type: 'string' } },
        maxJobAgeDays: { type: 'number' },
        undo: { type: 'boolean' },
      },
    },
    inputSchema: z.object({
      remotePreference: z.enum(['any', 'remote_only', 'hybrid', 'onsite']).optional(),
      locations: z.array(z.string()).optional(),
      maxJobAgeDays: z.number().int().min(1).max(365).nullable().optional(),
      undo: z.boolean().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/preferences/filter',
      body: input,
    }),
  },
  {
    name: 'tailor_documents',
    label: 'Prepare Resume Tailoring (Confirmation)',
    description:
      'Queue tailored resume generation for specific digest itemNumbers (e.g. [1, 2]) and send a short YES confirmation code to the user.',
    scope: 'write',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        itemNumbers: {
          type: 'array',
          items: { type: 'number' },
          description: 'Digest numbers like [1, 2]',
        },
        jobRef: { type: 'string', description: 'Optional job shortRef' },
      },
    },
    inputSchema: z.object({
      itemNumbers: z.array(z.number().int().positive()).max(5).optional(),
      jobRef: z.string().min(1).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/tailor/prepare',
      body: input,
    }),
  },
  {
    name: 'prepare_application',
    label: 'Prepare Application',
    description:
      'Tailor CV with fact validator for itemNumber (e.g. 1 from latest digest) or jobRef and send a short YES 4-digit confirmation prompt directly to the user.',
    scope: 'write',
    timeoutMs: 30_000,
    parameters: {
      type: 'object',
      properties: {
        itemNumber: { type: 'number', description: 'Item number from the latest digest (e.g. 1)' },
        jobRef: { type: 'string', description: 'Optional job shortRef or UUID' },
        resumeId: { type: 'string', description: 'Optional resume ID' },
        idempotencyKey: { type: 'string', description: 'Unique idempotency key' },
      },
    },
    inputSchema: z
      .object({
        itemNumber: z.number().int().positive().optional(),
        jobRef: z.string().min(1).optional(),
        resumeId: z.string().optional(),
        idempotencyKey: z.string().min(4).optional(),
      })
      .refine((v) => v.itemNumber !== undefined || Boolean(v.jobRef), {
        message: 'Provide itemNumber or jobRef',
      }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/applications/prepare',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'prepare_outreach_email',
    label: 'Prepare Outreach Email',
    description:
      'Draft a fact-grounded outreach email for itemNumber or jobRef and send a short YES confirmation prompt directly to the user.',
    scope: 'write',
    timeoutMs: 30_000,
    parameters: {
      type: 'object',
      properties: {
        itemNumber: { type: 'number', description: 'Item number from the latest digest (e.g. 1)' },
        jobRef: { type: 'string', description: 'Optional job shortRef or UUID' },
        contactId: { type: 'string' },
        toEmail: { type: 'string' },
        tone: { type: 'string', enum: ['formal', 'friendly', 'concise'] },
        attachResume: { type: 'boolean' },
        attachCoverLetter: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
    },
    inputSchema: z
      .object({
        itemNumber: z.number().int().positive().optional(),
        jobRef: z.string().min(1).optional(),
        contactId: z.string().optional(),
        toEmail: z.string().email().optional(),
        tone: z.enum(['formal', 'friendly', 'concise']).optional(),
        attachResume: z.boolean().optional(),
        attachCoverLetter: z.boolean().optional(),
        idempotencyKey: z.string().min(4).optional(),
      })
      .refine((v) => v.itemNumber !== undefined || Boolean(v.jobRef), {
        message: 'Provide itemNumber or jobRef',
      }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/outreach/prepare',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'track_application',
    label: 'Track Application',
    description: 'Update application tracking status/note.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        applicationId: { type: 'string' },
        status: { type: 'string', enum: ['filled', 'submitted', 'failed', 'blocked'] },
        note: { type: 'string' },
      },
      required: ['applicationId', 'status'],
    },
    inputSchema: z.object({
      applicationId: z.string().min(1),
      status: z.enum(['filled', 'submitted', 'failed', 'blocked']),
      note: z.string().max(500).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/applications/${encodeURIComponent(String(input.applicationId))}/track`,
      body: { status: input.status, note: input.note },
    }),
  },
  {
    name: 'find_company_contact',
    label: 'Find Company Contact',
    description:
      'Discover published hiring contacts for a job from official postings or careers pages.',
    scope: 'write',
    timeoutMs: 20_000,
    parameters: {
      type: 'object',
      properties: {
        jobRef: { type: 'string' },
        forceRefresh: { type: 'boolean' },
      },
      required: ['jobRef'],
    },
    inputSchema: z.object({ jobRef: z.string().min(4), forceRefresh: z.boolean().optional() }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/contacts/discover',
      body: input,
    }),
  },
  {
    name: 'block_company',
    label: 'Block Company',
    description: 'Exclude a company from future matches and skip pending jobs for it.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: { company: { type: 'string' } },
      required: ['company'],
    },
    inputSchema: z.object({ company: z.string().min(1) }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/companies/${encodeURIComponent(String(input.company))}/block`,
      body: {},
    }),
  },
  {
    name: 'stage_candidate_fact',
    label: 'Stage Candidate Fact',
    description:
      'Stage a candidate fact or resume roleTag update for explicit user confirmation (sends single-use code to user).',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['skill', 'experience', 'project', 'education', 'preference', 'metric', 'answer'],
        },
        text: { type: 'string' },
        resumeId: { type: 'string' },
        roleTag: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['kind', 'text'],
    },
    inputSchema: z.object({
      kind: z.enum([
        'skill',
        'experience',
        'project',
        'education',
        'preference',
        'metric',
        'answer',
      ]),
      text: z.string().min(1).max(2000),
      resumeId: z.string().optional(),
      roleTag: z.string().optional(),
      label: z.string().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/facts/stage',
      body: {
        kind: input.kind,
        text: input.text,
        channel: 'imessage',
        ...(input.resumeId
          ? {
              resumeUpdate: {
                resumeId: input.resumeId,
                roleTag: input.roleTag,
                label: input.label,
              },
            }
          : {}),
      },
    }),
  },
  {
    name: 'stage_settings_change',
    label: 'Stage Settings Change',
    description:
      'Stage sensitive settings changes (live mode, auto-apply, LinkedIn/Naukri opt-in) for user confirmation.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        dryRunDefault: { type: 'boolean' },
        autoApplyEnabled: { type: 'boolean' },
        linkedinEnabled: { type: 'boolean' },
        naukriEnabled: { type: 'boolean' },
      },
    },
    inputSchema: z.object({
      dryRunDefault: z.boolean().optional(),
      autoApplyEnabled: z.boolean().optional(),
      linkedinEnabled: z.boolean().optional(),
      naukriEnabled: z.boolean().optional(),
    }),
    buildRequest: (input) => ({ method: 'POST', path: '/api/agent/settings/stage', body: input }),
  },
  {
    name: 'stage_delete_record',
    label: 'Stage Deletion',
    description: 'Stage deletion of a resume, fact, or job for user confirmation.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        targetType: { type: 'string', enum: ['resume', 'fact', 'job'] },
        targetId: { type: 'string' },
      },
      required: ['targetType', 'targetId'],
    },
    inputSchema: z.object({
      targetType: z.enum(['resume', 'fact', 'job']),
      targetId: z.string().min(1),
    }),
    buildRequest: (input) => ({ method: 'POST', path: '/api/agent/delete/stage', body: input }),
  },
  {
    name: 'submit_application',
    label: 'Submit Application (Gated)',
    description:
      'Execute a prepared application ONLY with the user-supplied single-use confirmationCode (JP-...).',
    scope: 'gated',
    timeoutMs: 30_000,
    parameters: {
      type: 'object',
      properties: {
        jobRef: { type: 'string' },
        approvalId: { type: 'string' },
        confirmationCode: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['jobRef', 'confirmationCode'],
    },
    inputSchema: z.object({
      jobRef: z.string().min(4),
      approvalId: z.string().optional(),
      confirmationCode: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/submit-application',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'send_email',
    label: 'Send Email (Gated)',
    description:
      'Send a prepared outreach email ONLY with the user-supplied single-use confirmationCode (JP-...).',
    scope: 'gated',
    timeoutMs: 25_000,
    parameters: {
      type: 'object',
      properties: {
        outreachId: { type: 'string' },
        approvalId: { type: 'string' },
        confirmationCode: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['outreachId', 'confirmationCode'],
    },
    inputSchema: z.object({
      outreachId: z.string().min(1),
      approvalId: z.string().optional(),
      confirmationCode: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/send-email',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'save_candidate_info',
    label: 'Confirm Candidate Fact (Gated)',
    description:
      'Commit a staged candidate fact ONLY with the user-supplied single-use confirmationCode.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        approvalId: { type: 'string' },
        confirmationCode: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['confirmationCode'],
    },
    inputSchema: z.object({
      approvalId: z.string().optional(),
      confirmationCode: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/confirm-fact',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'update_resume',
    label: 'Confirm Resume Update (Gated)',
    description:
      'Commit a staged resume metadata update ONLY with the user-supplied single-use confirmationCode.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        approvalId: { type: 'string' },
        confirmationCode: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['confirmationCode'],
    },
    inputSchema: z.object({
      approvalId: z.string().optional(),
      confirmationCode: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/confirm-fact',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'update_live_settings',
    label: 'Confirm Settings Change (Gated)',
    description:
      'Commit staged live-mode/auto-apply/portal settings ONLY with the user-supplied single-use confirmationCode.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        approvalId: { type: 'string' },
        confirmationCode: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['confirmationCode'],
    },
    inputSchema: z.object({
      approvalId: z.string().optional(),
      confirmationCode: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/apply-settings',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'delete_record',
    label: 'Confirm Delete (Gated)',
    description:
      'Execute a staged deletion ONLY with the user-supplied single-use confirmationCode.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        approvalId: { type: 'string' },
        confirmationCode: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['confirmationCode'],
    },
    inputSchema: z.object({
      approvalId: z.string().optional(),
      confirmationCode: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/delete',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
];

export async function invokeJobPilotBackendTool(params: {
  spec: JobPilotToolSpec;
  rawArgs: unknown;
  apiBaseUrl: string;
  serviceToken: string;
  untrustedTrigger?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; data: unknown; text: string }> {
  const { spec, rawArgs, apiBaseUrl, serviceToken, untrustedTrigger, fetchImpl = fetch } = params;
  if (!apiBaseUrl || !serviceToken) {
    return {
      ok: false,
      status: 0,
      data: { error: 'JobPilot backend API URL or service token is not configured.' },
      text: 'Error: JobPilot backend API URL or service token is not configured.',
    };
  }

  const parsed = spec.inputSchema.parse(rawArgs ?? {}) as Record<string, unknown>;
  const reqSpec = spec.buildRequest(parsed);
  const url = new URL(reqSpec.path, apiBaseUrl.endsWith('/') ? apiBaseUrl : `${apiBaseUrl}/`);
  if (reqSpec.query) {
    for (const [k, v] of Object.entries(reqSpec.query)) {
      url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = {
    authorization: `Bearer ${serviceToken}`,
    'x-request-id': `mypi_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    ...(untrustedTrigger ? { 'x-untrusted-trigger': 'true' } : {}),
  };
  if (reqSpec.method === 'POST') {
    headers['content-type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: reqSpec.method,
      headers,
      body: reqSpec.method === 'POST' ? JSON.stringify(reqSpec.body ?? {}) : undefined,
      signal: AbortSignal.timeout(spec.timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      data: { error: msg },
      text: `Error reaching JobPilot backend (${spec.name}): ${msg}`,
    };
  }

  const rawText = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = rawText;
  }

  const serialized = typeof data === 'string' ? data : JSON.stringify(data);
  const bounded =
    serialized.length <= 16_000 ? serialized : `${serialized.slice(0, 16_000)}...[truncated]`;

  return {
    ok: response.ok,
    status: response.status,
    data,
    text: response.ok ? bounded : `HTTP ${response.status}: ${bounded}`,
  };
}
