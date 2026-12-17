import { z } from 'zod';
import { type AuditLogger, type PolicyGuard, wrapUntrustedData } from '@jobpilot/core';
import type {
  AnswerBankRepository,
  ApprovalRepository,
  JobRepository,
  ProfileRepository,
  SettingsRepository,
} from '@jobpilot/db';
import type { LlmService, LlmToolDefinition } from '@jobpilot/llm';
import {
  type Contact,
  type Outreach,
  type OutreachTone,
  profilePreferencesSchema,
} from '@jobpilot/shared';

export interface SessionJobItem {
  index: number;
  jobId: string;
  approvalId: string | null;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  score: number | null;
  status: string;
  reasons: string[];
  hardMismatches: string[];
  url: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  ts: string;
}

export interface PendingOutreachReadback {
  outreachId: string;
  toEmail: string;
  subject: string;
  attachments: string[];
  action: 'approve_outreach';
}

export interface ChatSessionState {
  sessionId: string;
  history: ChatTurn[];
  lastListedJobs: SessionJobItem[];
  lastFocusedJobId: string | null;
  lastFocusedCompany: string | null;
  lastOutreachId?: string | null;
  pendingOutreachReadback?: PendingOutreachReadback | null;
}

export interface ChatAssistantDeps {
  llm: LlmService;
  approvalRepo: ApprovalRepository;
  jobRepo: JobRepository;
  profileRepo: ProfileRepository;
  answerRepo: AnswerBankRepository;
  settingsRepo: SettingsRepository;
  policyGuard?: PolicyGuard;
  auditLogger?: AuditLogger;
  decideApproval: (approvalId: string, decision: 'approved' | 'skipped') => Promise<unknown>;
  requestApprovalForJob?: (jobId: string) => Promise<{ id: string }>;
  triggerRun: (options?: {
    keywordsOverride?: string[];
    sourcesOverride?: string[];
  }) => Promise<string>;
  stopRun?: () => string | null;
  getStatusSummary: () => string;
  findCompanyContact?: (params: { jobId: string; forceRefresh?: boolean }) => Promise<{
    contacts: Contact[];
    eligibleContacts: Contact[];
    confirmationRequiredContacts: Contact[];
    recommendation: string;
    message: string;
  }>;
  writeApplicationEmail?: (params: {
    jobId: string;
    contactId?: string;
    toEmail?: string;
    tone?: OutreachTone;
    customInstructions?: string;
    attachResume?: boolean;
    attachCoverLetter?: boolean;
    confirmedSensitiveContact?: boolean;
  }) => Promise<Outreach>;
  writeCoverLetter?: (params: { jobId: string; tone?: OutreachTone }) => Promise<{
    plainText: string;
    coverLetterPdfPath: string | null;
    validationStatus: string;
    violations: string[];
  }>;
  requestEmailApproval?: (params: {
    outreachId: string;
  }) => Promise<{ outreach: Outreach; readBackSummary: string }>;
  decideOutreach?: (outreachId: string, decision: 'approved' | 'discarded') => Promise<Outreach>;
  draftCompanyEmail?: (params: {
    jobId: string;
    toEmail?: string;
    customInstructions?: string;
  }) => Promise<{ subject: string; body: string; savedToGmail: boolean }>;
  embedText?: (text: string, localOnlyMode?: boolean) => Promise<number[]>;
  embedAnswer?: (text: string) => Promise<Buffer | null>;
}

const decideToolSchema = z.object({
  decision: z.enum(['approved', 'skipped']),
  scope: z
    .enum(['explicit_refs', 'all_pending', 'above_score', 'current_job'])
    .default('explicit_refs'),
  jobRefs: z.array(z.string()).default([]),
  minScore: z.number().min(0).max(100).optional(),
  reason: z.string().optional(),
});

const listJobsToolSchema = z.object({
  roleQuery: z.string().optional(),
  remoteOnly: z.boolean().optional(),
  fresherOnly: z.boolean().optional(),
  minScore: z.number().min(0).max(100).optional(),
  pendingOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(20).default(8),
});

const findMoreJobsToolSchema = z.object({
  query: z.string().min(1),
  remoteOnly: z.boolean().optional(),
  fresherOnly: z.boolean().optional(),
  sources: z.array(z.string()).optional(),
});

const draftEmailToolSchema = z.object({
  jobRef: z.string().optional(),
  toEmail: z.string().optional(),
  customInstructions: z.string().optional(),
});

const findContactToolSchema = z.object({
  jobRef: z.string().optional(),
  forceRefresh: z.boolean().optional(),
});

const writeApplicationEmailToolSchema = z.object({
  jobRef: z.string().optional(),
  contactId: z.string().optional(),
  toEmail: z.string().optional(),
  tone: z.enum(['formal', 'friendly', 'concise']).optional(),
  customInstructions: z.string().optional(),
  attachResume: z.boolean().optional(),
  attachCoverLetter: z.boolean().optional(),
  confirmedSensitiveContact: z.boolean().optional(),
});

const writeCoverLetterToolSchema = z.object({
  jobRef: z.string().optional(),
  tone: z.enum(['formal', 'friendly', 'concise']).optional(),
});

