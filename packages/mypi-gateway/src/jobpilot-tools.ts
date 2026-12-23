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
  'list_resumable_tasks',
  'list_resumes',
  'get_resume',
  'get_company_context',
  'get_application_status',
  'generate_daily_report',
  'get_system_status',
  'check_connections',
  'read_memory',
  'list_schedules',
  'triage_inbox',
  'list_calendar_events',
  'check_site_credentials',
  'get_permission_status',
  'get_onboarding_status',
  'get_search_profile',
  'ask_job_question',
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
  'save_answer_bank',
  'stage_settings_change',
  'stage_delete_record',
  'connect_account',
  'request_takeover',
  'resume_task',
  'write_memory',
  'create_schedule',
  'delete_schedule',
  'deep_research',
  'inspect_browser_page',
  'create_calendar_event',
  'login_website',
  'forget_google_password',
  'downgrade_permission_mode',
  'stage_permission_change',
  'decide_automation_rule',
  'update_search_profile',
  'undo_search_profile',
  'propose_profile_learning',
  'decide_profile_learning',
  'tag_resume',
  'modify_proposal',
  'propose_standing_instruction',
  'revoke_standing_instruction',
] as const;

export const JOBPILOT_GATED_TOOLS = [
  'submit_application',
  'send_email',
  'update_resume',
  'save_candidate_info',
  'update_live_settings',
  'delete_record',
  'confirm_standing_instruction',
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
    method: 'GET' | 'POST' | 'DELETE';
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
      'Queue tailored resume generation for specific digest itemNumbers (e.g. [1, 2]) as a pending proposal for the user to review naturally.',
    scope: 'write',
    timeoutMs: 90_000,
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
      'Tailor CV with fact validator for itemNumber (e.g. 1 from latest digest) or jobRef and stage a pending application proposal (never ask for confirmation codes).',
    scope: 'write',
    timeoutMs: 120_000,
    parameters: {
      type: 'object',
      properties: {
        itemNumber: { type: 'number', description: 'Item number from the latest digest (e.g. 1)' },
        jobRef: { type: 'string', description: 'Optional job shortRef or UUID' },
        resumeId: { type: 'string', description: 'Optional resume ID' },
        threadKey: {
          type: 'string',
          description: 'Optional conversation threadKey from system context',
        },
        idempotencyKey: { type: 'string', description: 'Unique idempotency key' },
      },
    },
    inputSchema: z
      .object({
        itemNumber: z.number().int().positive().optional(),
        jobRef: z.string().min(1).optional(),
        resumeId: z.string().optional(),
        threadKey: z.string().min(1).optional(),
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
      'Draft a fact-grounded outreach email for itemNumber or jobRef and create an open proposal for natural conversational approval.',
    scope: 'write',
    timeoutMs: 90_000,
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
    timeoutMs: 45_000,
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
      'Stage a candidate fact or resume roleTag update for explicit conversational confirmation from the user.',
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
    name: 'save_answer_bank',
    label: 'Save Answer Bank Entries',
    description:
      'Save or update candidate application answers (e.g. Current CTC, Expected CTC, notice period, availability) shared by the user in chat directly into the Answer Bank.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          items: { type: 'object' },
          description: 'Array of { questionText, answerText } objects',
        },
      },
      required: ['entries'],
    },
    inputSchema: z.object({
      entries: z
        .array(
          z.object({
            questionText: z.string().trim().min(2).max(300),
            answerText: z.string().trim().min(1).max(2000),
          }),
        )
        .min(1)
        .max(20),
    }),
    buildRequest: (input) => ({ method: 'POST', path: '/api/agent/answers/save', body: input }),
  },
  {
    name: 'stage_settings_change',
    label: 'Stage Settings Change',
    description:
      'Stage settings or policy changes (liveMode, autoApplyEnabled, autoApplyMinScore 0-100, dailyApplicationCap, applyHoldSeconds, dryRunDefault, LinkedIn/Naukri opt-in) for user confirmation.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        liveMode: { type: 'boolean' },
        dryRunDefault: { type: 'boolean' },
        autoApplyEnabled: { type: 'boolean' },
        autoApplyMinScore: { type: 'number', description: '0-100 minimum score for auto-apply' },
        dailyApplicationCap: { type: 'number', description: '1-50 daily cap' },
        applyHoldSeconds: { type: 'number', description: '0-60 hold window seconds' },
        linkedinEnabled: { type: 'boolean' },
        naukriEnabled: { type: 'boolean' },
        threadKey: { type: 'string', description: 'Current threadKey from system context' },
      },
    },
    inputSchema: z.object({
      liveMode: z.boolean().optional(),
      dryRunDefault: z.boolean().optional(),
      autoApplyEnabled: z.boolean().optional(),
      autoApplyMinScore: z.number().int().min(0).max(100).optional(),
      dailyApplicationCap: z.number().int().min(1).max(50).optional(),
      applyHoldSeconds: z.number().int().min(0).max(60).optional(),
      linkedinEnabled: z.boolean().optional(),
      naukriEnabled: z.boolean().optional(),
      threadKey: z.string().min(1).optional(),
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
      'Execute a prepared application proposal ONLY with verified inbound message evidence (no confirmation codes).',
    scope: 'gated',
    timeoutMs: 240_000,
    parameters: {
      type: 'object',
      properties: {
        jobRef: { type: 'string' },
        proposalId: { type: 'string' },
        evidenceMessageId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['jobRef', 'proposalId', 'evidenceMessageId'],
    },
    inputSchema: z.object({
      jobRef: z.string().min(4),
      proposalId: z.string().min(4),
      evidenceMessageId: z.string().min(4),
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
      'Send a prepared outreach email proposal ONLY with verified inbound message evidence.',
    scope: 'gated',
    timeoutMs: 45_000,
    parameters: {
      type: 'object',
      properties: {
        outreachId: { type: 'string' },
        proposalId: { type: 'string' },
        evidenceMessageId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['outreachId', 'proposalId', 'evidenceMessageId'],
    },
    inputSchema: z.object({
      outreachId: z.string().min(1),
      proposalId: z.string().min(4),
      evidenceMessageId: z.string().min(4),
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
    description: 'Commit a staged candidate fact ONLY with verified inbound message evidence.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        evidenceMessageId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['proposalId', 'evidenceMessageId'],
    },
    inputSchema: z.object({
      proposalId: z.string().min(4),
      evidenceMessageId: z.string().min(4),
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
      'Commit a staged resume metadata update ONLY with verified inbound message evidence.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        evidenceMessageId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['proposalId', 'evidenceMessageId'],
    },
    inputSchema: z.object({
      proposalId: z.string().min(4),
      evidenceMessageId: z.string().min(4),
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
      'Commit staged live-mode/auto-apply/portal settings ONLY with verified inbound message evidence.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        evidenceMessageId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['proposalId', 'evidenceMessageId'],
    },
    inputSchema: z.object({
      proposalId: z.string().min(4),
      evidenceMessageId: z.string().min(4),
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
    description: 'Execute a staged deletion ONLY with verified inbound message evidence.',
    scope: 'gated',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        evidenceMessageId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['proposalId', 'evidenceMessageId'],
    },
    inputSchema: z.object({
      proposalId: z.string().min(4),
      evidenceMessageId: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/gated/delete',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  // -------------------- AUTONOMY & PERSONAL AGENT TOOLS (Phases 1-11) --------------------
  {
    name: 'check_connections',
    label: 'Check Connections',
    description:
      'List OAuth (google_gmail, google_calendar) and browser portal (linkedin, naukri, cuttshort, instahyre, wellfound) connection statuses.',
    scope: 'read',
    timeoutMs: 20_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'GET', path: '/api/agent/connections' }),
  },
  {
    name: 'list_resumable_tasks',
    label: 'List Resumable Tasks',
    description: 'List active, paused, session-needed, or budget-exhausted agent tasks.',
    scope: 'read',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Max tasks (default 25)' } },
    },
    inputSchema: z.object({ limit: z.number().int().min(1).max(100).optional() }),
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/tasks/resumable',
      ...(input.limit !== undefined ? { query: { limit: String(input.limit) } } : {}),
    }),
  },
  {
    name: 'read_memory',
    label: 'Read Agent Memory',
    description:
      'Read curated preference, style, outreach learning, and episode memory digest (isolated from CV facts).',
    scope: 'read',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Optional search query' },
        kind: {
          type: 'string',
          enum: ['preference', 'style_note', 'outreach_learning', 'task_episode', 'company_note'],
        },
      },
    },
    inputSchema: z.object({
      q: z.string().optional(),
      kind: z
        .enum(['preference', 'style_note', 'outreach_learning', 'task_episode', 'company_note'])
        .optional(),
    }),
    buildRequest: (input) => {
      const query: Record<string, string> = {};
      if (typeof input.q === 'string' && input.q) query.q = input.q;
      if (typeof input.kind === 'string' && input.kind) query.kind = input.kind;
      return { method: 'GET', path: '/api/agent/memory', query };
    },
  },
  {
    name: 'list_schedules',
    label: 'List Schedules',
    description: 'List persistent recurring cron or one-shot reminders.',
    scope: 'read',
    timeoutMs: 8_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({ method: 'GET', path: '/api/agent/schedules' }),
  },
  {
    name: 'triage_inbox',
    label: 'Triage Gmail Inbox',
    description:
      'Scan recent Gmail messages to surface interviews, assessments, rejections, bounces, and calendar conflicts.',
    scope: 'read',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max messages to inspect (default 20)' },
      },
    },
    inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/inbox/triage',
      ...(input.limit !== undefined ? { query: { limit: String(input.limit) } } : {}),
    }),
  },
  {
    name: 'list_calendar_events',
    label: 'List Calendar Events',
    description: 'List upcoming Google Calendar events in a date window.',
    scope: 'read',
    timeoutMs: 12_000,
    parameters: {
      type: 'object',
      properties: {
        timeMin: { type: 'string', description: 'ISO timestamp start' },
        timeMax: { type: 'string', description: 'ISO timestamp end' },
      },
    },
    inputSchema: z.object({
      timeMin: z.string().optional(),
      timeMax: z.string().optional(),
    }),
    buildRequest: (input) => {
      const query: Record<string, string> = {};
      if (typeof input.timeMin === 'string' && input.timeMin) query.timeMin = input.timeMin;
      if (typeof input.timeMax === 'string' && input.timeMax) query.timeMax = input.timeMax;
      return { method: 'GET', path: '/api/agent/calendar/events', query };
    },
  },
  {
    name: 'connect_account',
    label: 'Connect Account',
    description:
      'Initiate OAuth or manual browser session connection for a provider and attach an optional taskId for auto-resume.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description:
            'Provider id (google_gmail, google_calendar, linkedin, naukri, cuttshort, instahyre, wellfound)',
        },
        resumeTaskId: { type: 'string', description: 'Optional paused task ID to auto-resume' },
        idempotencyKey: { type: 'string' },
      },
      required: ['provider'],
    },
    inputSchema: z.object({
      provider: z.string().min(1),
      resumeTaskId: z.string().optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/connections/${encodeURIComponent(String(input.provider))}/connect`,
      body: {
        ...(input.resumeTaskId ? { resumeTaskId: input.resumeTaskId } : {}),
        idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY(),
      },
    }),
  },
  {
    name: 'request_takeover',
    label: 'Request Human Takeover',
    description:
      'Pause task and ask the user for manual login, OTP, or CAPTCHA completion in JobPilot browser.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        provider: { type: 'string' },
        reason: {
          type: 'string',
          enum: [
            'login',
            'otp',
            'captcha',
            'mfa',
            'passkey',
            'google_approval',
            'payment',
            'manual_review',
          ],
        },
        targetUrl: { type: 'string' },
        taskId: { type: 'string' },
        detail: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['provider', 'reason', 'targetUrl'],
    },
    inputSchema: z.object({
      provider: z.string().min(1),
      reason: z.enum([
        'login',
        'otp',
        'captcha',
        'mfa',
        'passkey',
        'google_approval',
        'payment',
        'manual_review',
      ]),
      targetUrl: z.string().url(),
      taskId: z.string().optional(),
      detail: z.string().optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/takeovers',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'check_site_credentials',
    label: 'Check Saved Site Credentials',
    description:
      'Check whether encrypted credentials or an active browser session exist for a portal/website (never returns passwords or usernames).',
    scope: 'read',
    timeoutMs: 20_000,
    parameters: {
      type: 'object',
      properties: {
        site: {
          type: 'string',
          description: 'Site key, domain, or URL (e.g. naukri, linkedin, naukri.com)',
        },
      },
      required: ['site'],
    },
    inputSchema: z.object({
      site: z.string().min(1).max(300),
    }),
    buildRequest: (input) => ({
      method: 'GET',
      path: '/api/agent/credentials/check',
      query: { site: input.site as string },
    }),
  },
  {
    name: 'login_website',
    label: 'Login Website via Credential Broker',
    description:
      'Securely log in to a saved job portal or career site inside Playwright via the backend credential broker (zero password exposure; handles OTP/CAPTCHA/MFA/Passkey takeovers).',
    scope: 'write',
    timeoutMs: 90_000,
    parameters: {
      type: 'object',
      properties: {
        siteOrUrl: {
          type: 'string',
          description: 'Site key (e.g. naukri, linkedin) or target URL',
        },
        targetUrl: {
          type: 'string',
          description: 'Optional specific page URL on the allowed domain',
        },
        taskId: {
          type: 'string',
          description: 'Optional active taskId to pause on MFA/OTP/CAPTCHA',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['siteOrUrl'],
    },
    inputSchema: z.object({
      siteOrUrl: z.string().min(1).max(400),
      targetUrl: z.string().url().optional(),
      taskId: z.string().min(4).optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/credentials/login',
      body: {
        siteOrUrl: input.siteOrUrl,
        ...(input.targetUrl ? { targetUrl: input.targetUrl } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY(),
      },
    }),
  },
  {
    name: 'resume_task',
    label: 'Resume Agent Task',
    description: 'Resume a paused, session-needed, or budget-exhausted task by taskId.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['taskId'],
    },
    inputSchema: z.object({
      taskId: z.string().min(4),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/tasks/${encodeURIComponent(String(input.taskId))}/resume`,
      body: { idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'write_memory',
    label: 'Write Preference Memory',
    description:
      'Store a user preference, style note, or task episode in agent memory (never modifies confirmed CV facts).',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['preference', 'style_note', 'outreach_learning', 'task_episode', 'company_note'],
        },
        memoryKey: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['kind', 'memoryKey', 'summary'],
    },
    inputSchema: z.object({
      kind: z.enum([
        'preference',
        'style_note',
        'outreach_learning',
        'task_episode',
        'company_note',
      ]),
      memoryKey: z.string().min(1),
      summary: z.string().min(1),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/memory',
      body: input,
    }),
  },
  {
    name: 'create_schedule',
    label: 'Create Proactive Schedule',
    description: 'Schedule a one-shot reminder or recurring timezone cron briefing.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        kind: {
          type: 'string',
          enum: ['reminder', 'briefing', 'inbox_check', 'follow_up', 'custom'],
        },
        prompt: { type: 'string' },
        cron: { type: 'string' },
        tz: { type: 'string' },
        atIso: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['name', 'prompt'],
    },
    inputSchema: z.object({
      name: z.string().min(1),
      kind: z.enum(['reminder', 'briefing', 'inbox_check', 'follow_up', 'custom']).optional(),
      prompt: z.string().min(1),
      cron: z.string().optional(),
      tz: z.string().optional(),
      atIso: z.string().optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/schedules',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'delete_schedule',
    label: 'Delete Schedule',
    description: 'Delete a proactive scheduled task by id.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    inputSchema: z.object({ id: z.string().min(4) }),
    buildRequest: (input) => ({
      method: 'DELETE',
      path: `/api/agent/schedules/${encodeURIComponent(String(input.id))}`,
    }),
  },
  {
    name: 'deep_research',
    label: 'Multi-Hop Web & Company Research',
    description:
      'Run multi-hop PII-sanitized web research, inspect career pages, detect public ATS boards, and save sourced company facts.',
    scope: 'write',
    timeoutMs: 60_000,
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string' },
        company: { type: 'string' },
        maxPages: { type: 'number' },
      },
      required: ['objective'],
    },
    inputSchema: z.object({
      objective: z.string().min(2),
      company: z.string().optional(),
      maxPages: z.number().int().min(1).max(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/research',
      body: input,
    }),
  },
  {
    name: 'inspect_browser_page',
    label: 'Inspect Browser Page',
    description:
      'Open a guarded URL in Playwright persistent profile and return DOM + Accessibility elements and security-wall status.',
    scope: 'write',
    timeoutMs: 45_000,
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        siteId: { type: 'string' },
      },
      required: ['url'],
    },
    inputSchema: z.object({
      url: z.string().url(),
      siteId: z.string().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/browser/inspect',
      body: input,
    }),
  },
  {
    name: 'create_calendar_event',
    label: 'Create Calendar Event',
    description:
      'Create an interview prep hold or approved calendar event respecting Trust Profile policy.',
    scope: 'write',
    timeoutMs: 12_000,
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        description: { type: 'string' },
        startIso: { type: 'string' },
        endIso: { type: 'string' },
        timeZone: { type: 'string' },
        attendees: { type: 'array', items: { type: 'string' } },
        idempotencyKey: { type: 'string' },
      },
      required: ['summary', 'startIso', 'endIso'],
    },
    inputSchema: z.object({
      summary: z.string().min(1),
      description: z.string().optional(),
      startIso: z.string().min(10),
      endIso: z.string().min(10),
      timeZone: z.string().optional(),
      attendees: z.array(z.string().email()).optional(),
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/calendar/events',
      body: { ...input, idempotencyKey: (input.idempotencyKey as string) || DEFAULT_IDEMPOTENCY() },
    }),
  },
  {
    name: 'get_permission_status',
    label: 'Get Permission Status',
    description:
      'Returns current assistant autonomy mode (guarded/balanced/full_auto_test), allowed sites, capabilities, daily cap remaining, expiry, and proposed automation rules.',
    scope: 'read',
    timeoutMs: 8_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({
      method: 'GET',
      path: '/api/agent/permissions',
    }),
  },
  {
    name: 'downgrade_permission_mode',
    label: 'Downgrade or Pause Permissions',
    description:
      'Immediately switch to ask-before-applying (guarded) or stop everything immediately with no confirmation needed.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        stopAll: {
          type: 'boolean',
          description: 'Set true to pause everything and cancel active pipeline runs.',
        },
        reason: { type: 'string', description: 'Short reason from user message' },
      },
    },
    inputSchema: z.object({
      stopAll: z.boolean().default(false),
      reason: z.string().max(240).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/permissions/downgrade',
      body: input,
    }),
  },
  {
    name: 'stage_permission_change',
    label: 'Stage Permission Escalation',
    description:
      'Stage a MORE automatic mode (balanced or full_auto_test) with explicit scopes (sites, capabilities, duration, daily cap <= 50). Returns backend-rendered read-back for natural confirmation in a second message.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['balanced', 'full_auto_test'] },
        allowedCapabilities: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Subset of discovery, tailor, apply_verified_ats, send_application_inbox, answer_screening',
        },
        allowedSites: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of sites (e.g. ["naukri"]); empty for all enabled sites',
        },
        dailyApplicationCap: { type: 'number', description: 'Daily cap (default 20)' },
        durationMinutes: {
          type: 'number',
          description: 'Duration in minutes (default: end of today unless indefinite)',
        },
        indefinite: {
          type: 'boolean',
          description: 'Only true if user explicitly said until I say stop',
        },
        threadKey: { type: 'string', description: 'Current threadKey from system context' },
      },
    },
    inputSchema: z.object({
      mode: z.enum(['balanced', 'full_auto_test']).default('full_auto_test'),
      allowedCapabilities: z
        .array(
          z.enum([
            'discovery',
            'tailor',
            'apply_verified_ats',
            'send_application_inbox',
            'answer_screening',
          ]),
        )
        .default(['discovery', 'tailor', 'apply_verified_ats']),
      allowedSites: z.array(z.string()).default([]),
      dailyApplicationCap: z.number().int().min(1).max(50).default(20),
      durationMinutes: z.number().int().min(5).max(1440).optional(),
      indefinite: z.boolean().default(false),
      threadKey: z.string().min(1).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/permissions/stage',
      body: input,
    }),
  },
  {
    name: 'decide_automation_rule',
    label: 'Decide Proposed Automation Rule',
    description: 'Accept, reject, or snooze a proposed learned automation rule by ID.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        ruleId: { type: 'string' },
        status: { type: 'string', enum: ['accepted', 'rejected', 'snoozed'] },
      },
      required: ['ruleId', 'status'],
    },
    inputSchema: z.object({
      ruleId: z.string().min(1),
      status: z.enum(['accepted', 'rejected', 'snoozed']),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/permissions/rules/${encodeURIComponent(String(input.ruleId))}/decide`,
      body: { status: input.status },
    }),
  },
  {
    name: 'forget_google_password',
    label: 'Forget Saved Google Password',
    description:
      'Remove the saved global Google email and password from JobPilot encrypted vault when the user says "forget my Google password".',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', description: 'Optional idempotency key' },
      },
    },
    inputSchema: z.object({
      idempotencyKey: z.string().min(4).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/credentials/forget-google',
      body: input,
    }),
  },
  {
    name: 'get_onboarding_status',
    label: 'Get Profile Onboarding Status',
    description:
      'Returns setup completeness (profile, resume, confirmed facts, target roles, locations, Google login, Gmail OAuth) and the next recommended step.',
    scope: 'read',
    timeoutMs: 8_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({
      method: 'GET',
      path: '/api/agent/onboarding/status',
    }),
  },
  {
    name: 'get_search_profile',
    label: 'Get Search Profile Preferences',
    description:
      'Reads full Search Profile preferences (roles, locations, remotePreference, seniority, yearsOfExperience, thresholds, exclusions) plus pending learning proposals and undo count.',
    scope: 'read',
    timeoutMs: 8_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({
      method: 'GET',
      path: '/api/agent/search-profile',
    }),
  },
  {
    name: 'update_search_profile',
    label: 'Update Search Profile Settings',
    description:
      'Updates Search Profile fields or matching thresholds (roles, seniority, locations, experience, dealBreakers, blockedCompanies, excludedTitleKeywords, scoreThreshold, reviewThreshold). Low-risk edits apply with undo; risky threshold drops stage a pending proposal for natural confirmation.',
    scope: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        targetRoles: { type: 'array', items: { type: 'string' } },
        locations: { type: 'array', items: { type: 'string' } },
        remotePreference: { type: 'string', enum: ['any', 'remote_only', 'hybrid', 'onsite'] },
        seniority: { type: 'array', items: { type: 'string' } },
        yearsOfExperience: { type: 'number' },
        maxYearsGap: { type: 'number' },
        excludedTitleKeywords: { type: 'array', items: { type: 'string' } },
        dealBreakers: { type: 'array', items: { type: 'string' } },
        blockedCompanies: { type: 'array', items: { type: 'string' } },
        minSalary: { type: 'number' },
        maxJobAgeDays: { type: 'number' },
        scoreThreshold: { type: 'number' },
        reviewThreshold: { type: 'number' },
        highRecallMode: { type: 'boolean' },
      },
    },
    inputSchema: z.object({
      targetRoles: z.array(z.string()).optional(),
      locations: z.array(z.string()).optional(),
      remotePreference: z.enum(['any', 'remote_only', 'hybrid', 'onsite']).optional(),
      seniority: z.array(z.string()).optional(),
      yearsOfExperience: z.number().min(0).max(50).nullable().optional(),
      maxYearsGap: z.number().min(0).max(10).optional(),
      excludedTitleKeywords: z.array(z.string()).optional(),
      dealBreakers: z.array(z.string()).optional(),
      blockedCompanies: z.array(z.string()).optional(),
      minSalary: z.number().int().nonnegative().nullable().optional(),
      maxJobAgeDays: z.number().int().min(1).max(365).nullable().optional(),
      scoreThreshold: z.number().int().min(0).max(100).optional(),
      reviewThreshold: z.number().int().min(0).max(100).optional(),
      highRecallMode: z.boolean().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/search-profile/update',
      body: input,
    }),
  },
  {
    name: 'undo_search_profile',
    label: 'Undo Last Search Profile Change',
    description: 'Reverts the most recent Search Profile preference update from the undo stack.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    buildRequest: () => ({
      method: 'POST',
      path: '/api/agent/search-profile/undo',
      body: {},
    }),
  },
  {
    name: 'propose_profile_learning',
    label: 'Propose Learned Search Profile Update',
    description:
      'Creates an explicit suggestion on Profile -> What I have Learned without silently changing preferences.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        field: { type: 'string' },
        action: { type: 'string', enum: ['add', 'remove', 'set'] },
        proposedValue: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['field', 'proposedValue', 'reason'],
    },
    inputSchema: z.object({
      field: z.enum([
        'targetRoles',
        'locations',
        'seniority',
        'dealBreakers',
        'blockedCompanies',
        'excludedTitleKeywords',
        'remotePreference',
        'yearsOfExperience',
        'maxYearsGap',
        'maxJobAgeDays',
        'scoreThreshold',
        'reviewThreshold',
        'minSalary',
      ]),
      action: z.enum(['add', 'remove', 'set']).default('add'),
      proposedValue: z.union([z.string().min(1), z.number()]),
      reason: z.string().min(3).max(240),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/search-profile/proposals',
      body: { ...input, source: 'chat' },
    }),
  },
  {
    name: 'decide_profile_learning',
    label: 'Accept or Reject Profile Suggestion',
    description:
      'Applies (accepted) or dismisses (rejected) a pending Search Profile learning suggestion by ID.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        decision: { type: 'string', enum: ['accepted', 'rejected'] },
      },
      required: ['proposalId', 'decision'],
    },
    inputSchema: z.object({
      proposalId: z.string().min(1),
      decision: z.enum(['accepted', 'rejected']),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/search-profile/proposals/${encodeURIComponent(String(input.proposalId))}/decide`,
      body: { decision: input.decision },
    }),
  },
  {
    name: 'tag_resume',
    label: 'Set Resume Role Tag',
    description:
      'Updates a stored resume role tag (e.g. AI Engineer) and optionally sets it as default.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string' },
        roleTag: { type: 'string' },
        isDefault: { type: 'boolean' },
      },
      required: ['resumeId', 'roleTag'],
    },
    inputSchema: z.object({
      resumeId: z.string().min(1),
      roleTag: z.string().min(1).max(100),
      isDefault: z.boolean().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: `/api/agent/resumes/${encodeURIComponent(String(input.resumeId))}/role-tag`,
      body: { roleTag: input.roleTag, isDefault: input.isDefault },
    }),
  },
  {
    name: 'modify_proposal',
    label: 'Edit Open Application Proposal',
    description:
      'Applies conversational edits to an open proposal (switch resume, shorten summary, emphasize skills, add grounded cover letter, or update screening answers), regenerates documents, and returns a preview link.',
    scope: 'write',
    timeoutMs: 45_000,
    parameters: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        instruction: { type: 'string' },
        resumeId: { type: 'string' },
        resumeHint: { type: 'string' },
        shorterSummary: { type: 'boolean' },
        emphasizeSkills: { type: 'array', items: { type: 'string' } },
        addCoverLetter: { type: 'boolean' },
        answerOverrides: {
          type: 'object',
          description: 'Map of screening question labels to override answers.',
        },
        saveAnswersToBank: { type: 'boolean' },
        alreadyAuthorized: { type: 'boolean' },
      },
      required: ['proposalId', 'instruction'],
    },
    inputSchema: z.object({
      proposalId: z.string().min(1),
      instruction: z.string().min(1).max(1000),
      resumeId: z.string().min(1).optional(),
      resumeHint: z.string().min(1).max(80).optional(),
      shorterSummary: z.boolean().optional(),
      emphasizeSkills: z.array(z.string().min(1).max(40)).max(6).optional(),
      addCoverLetter: z.boolean().optional(),
      answerOverrides: z.record(z.string().max(500)).optional(),
      saveAnswersToBank: z.boolean().optional(),
      alreadyAuthorized: z.boolean().optional(),
    }),
    buildRequest: (input) => {
      const { proposalId, ...rest } = input;
      return {
        method: 'POST',
        path: `/api/agent/conversation/proposals/${encodeURIComponent(String(proposalId))}/edit`,
        body: rest,
      };
    },
  },
  {
    name: 'ask_job_question',
    label: 'Answer Job or Company Question',
    description:
      'Answers natural-language questions about a role or company using JobPilot internal data plus web search with sources, and records topic=question so a bare yes afterward asks for clarification.',
    scope: 'read',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        threadKey: { type: 'string' },
        scope: { type: 'string', enum: ['auto', 'internal', 'company', 'role', 'market'] },
        company: { type: 'string' },
        jobId: { type: 'string' },
        proposalId: { type: 'string' },
        itemNumber: { type: 'number' },
      },
      required: ['question'],
    },
    inputSchema: z.object({
      question: z.string().min(2).max(500),
      threadKey: z.string().min(1).optional(),
      scope: z.enum(['auto', 'internal', 'company', 'role', 'market']).optional(),
      company: z.string().max(120).optional(),
      jobId: z.string().min(1).optional(),
      proposalId: z.string().min(1).optional(),
      itemNumber: z.number().int().positive().optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/conversation/ask',
      body: input,
    }),
  },
  {
    name: 'propose_standing_instruction',
    label: 'Propose Standing Instruction (Message 1)',
    description:
      'Stages a pending standing instruction (e.g. auto-apply above score 85) bounded by hard caps and returns the exact read-back text. Never activates in a single message; requires a clear yes in a second verified message.',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        threadKey: { type: 'string' },
        label: { type: 'string' },
        actionScope: { type: 'string', enum: ['auto_apply', 'auto_followup', 'auto_prepare'] },
        minScore: { type: 'number' },
        roleFamilies: { type: 'array', items: { type: 'string' } },
        allowedSites: { type: 'array', items: { type: 'string' } },
        dailyCap: { type: 'number' },
        durationDays: { type: 'number' },
        proposalMessageId: { type: 'string' },
      },
      required: ['label', 'actionScope', 'proposalMessageId'],
    },
    inputSchema: z.object({
      threadKey: z.string().min(1).optional(),
      label: z.string().min(2).max(120),
      actionScope: z.enum(['auto_apply', 'auto_followup', 'auto_prepare']),
      minScore: z.number().int().min(0).max(100).optional(),
      roleFamilies: z.array(z.string().min(1).max(60)).max(10).optional(),
      allowedSites: z.array(z.string().min(1).max(80)).max(10).optional(),
      dailyCap: z.number().int().min(1).max(100).optional(),
      durationDays: z.number().int().min(1).max(365).nullable().optional(),
      proposalMessageId: z.string().min(1),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/standing-instructions/propose',
      body: input,
    }),
  },
  {
    name: 'confirm_standing_instruction',
    label: 'Confirm Standing Instruction (Message 2)',
    description:
      'Activates a pending standing instruction only when given a separate, verified yes evidence message ID arriving after the read-back.',
    scope: 'gated',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        instructionId: { type: 'string' },
        confirmEvidenceMessageId: { type: 'string' },
      },
      required: ['instructionId', 'confirmEvidenceMessageId'],
    },
    inputSchema: z.object({
      instructionId: z.string().min(1),
      confirmEvidenceMessageId: z.string().min(1),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/standing-instructions/confirm',
      body: input,
    }),
  },
  {
    name: 'revoke_standing_instruction',
    label: 'Revoke Standing Instruction',
    description:
      'Immediately turns off one or all active standing instructions when the user says "stop doing that".',
    scope: 'write',
    timeoutMs: 8_000,
    parameters: {
      type: 'object',
      properties: {
        instructionId: { type: 'string' },
        threadKey: { type: 'string' },
      },
    },
    inputSchema: z.object({
      instructionId: z.string().min(1).optional(),
      threadKey: z.string().min(1).optional(),
    }),
    buildRequest: (input) => ({
      method: 'POST',
      path: '/api/agent/standing-instructions/revoke',
      body: input,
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