const requestEmailApprovalToolSchema = z.object({
  outreachId: z.string().optional(),
  jobRef: z.string().optional(),
});

const blockCompanyToolSchema = z.object({
  company: z.string().optional(),
  jobRef: z.string().optional(),
  reason: z.string().optional(),
});

const similarJobsToolSchema = z.object({
  jobRef: z.string().optional(),
  limit: z.number().int().min(1).max(10).default(5),
});

const saveInfoToolSchema = z.object({
  question: z.string().min(1),
  answer: z.string().min(1),
});

const jsonFallbackSchema = z.object({
  tool: z.enum([
    'decide_approvals',
    'list_jobs',
    'find_more_jobs',
    'find_company_contact',
    'write_application_email',
    'write_cover_letter',
    'request_email_approval',
    'draft_company_email',
    'block_company',
    'find_similar_jobs',
    'save_candidate_info',
    'stop_pipeline',
    'reply_only',
  ]),
  args: z.record(z.unknown()).default({}),
  reply: z.string().default(''),
});

const TOOLS: LlmToolDefinition[] = [
  {
    name: 'decide_approvals',
    description:
      'Approve or skip one, multiple, or all jobs. Supports natural references ("the second job", "the Anthropic role", "this job", "all jobs above 85%", "all pending").',
    parameters: {
      type: 'object',
      properties: {
        decision: { type: 'string', enum: ['approved', 'skipped'] },
        scope: {
          type: 'string',
          enum: ['explicit_refs', 'all_pending', 'above_score', 'current_job'],
        },
        jobRefs: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Job IDs, approval IDs, 1-based positions ("1", "2"), or company/title substrings.',
        },
        minScore: {
          type: 'number',
          description: 'Required when scope is above_score (e.g. 85).',
        },
        reason: { type: 'string' },
      },
      required: ['decision', 'scope'],
    },
  },
  {
    name: 'list_jobs',
    description:
      'List and filter discovered or pending jobs (e.g. fresher/entry-level only, remote only, minimum score, role keyword). Updates session context for follow-up references.',
    parameters: {
      type: 'object',
      properties: {
        roleQuery: { type: 'string' },
        remoteOnly: { type: 'boolean' },
        fresherOnly: { type: 'boolean' },
        minScore: { type: 'number' },
        pendingOnly: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'find_more_jobs',
    description:
      'Run live job discovery right now with a targeted search query (e.g. "React developer", "DevOps", "AI Engineer"), optional remote/fresher filters, and optional source portal filter (e.g. ["naukri", "cutshort", "linkedin"]).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        remoteOnly: { type: 'boolean' },
        fresherOnly: { type: 'boolean' },
        sources: { type: 'array', items: { type: 'string' } },
      },
      required: ['query'],
    },
  },
  {
    name: 'find_company_contact',
    description:
      'Discover legitimate published hiring/application contacts for the focused or referenced job from the posting, official company pages, or ATS page. Never fabricates contacts.',
    parameters: {
      type: 'object',
      properties: {
        jobRef: {
          type: 'string',
          description: 'Optional job index, ID, or company name; defaults to focused job.',
        },
        forceRefresh: { type: 'boolean' },
      },
    },
  },
  {
    name: 'write_application_email',
    description:
      'Draft a grounded application email for the focused or referenced job using a discovered or user-supplied contact, verified facts, and optional tailored resume/cover letter attachments.',
    parameters: {
      type: 'object',
      properties: {
        jobRef: { type: 'string' },
        contactId: { type: 'string' },
        toEmail: { type: 'string' },
        tone: { type: 'string', enum: ['formal', 'friendly', 'concise'] },
        customInstructions: { type: 'string' },
        attachResume: { type: 'boolean' },
        attachCoverLetter: { type: 'boolean' },
        confirmedSensitiveContact: { type: 'boolean' },
      },
    },
  },
  {
    name: 'write_cover_letter',
    description:
      'Generate a grounded one-page cover letter (plain text + PDF) for the focused or referenced job.',
    parameters: {
      type: 'object',
      properties: {
        jobRef: { type: 'string' },
        tone: { type: 'string', enum: ['formal', 'friendly', 'concise'] },
      },
    },
  },
  {
    name: 'request_email_approval',
    description:
      'Queue a drafted outreach email for human approval (Dashboard / iMessage / Telegram) and read back the exact recipient, subject, and attachments for confirmation. Never sends automatically.',
    parameters: {
      type: 'object',
      properties: {
        outreachId: { type: 'string' },
        jobRef: { type: 'string' },
      },
    },
  },
  {
    name: 'draft_company_email',
    description:
      'Alias to write a grounded outreach draft when a verified/user-supplied recipient is available.',
    parameters: {
      type: 'object',
      properties: {
        jobRef: {
          type: 'string',
          description: 'Optional job index, ID, or company name; defaults to focused/previous job.',
        },
        toEmail: { type: 'string' },
        customInstructions: { type: 'string' },
      },
    },
  },
  {
    name: 'block_company',
    description:
      'Block a company so jobpilot never recommends or applies to it again, and skip existing pending jobs from it.',
    parameters: {
      type: 'object',
      properties: {
        company: { type: 'string' },
        jobRef: {
          type: 'string',
          description: 'Optional job index/ID if user said "this company".',
        },
        reason: { type: 'string' },
      },
    },
  },
  {
    name: 'find_similar_jobs',
    description: 'Find jobs semantically similar to a referenced or previously discussed job.',
    parameters: {
      type: 'object',
      properties: {
        jobRef: {
          type: 'string',
          description: 'Optional job index, ID, or company name; defaults to last focused job.',
        },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'save_candidate_info',
    description:
      'Save personal/application details shared by the user (e.g. notice period, expected salary, GitHub/portfolio URL) into the Answer Bank.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        answer: { type: 'string' },
      },
      required: ['question', 'answer'],
    },
  },
  {
    name: 'stop_pipeline',
    description: 'Stop the currently running job discovery/scoring pipeline run immediately.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
];

function cosineSim(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    magA += x * x;
    magB += y * y;
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function isFresherSuitable(title: string, description: string): boolean {
  const t = title.toLowerCase();
  const jd = description.toLowerCase();
  if (/\b(senior|sr\.?|staff|principal|lead|manager|director|vp|head of|architect)\b/.test(t)) {
    return false;
  }
  const yearsMatch = jd.match(/(\d+)\s*\+?\s*(?:to|-)\s*\d*\s*years|(\d+)\+\s*years/i);
  if (yearsMatch) {
    const minYears = Number(yearsMatch[1] ?? yearsMatch[2] ?? 0);
    if (minYears >= 3) return false;
  }
  return true;
}

/**
 * LLM-powered conversational action orchestrator with session memory and
 * structured OpenAI-style tool/function calling across Web, iMessage, and Telegram.
 */
export class ChatAssistant {
  private readonly sessions = new Map<string, ChatSessionState>();

  constructor(private readonly deps: ChatAssistantDeps) {}

  getSession(sessionId = 'dashboard'): ChatSessionState {
    const cached = this.sessions.get(sessionId);
    if (cached) return cached;

    const stored = this.deps.settingsRepo.get<ChatSessionState>(`chat_session:${sessionId}`);
    const session: ChatSessionState = stored ?? {
      sessionId,
      history: [],
      lastListedJobs: [],
      lastFocusedJobId: null,
      lastFocusedCompany: null,
    };
    this.sessions.set(sessionId, session);
    return session;
  }

  clearSession(sessionId = 'dashboard'): void {
    const empty: ChatSessionState = {
      sessionId,
      history: [],
      lastListedJobs: [],
      lastFocusedJobId: null,
      lastFocusedCompany: null,
      lastOutreachId: null,
      pendingOutreachReadback: null,
    };
    this.sessions.set(sessionId, empty);
    this.deps.settingsRepo.set(`chat_session:${sessionId}`, empty);
  }

  private saveSession(session: ChatSessionState): void {
    if (session.history.length > 16) {
      session.history = session.history.slice(-16);
    }
    this.sessions.set(session.sessionId, session);
    this.deps.settingsRepo.set(`chat_session:${session.sessionId}`, session);
  }

  /** Called when an approval notification is pushed to a channel so "this job"/"this company" resolves accurately. */
  recordShownJob(jobId: string, sessionId = 'dashboard'): void {
    const job = this.deps.jobRepo.getById(jobId);
    if (!job) return;
    const score = this.deps.jobRepo.getLatestScore(jobId);
    const approval = this.deps.approvalRepo.getLatestByJobId(jobId);
    const session = this.getSession(sessionId);
    session.lastFocusedJobId = job.id;
    session.lastFocusedCompany = job.company;

    const filtered = session.lastListedJobs.filter((j) => j.jobId !== job.id);
    const updated: SessionJobItem[] = [
      {
        index: 1,
        jobId: job.id,
        approvalId: approval?.id ?? null,
        title: job.title,
        company: job.company,
        location: job.location,
        remote: job.remote,
        score: score?.score ?? null,
        status: job.status,
        reasons: score?.reasons ?? [],
        hardMismatches: score?.hardMismatches ?? [],
        url: job.url,
      },
      ...filtered,
    ]
      .slice(0, 15)
      .map((item, idx) => ({ ...item, index: idx + 1 }));

    session.lastListedJobs = updated;
    this.saveSession(session);
  }

  private buildPendingSnapshot(session: ChatSessionState): SessionJobItem[] {
    const pending = this.deps.approvalRepo
      .list('pending')
      .filter((a): a is typeof a & { jobId: string } => Boolean(a.jobId))
      .slice(0, 20);
    const items: SessionJobItem[] = pending.map((a, idx) => {
      const job = this.deps.jobRepo.getById(a.jobId);
      const score = this.deps.jobRepo.getLatestScore(a.jobId);
      return {
        index: idx + 1,
        jobId: a.jobId,
        approvalId: a.id,
        title: job?.title ?? 'Unknown Role',
        company: job?.company ?? 'Unknown Company',
        location: job?.location ?? '',
        remote: job?.remote ?? false,
        score: score?.score ?? null,
        status: job?.status ?? 'pending_approval',
        reasons: score?.reasons ?? [],
        hardMismatches: score?.hardMismatches ?? [],
        url: job?.url ?? '',
      };
    });
    if (session.lastListedJobs.length === 0 && items.length > 0) {
      session.lastListedJobs = items;
      session.lastFocusedJobId = items[0]!.jobId;
      session.lastFocusedCompany = items[0]!.company;
    }
    return items;
  }

  private resolveJobRef(
    ref: string | undefined,
    session: ChatSessionState,
    pendingList: SessionJobItem[],
  ): SessionJobItem | null {
    const pool = session.lastListedJobs.length > 0 ? session.lastListedJobs : pendingList;
    if (!ref || /^(this|current|previous|last|it|latest)$/i.test(ref.trim())) {
      if (session.lastFocusedJobId) {
        const hit =
          pool.find((j) => j.jobId === session.lastFocusedJobId) ??
          pendingList.find((j) => j.jobId === session.lastFocusedJobId);
        if (hit) return hit;
        const rawJob = this.deps.jobRepo.getById(session.lastFocusedJobId);
        if (rawJob) {
          const score = this.deps.jobRepo.getLatestScore(rawJob.id);
          const app = this.deps.approvalRepo.getLatestByJobId(rawJob.id);
          return {
            index: 1,
            jobId: rawJob.id,
            approvalId: app?.id ?? null,
            title: rawJob.title,
            company: rawJob.company,
            location: rawJob.location,
            remote: rawJob.remote,
            score: score?.score ?? null,
            status: rawJob.status,
            reasons: score?.reasons ?? [],
            hardMismatches: score?.hardMismatches ?? [],
            url: rawJob.url,
          };
        }
      }
      return pool[0] ?? pendingList[0] ?? null;
    }

    const norm = ref.trim().toLowerCase();
    const ordinalWords: Record<string, number> = {
      first: 1,
      '1st': 1,
      one: 1,
      second: 2,
      '2nd': 2,
      two: 2,
      third: 3,
      '3rd': 3,
      three: 3,
      fourth: 4,
      '4th': 4,
      four: 4,
      fifth: 5,
      '5th': 5,
      five: 5,
    };
    const numMatch = norm.match(/^#?(\d+)$/);
    const ord = numMatch ? Number(numMatch[1]) : ordinalWords[norm];
    if (ord !== undefined) {
      return pool.find((j) => j.index === ord) ?? pendingList[ord - 1] ?? null;
    }

    return (
      pool.find(
        (j) =>
          j.approvalId === ref ||
          j.jobId === ref ||
          j.company.toLowerCase().includes(norm) ||
          j.title.toLowerCase().includes(norm),
      ) ??
      pendingList.find(
        (j) =>
          j.approvalId === ref ||
          j.jobId === ref ||
          j.company.toLowerCase().includes(norm) ||
          j.title.toLowerCase().includes(norm),
      ) ??
      null
    );
  }

  private async executeTool(
    name: string,
    rawArgs: Record<string, unknown>,
    session: ChatSessionState,
  ): Promise<unknown> {
    this.deps.policyGuard?.assertToolRateLimit(`chat.${name}`, 30);
    const pendingList = this.buildPendingSnapshot(session);

    if (name === 'decide_approvals') {
      const args = decideToolSchema.parse(rawArgs);
      let targets: SessionJobItem[] = [];

      if (args.scope === 'all_pending') {
        targets = pendingList;
      } else if (args.scope === 'above_score') {
        const min = args.minScore ?? 85;
        targets = pendingList.filter((j) => (j.score ?? 0) >= min);
      } else if (args.scope === 'current_job') {
        const one = this.resolveJobRef(undefined, session, pendingList);
        if (one) targets = [one];
      } else {
        for (const r of args.jobRefs) {
          const hit = this.resolveJobRef(r, session, pendingList);
          if (hit && !targets.some((t) => t.jobId === hit.jobId)) {
            targets.push(hit);
          }
        }
      }

      if (targets.length === 0) {
        return {
          ok: false,
          count: 0,
          message: 'No matching jobs found for that decision.',
        };
      }

      const results: Array<{ company: string; title: string; status: string; detail?: string }> =
        [];
      for (const item of targets) {
        try {
          let approvalId = item.approvalId;
          if (!approvalId && this.deps.requestApprovalForJob) {
            const created = await this.deps.requestApprovalForJob(item.jobId);
            approvalId = created.id;
          }
          if (!approvalId) {
            const existing = this.deps.approvalRepo.getLatestByJobId(item.jobId);
            approvalId = existing?.id ?? null;
          }
          if (!approvalId) {
            results.push({
              company: item.company,
              title: item.title,
              status: 'failed',
              detail: 'No approval record available',
            });
            continue;
          }
          await this.deps.decideApproval(approvalId, args.decision);
          session.lastFocusedJobId = item.jobId;
          session.lastFocusedCompany = item.company;
          results.push({
            company: item.company,
            title: item.title,
            status: args.decision,
            detail: args.reason,
          });
        } catch (err) {
          results.push({
            company: item.company,
            title: item.title,
            status: 'failed',
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }

      await this.deps.auditLogger?.log({
        actor: 'agent',
        action: `chat.decide_approvals.${args.decision}`,
        target: session.sessionId,
        payload: { count: results.length, reason: args.reason },
      });

      return { ok: true, decision: args.decision, count: results.length, results };
    }

    if (name === 'list_jobs') {
      const args = listJobsToolSchema.parse(rawArgs);
      const { items } = this.deps.jobRepo.list({
        sortBy: 'score',
        sortDir: 'desc',
        page: 1,
        pageSize: 100,
      });

      const prefs = this.deps.profileRepo.getProfile()?.preferences;
      const blocked = new Set((prefs?.blockedCompanies ?? []).map((c) => c.toLowerCase()));

      const filtered = items.filter((j) => {
        if (blocked.has(j.company.toLowerCase())) return false;
        if (args.pendingOnly && j.status !== 'pending_approval') return false;
        if (args.remoteOnly && !j.remote && !/remote/i.test(j.location)) return false;
        if (args.minScore !== undefined && (j.latestScore?.score ?? 0) < args.minScore)
          return false;
        if (args.fresherOnly && !isFresherSuitable(j.title, j.description)) return false;
        if (args.roleQuery) {
          const q = args.roleQuery.toLowerCase();
          const hay = `${j.title} ${j.company} ${j.description}`.toLowerCase();
          if (!q.split(/\s+/).every((tok) => hay.includes(tok))) return false;
        }
        return j.status !== 'skipped' && j.status !== 'expired';
      });

      const sliced = filtered.slice(0, args.limit);
      const mapped: SessionJobItem[] = sliced.map((j, idx) => ({
        index: idx + 1,
        jobId: j.id,
        approvalId: this.deps.approvalRepo.getLatestByJobId(j.id)?.id ?? null,
        title: j.title,
        company: j.company,
        location: j.location,
        remote: j.remote,
        score: j.latestScore?.score ?? null,
        status: j.status,
        reasons: j.latestScore?.reasons ?? [],
        hardMismatches: j.latestScore?.hardMismatches ?? [],
        url: j.url,
      }));

      if (mapped.length > 0) {
        session.lastListedJobs = mapped;
        session.lastFocusedJobId = mapped[0]!.jobId;
        session.lastFocusedCompany = mapped[0]!.company;
      }

      return {
        totalMatched: filtered.length,
        jobs: mapped.map((m) => ({
          position: m.index,
          title: m.title,
          company: m.company,
          location: m.location,
          remote: m.remote,
          score: m.score,
          status: m.status,
          summary: m.reasons.slice(0, 2),
        })),
      };
    }

    if (name === 'find_more_jobs') {
      const args = findMoreJobsToolSchema.parse(rawArgs);
      const runId = await this.deps.triggerRun({
        keywordsOverride: [args.query],
        sourcesOverride: args.sources,
      });
      const listRes = (await this.executeTool(
        'list_jobs',
        {
          roleQuery: args.query,
          remoteOnly: args.remoteOnly,
          fresherOnly: args.fresherOnly,
          limit: 6,
        },
        session,
      )) as { totalMatched: number; jobs: unknown[] };
      return { runId, ...listRes };
    }

    if (name === 'find_company_contact') {
      const args = findContactToolSchema.parse(rawArgs);
      const target = this.resolveJobRef(args.jobRef, session, pendingList);
      if (!target) {
        return { ok: false, message: 'No job selected to find contacts for.' };
      }
      session.lastFocusedJobId = target.jobId;
      session.lastFocusedCompany = target.company;
      if (!this.deps.findCompanyContact) {
        return { ok: false, message: 'Contact discovery service is not configured.' };
      }
      const res = await this.deps.findCompanyContact({
        jobId: target.jobId,
        forceRefresh: args.forceRefresh,
      });
      await this.deps.auditLogger?.log({
        actor: 'agent',
        action: 'chat.find_company_contact',
        target: target.jobId,
        payload: { eligibleCount: res.eligibleContacts.length, recommendation: res.recommendation },
      });
      return {
        ok: true,
        jobId: target.jobId,
        company: target.company,
        title: target.title,
        recommendation: res.recommendation,
        message: res.message,
        eligibleContacts: res.eligibleContacts.map((c) => ({
          id: c.id,
          email: c.email,
          type: c.type,
          confidence: c.confidence,
          verifiedMx: c.verifiedMx,
          sourceUrl: c.sourceUrl,
          sourceSnippet: c.sourceSnippet,
        })),
        confirmationRequiredContacts: res.confirmationRequiredContacts.map((c) => ({
          id: c.id,
          email: c.email,
          type: c.type,
          confidence: c.confidence,
          sourceUrl: c.sourceUrl,
        })),
      };
    }

    if (name === 'write_application_email') {
      const args = writeApplicationEmailToolSchema.parse(rawArgs);
      const target = this.resolveJobRef(args.jobRef, session, pendingList);
      if (!target) {
        return { ok: false, message: 'No job selected to draft an application email for.' };
      }
      session.lastFocusedJobId = target.jobId;
      session.lastFocusedCompany = target.company;
      if (!this.deps.writeApplicationEmail) {
        return { ok: false, message: 'Outreach composer is not configured.' };
      }
      const outreach = await this.deps.writeApplicationEmail({
        jobId: target.jobId,
        contactId: args.contactId,
        toEmail: args.toEmail,
        tone: args.tone,
        customInstructions: args.customInstructions,
        attachResume: args.attachResume,
        attachCoverLetter: args.attachCoverLetter,
        confirmedSensitiveContact: args.confirmedSensitiveContact,
      });
      session.lastOutreachId = outreach.id;
      return {
        ok: true,
        outreachId: outreach.id,
        toEmail: outreach.toEmail,
        subject: outreach.subject,
        bodyPreview: outreach.body.slice(0, 500),
        attachments: outreach.attachments.map((a) => a.filename),
        validationStatus: outreach.validationStatus,
        violations: outreach.violations,
        status: outreach.status,
      };
    }

    if (name === 'write_cover_letter') {
      const args = writeCoverLetterToolSchema.parse(rawArgs);
      const target = this.resolveJobRef(args.jobRef, session, pendingList);
      if (!target) {
        return { ok: false, message: 'No job selected to write a cover letter for.' };
      }
      session.lastFocusedJobId = target.jobId;
      session.lastFocusedCompany = target.company;
      if (!this.deps.writeCoverLetter) {
        return { ok: false, message: 'Cover letter generator is not configured.' };
      }
      const res = await this.deps.writeCoverLetter({
        jobId: target.jobId,
        tone: args.tone,
      });
      return {
        ok: true,
        jobId: target.jobId,
        company: target.company,
        title: target.title,
        validationStatus: res.validationStatus,
        violations: res.violations,
        hasPdf: Boolean(res.coverLetterPdfPath),
        preview: res.plainText.slice(0, 600),
      };
    }

    if (name === 'request_email_approval') {
      const args = requestEmailApprovalToolSchema.parse(rawArgs);
      const outreachId = args.outreachId ?? session.lastOutreachId ?? null;
      if (!outreachId) {
        return { ok: false, message: 'No drafted outreach email found to request approval for.' };
      }
      if (!this.deps.requestEmailApproval) {
        return { ok: false, message: 'Email approval workflow is not configured.' };
      }
      const res = await this.deps.requestEmailApproval({ outreachId });
      session.lastOutreachId = res.outreach.id;
      session.pendingOutreachReadback = {
        outreachId: res.outreach.id,
        toEmail: res.outreach.toEmail,
        subject: res.outreach.subject,
        attachments: res.outreach.attachments.map((a) => a.filename),
        action: 'approve_outreach',
      };
      return {
        ok: true,
        outreachId: res.outreach.id,
        status: res.outreach.status,
        readBackPrompt: res.readBackSummary,
      };
    }

    if (name === 'draft_company_email') {
      const args = draftEmailToolSchema.parse(rawArgs);
      const target = this.resolveJobRef(args.jobRef, session, pendingList);
      if (!target) {
        return { ok: false, message: 'No job selected to prepare an email for.' };
      }
      session.lastFocusedJobId = target.jobId;
      session.lastFocusedCompany = target.company;

      if (this.deps.writeApplicationEmail) {
        const outreach = await this.deps.writeApplicationEmail({
          jobId: target.jobId,
          toEmail: args.toEmail,
          customInstructions: args.customInstructions,
        });
        session.lastOutreachId = outreach.id;
        return {
          ok: true,
          outreachId: outreach.id,
          company: target.company,
          title: target.title,
          toEmail: outreach.toEmail,
          subject: outreach.subject,
          bodyPreview: outreach.body.slice(0, 500),
          savedToGmail: Boolean(outreach.gmailDraftId),
        };
      }

      if (this.deps.draftCompanyEmail) {
        const draft = await this.deps.draftCompanyEmail({
          jobId: target.jobId,
          toEmail: args.toEmail,
          customInstructions: args.customInstructions,
        });
        return {
          ok: true,
          company: target.company,
          title: target.title,
          subject: draft.subject,
          bodyPreview: draft.body.slice(0, 500),
          savedToGmail: draft.savedToGmail,
        };
      }
      return {
        ok: false,
        company: target.company,
        title: target.title,
        message: 'No outreach composer configured and no fallback email fabricated.',
      };
    }

    if (name === 'block_company') {
      const args = blockCompanyToolSchema.parse(rawArgs);
      const refItem = args.jobRef
        ? this.resolveJobRef(args.jobRef, session, pendingList)
        : this.resolveJobRef(undefined, session, pendingList);
      const companyName = (
        args.company?.trim() ||
        refItem?.company ||
        session.lastFocusedCompany ||
        ''
      ).trim();
      if (!companyName) {
        return { ok: false, message: 'Could not identify which company to block.' };
      }

      const profile = this.deps.profileRepo.getProfile();
      const prefs = profile?.preferences ?? profilePreferencesSchema.parse({});
      const blocked = Array.from(new Set([...(prefs.blockedCompanies ?? []), companyName]));
      if (profile) {
        this.deps.profileRepo.updatePreferences({ ...prefs, blockedCompanies: blocked });
      } else {
        this.deps.profileRepo.upsertProfile({
          fullName: '',
          email: '',
          phone: '',
          location: '',
          links: {},
          preferences: { ...prefs, blockedCompanies: blocked },
        });
      }

      // Skip all pending approvals & active jobs from this company
      const normCompany = companyName.toLowerCase();
      let skippedCount = 0;
      for (const p of pendingList) {
        if (p.company.toLowerCase().includes(normCompany) && p.approvalId) {
          await this.deps.decideApproval(p.approvalId, 'skipped').catch(() => {});
          skippedCount += 1;
        }
      }

      await this.deps.auditLogger?.log({
        actor: 'user',
        action: 'company.blocked',
        target: companyName,
        payload: { reason: args.reason, skippedCount },
      });

      return { ok: true, blockedCompany: companyName, skippedCount };
    }

    if (name === 'find_similar_jobs') {
      const args = similarJobsToolSchema.parse(rawArgs);
      const anchorItem = this.resolveJobRef(args.jobRef, session, pendingList);
      if (!anchorItem) {
        return { ok: false, message: 'No previous job in context to compare against.' };
      }
      const anchorJob = this.deps.jobRepo.getById(anchorItem.jobId);
      if (!anchorJob) {
        return { ok: false, message: 'Anchor job no longer exists.' };
      }

      const { items } = this.deps.jobRepo.list({ page: 1, pageSize: 80 });
      const candidates = items.filter((j) => j.id !== anchorJob.id && j.status !== 'skipped');
      const localOnlyMode = this.deps.profileRepo.getProfile()?.preferences.localOnlyMode ?? false;

      let ranked: Array<{ item: (typeof candidates)[number]; sim: number }> = [];
      if (this.deps.embedText) {
        const anchorVec = await this.deps.embedText(
          `${anchorJob.title}\n${anchorJob.description.slice(0, 1500)}`,
          localOnlyMode,
        );
        for (const c of candidates.slice(0, 25)) {
          const vec = await this.deps.embedText(
            `${c.title}\n${c.description.slice(0, 1500)}`,
            localOnlyMode,
          );
          ranked.push({ item: c, sim: cosineSim(anchorVec, vec) });
        }
      } else {
        const anchorTokens = new Set(
          `${anchorJob.title} ${anchorJob.description}`
            .toLowerCase()
            .split(/\W+/)
            .filter((t) => t.length > 3),
        );
        ranked = candidates.map((c) => {
          const toks = `${c.title} ${c.description}`.toLowerCase().split(/\W+/);
          const overlap = toks.filter((t) => anchorTokens.has(t)).length;
          return { item: c, sim: overlap / Math.max(1, anchorTokens.size) };
        });
      }

      ranked.sort((a, b) => b.sim - a.sim);
      const top = ranked.slice(0, args.limit).map((r, idx) => ({
        index: idx + 1,
        jobId: r.item.id,
        approvalId: this.deps.approvalRepo.getLatestByJobId(r.item.id)?.id ?? null,
        title: r.item.title,
        company: r.item.company,
        location: r.item.location,
        remote: r.item.remote,
        score: r.item.latestScore?.score ?? null,
        status: r.item.status,
        reasons: r.item.latestScore?.reasons ?? [],
        hardMismatches: r.item.latestScore?.hardMismatches ?? [],
        url: r.item.url,
        similarity: Math.round(r.sim * 100),
      }));

      session.lastListedJobs = top.map(({ similarity: _s, ...rest }) => rest);
      if (top[0]) {
        session.lastFocusedJobId = top[0].jobId;
        session.lastFocusedCompany = top[0].company;
      }

      return {
        anchor: { title: anchorJob.title, company: anchorJob.company },
        similarJobs: top.map((t) => ({
          position: t.index,
          title: t.title,
          company: t.company,
          score: t.score,
          similarity: t.similarity,
        })),
      };
    }

    if (name === 'save_candidate_info') {
      const args = saveInfoToolSchema.parse(rawArgs);
      const existing = this.deps.answerRepo.findExact(args.question);
      if (existing) {
        this.deps.answerRepo.update(existing.id, { answerText: args.answer });
      } else {
        const embedding = this.deps.embedAnswer
          ? await this.deps.embedAnswer(args.question).catch(() => null)
          : null;
        this.deps.answerRepo.create({
          questionText: args.question,
          answerText: args.answer,
          factIds: [],
          embedding,
        });
      }
      return { ok: true, question: args.question, answer: args.answer };
    }

    if (name === 'stop_pipeline') {
      const stoppedRunId = this.deps.stopRun?.() ?? null;
      return stoppedRunId
        ? { ok: true, runId: stoppedRunId, message: 'Stop requested for active pipeline run.' }
        : { ok: false, runId: null, message: 'No pipeline run is currently running.' };
    }

    return { error: `Unknown tool: ${name}` };
  }

  async handleMessage(rawText: string, sessionId = 'dashboard'): Promise<string> {
    const text = rawText.trim();
    if (!text)
      return 'Tell me what you would like to do with your job search or pending applications.';

    const session = this.getSession(sessionId);

    // Two-step read-back confirmation gate for pending email approval
    if (session.pendingOutreachReadback && this.deps.decideOutreach) {
      const pending = session.pendingOutreachReadback;
      if (/^(yes|yep|yeah|confirm|approve|send it|go ahead|ok yes|do it)[.! ]*$/i.test(text)) {
        const updated = await this.deps.decideOutreach(pending.outreachId, 'approved');
        session.pendingOutreachReadback = null;
        const reply = `Approved email to ${updated.toEmail} (Subject: "${updated.subject}").${updated.status === 'sent' ? ' Sent via Gmail.' : ' Ready in approved queue.'}`;
        const now = new Date().toISOString();
        session.history.push({ role: 'user', content: text, ts: now });
        session.history.push({ role: 'assistant', content: reply, ts: now });
        this.saveSession(session);
        return reply;
      }
      if (/^(no|cancel|skip|discard|stop|nevermind)[.! ]*$/i.test(text)) {
        await this.deps.decideOutreach(pending.outreachId, 'discarded');
        session.pendingOutreachReadback = null;
        const reply = `Discarded email draft to ${pending.toEmail}.`;
        const now = new Date().toISOString();
        session.history.push({ role: 'user', content: text, ts: now });
        session.history.push({ role: 'assistant', content: reply, ts: now });
        this.saveSession(session);
        return reply;
      }
      // User gave free-text edit/follow-up instead of clear yes/no; clear readback so LLM edits & asks fresh confirmation
      session.pendingOutreachReadback = null;
    }

    const pendingList = this.buildPendingSnapshot(session);
    const activeJobs = session.lastListedJobs.length > 0 ? session.lastListedJobs : pendingList;

    const contextSummary = [
      `System Status: ${this.deps.getStatusSummary()}`,
      `Focused Job: ${session.lastFocusedJobId ? `${session.lastFocusedCompany ?? ''} (${session.lastFocusedJobId})` : 'None'}`,
      `Active/Pending Jobs in Session (${activeJobs.length}):`,
      activeJobs.length > 0
        ? activeJobs
            .slice(0, 15)
            .map(
              (j) =>
                `#${j.index} | jobId=${j.jobId} | approvalId=${j.approvalId ?? 'none'} | ${j.title} at ${j.company} | location=${j.location} | remote=${j.remote} | score=${j.score ?? 'N/A'}% | status=${j.status}`,
            )
            .join('\n')
        : '(none)',
    ].join('\n');

    const localOnlyMode = this.deps.profileRepo.getProfile()?.preferences.localOnlyMode ?? false;
    const historyMsgs = session.history.slice(-10).map((h) => ({
      role: h.role,
      content: h.content,
    }));

    const systemPrompt =
      'You are jobpilot AI Assistant, an intelligent job-search and application orchestrator.\n' +
      'Understand natural-language instructions directly—NEVER ask the user to type numbered bot commands like "Apply 1".\n' +
      'Use the provided tools to inspect jobs, approve/skip applications (by ordinal, company name, score threshold, or all), search new jobs, discover published company contacts (find_company_contact), write grounded emails/cover letters (write_application_email, write_cover_letter), request email approval (request_email_approval), block companies, find similar jobs, or save personal facts.\n' +
      'IMPORTANT EMAIL SAFETY RULES: You have NO send tool. Never fabricate email addresses—if find_company_contact finds no eligible contact, advise applying through the portal or adding a contact manually. Whenever requesting email approval or interpreting a free-text edit, always read back the exact recipient, subject, and attachments (e.g. "Send this email to jobs@company.com with your ML resume?") and wait for a clear yes before any state-changing action.\n' +
      'Always resolve contextual references ("the second job", "this company", "the previous one") from the session context and conversation history.\n' +
      'Keep replies concise, clear, and helpful, summarizing exact actions taken.';

    let finalReply = '';
    try {
      const toolRes = await this.deps.llm.completeWithTools(
        {
          localOnlyMode,
          temperature: 0.15,
          maxTokens: 900,
          tools: TOOLS,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'system', content: contextSummary },
            ...historyMsgs,
            { role: 'user', content: wrapUntrustedData('user_chat_message', text) },
          ],
        },
        (toolName, args) => this.executeTool(toolName, args, session),
      );
      finalReply = toolRes.content.trim();
    } catch {
      // Fallback to structured JSON planning if provider/model does not support native function calling
      try {
        const fallbackRes = await this.deps.llm.completeJson(
          {
            localOnlyMode,
            temperature: 0.1,
            maxTokens: 700,
            messages: [
              {
                role: 'system',
                content: `${systemPrompt}\nIf an action is needed, choose one tool from [${TOOLS.map((t) => t.name).join(', ')}] or "reply_only", and return JSON: {"tool": string, "args": object, "reply": string}.`,
              },
              { role: 'system', content: contextSummary },
              ...historyMsgs,
              { role: 'user', content: wrapUntrustedData('user_chat_message', text) },
            ],
          },
          jsonFallbackSchema,
          1,
        );
        if (fallbackRes.data.tool !== 'reply_only') {
          const out = await this.executeTool(fallbackRes.data.tool, fallbackRes.data.args, session);
          finalReply = `${fallbackRes.data.reply ? `${fallbackRes.data.reply}\n` : ''}${JSON.stringify(out)}`;
        } else {
          finalReply = fallbackRes.data.reply;
        }
      } catch {
        finalReply =
          'Could not reach an AI provider right now. Check Settings -> LLM Providers and try again.';
      }
    }

    if (!finalReply) {
      finalReply = 'Done.';
    }

    const now = new Date().toISOString();
    session.history.push({ role: 'user', content: text, ts: now });
    session.history.push({ role: 'assistant', content: finalReply, ts: now });
    this.saveSession(session);

    return finalReply;
  }
}
