import type {
  ConversationMessage,
  Job,
  Proposal,
  Resume,
  TailoredContent,
} from '@jobpilot/shared';
import { NotFoundError, ValidationError, sanitizePlainPhoneText } from '@jobpilot/shared';
import type { ServerContext } from './context.js';
import type { HybridSearchScope } from './hybrid-search.js';

export interface ModifyDirectives {
  resumeHint: string | null;
  shorterSummary: boolean;
  emphasizeSkills: string[];
  addCoverLetter: boolean;
  answerOverrides: Record<string, string>;
}

export interface ApplyProposalEditInput {
  proposalId: string;
  instruction: string;
  resumeId?: string;
  resumeHint?: string;
  shorterSummary?: boolean;
  emphasizeSkills?: string[];
  addCoverLetter?: boolean;
  answerOverrides?: Record<string, string>;
  saveAnswersToBank?: boolean;
  alreadyAuthorized?: boolean;
  baseUrl?: string;
}

export interface ApplyProposalEditResult {
  proposal: Proposal;
  tailoredDocumentId: string | null;
  resume: Resume;
  coverLetterAdded: boolean;
  previewUrl: string;
  changeSummary: string;
  replyText: string;
  askToProceed: boolean;
  changes: string[];
  message: ConversationMessage;
}

export interface AnswerQuestionInput {
  question: string;
  threadKey?: string;
  scope?: HybridSearchScope;
  company?: string;
  jobId?: string;
  proposalId?: string;
  itemNumber?: number;
}

export interface AnswerQuestionResult {
  replyText: string;
  fromJobsData: string[];
  fromWeb: Array<{ title: string; url: string; snippet: string }>;
  webSources: string[];
  webStatus: string;
  companySaved: string | null;
  message: ConversationMessage;
}

function getDashboardBaseUrl(explicit?: string): string {
  return (explicit ?? process.env.JOBPILOT_PUBLIC_URL ?? 'http://127.0.0.1:4310').replace(
    /\/+$/,
    '',
  );
}

export function buildTailoredPreviewUrl(jobId: string, baseUrl?: string): string {
  return `${getDashboardBaseUrl(baseUrl)}/jobs/${encodeURIComponent(jobId)}#tailored-preview`;
}

function splitSkillList(raw: string): string[] {
  return raw
    .split(/,|\band\b|\+/i)
    .map((s) => s.replace(/[.!?;:]+$/g, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 40)
    .slice(0, 6);
}

export function parseModifyDirectives(text: string): ModifyDirectives {
  const clean = text.trim();

  // Resume hint: "use the ML one", "switch to my AI engineer resume", "with the backend cv"
  let resumeHint: string | null = null;
  const resumeMatch = clean.match(
    /\b(?:use|with|switch\s+to|try)\s+(?:the\s+|my\s+)?([a-z0-9_+.\- ]{2,32}?)\s+(?:one|resume|cv)\b/i,
  );
  if (resumeMatch?.[1]) {
    resumeHint = resumeMatch[1].trim();
  }

  // Shorter summary
  const shorterSummary =
    /\b(?:make\s+(?:it|the\s+summary|summary)\s+(?:shorter|concise|briefer|tighter)|shorter\s+summary|trim\s+(?:it|the\s+summary|summary)|condense\s+(?:it|the\s+summary|summary))\b/i.test(
      clean,
    );

  // Emphasize skills / topics
  const emphasizeSkills: string[] = [];
  const emphMatch = clean.match(
    /\b(?:emphasize|emphasise|highlight|focus\s+on|lead\s+with|push)\s+([^.;!\n]{2,80})/i,
  );
  if (emphMatch?.[1]) {
    const cleaned = emphMatch[1]
      .replace(
        /\s+\b(?:and\s+(?:make|write|add|use|switch|keep|trim|send|apply)|then\s+|first\b).*$/i,
        '',
      )
      .trim();
    for (const s of splitSkillList(cleaned)) {
      if (!emphasizeSkills.some((x) => x.toLowerCase() === s.toLowerCase())) {
        emphasizeSkills.push(s);
      }
    }
  }

  // Cover letter request
  const addCoverLetter = /\bcover\s+letter\b/i.test(clean);

  // Answer overrides: "set Notice Period to 30 days", "change Expected CTC to 18 LPA"
  const answerOverrides: Record<string, string> = {};
  const setPattern =
    /\b(?:set|change|update)\s+(?:my\s+|the\s+)?([a-zA-Z][a-zA-Z0-9\s/_-]{1,40}?)\s+(?:answer\s+)?to\s+([^.;,\n]{1,120})/gi;
  for (const m of clean.matchAll(setPattern)) {
    const field = m[1]?.trim();
    const val = m[2]?.trim();
    if (!field || !val) continue;
    if (/^(?:the\s+)?(?:ml|ai|backend|frontend|fullstack|data|pm)?\s*(?:one|resume|cv)$/i.test(val)) {
      continue;
    }
    if (/^(?:resume|cv|summary)$/i.test(field)) continue;
    answerOverrides[field] = val;
  }

  return {
    resumeHint,
    shorterSummary,
    emphasizeSkills,
    addCoverLetter,
    answerOverrides,
  };
}

export function findResumeByHint(resumes: readonly Resume[], hint: string): Resume | null {
  const norm = hint.trim().toLowerCase();
  if (!norm) return null;

  // 1. Exact roleTag or label match
  const exact = resumes.find(
    (r) => r.roleTag.toLowerCase() === norm || r.label.toLowerCase() === norm,
  );
  if (exact) return exact;

  // 2. Substring match on roleTag, label, or filename
  const sub = resumes.find(
    (r) =>
      r.roleTag.toLowerCase().includes(norm) ||
      r.label.toLowerCase().includes(norm) ||
      r.filename.toLowerCase().includes(norm),
  );
  if (sub) return sub;

  // 3. Token overlap match
  const tokens = norm.split(/[^a-z0-9+#]+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;
  let best: { resume: Resume; score: number } | null = null;
  for (const r of resumes) {
    const hay = `${r.roleTag} ${r.label} ${r.filename}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 1;
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { resume: r, score };
    }
  }
  return best?.resume ?? null;
}

function truncateSentenceBoundary(text: string, maxChars: number): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= maxChars) return trimmed;
  const slice = trimmed.slice(0, maxChars);
  const lastPeriod = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (lastPeriod >= Math.floor(maxChars * 0.45)) {
    return slice.slice(0, lastPeriod + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trim()}...`;
}

export function trimSummaryLines(
  content: TailoredContent,
  maxLines = 2,
): { content: TailoredContent; trimmed: boolean } {
  const orig = content.summary;
  const sliced = orig.slice(0, maxLines).map((item) => ({
    ...item,
    text: truncateSentenceBoundary(item.text, 190),
  }));
  const trimmed =
    orig.length > maxLines || sliced.some((item, idx) => item.text !== orig[idx]?.text);
  return {
    content: {
      ...content,
      summary: sliced,
    },
    trimmed,
  };
}

function countSkillHits(text: string, skills: readonly string[]): number {
  const lower = text.toLowerCase();
  let hits = 0;
  for (const skill of skills) {
    const s = skill.trim().toLowerCase();
    if (!s) continue;
    if (lower.includes(s)) hits += 1;
  }
  return hits;
}

export function promoteBulletsBySkills(
  content: TailoredContent,
  skills: readonly string[],
): { content: TailoredContent; promotedCount: number } {
  if (skills.length === 0) return { content, promotedCount: 0 };
  let promotedCount = 0;

  const reorder = <T extends { text: string; factIds: string[] }>(items: readonly T[]): T[] => {
    const indexed = items.map((item, idx) => ({
      item,
      idx,
      hits: countSkillHits(item.text, skills),
    }));
    indexed.sort((a, b) => b.hits - a.hits || a.idx - b.idx);
    for (let i = 0; i < indexed.length; i += 1) {
      if (indexed[i]!.idx !== i && indexed[i]!.hits > 0) promotedCount += 1;
    }
    return indexed.map((x) => x.item);
  };

  return {
    content: {
      ...content,
      experience: content.experience.map((exp) => ({
        ...exp,
        bullets: reorder(exp.bullets),
      })),
      projects: content.projects.map((proj) => ({
        ...proj,
        bullets: reorder(proj.bullets),
      })),
    },
    promotedCount,
  };
}

function resumeDisplayName(resume: Resume): string {
  return resume.label?.trim() || resume.roleTag?.trim() || resume.filename;
}

export async function applyProposalEdit(
  ctx: ServerContext,
  input: ApplyProposalEditInput,
): Promise<ApplyProposalEditResult> {
  const proposal = ctx.repos.conversation.getProposal(input.proposalId);
  if (!proposal) {
    throw new NotFoundError(`Proposal ${input.proposalId} not found`);
  }
  if (proposal.status !== 'open') {
    throw new ValidationError(`Proposal ${proposal.id} is ${proposal.status} and cannot be edited.`);
  }
  if (proposal.jobIds.length === 0) {
    throw new ValidationError(`Proposal ${proposal.id} has no target job to edit.`);
  }

  const job: Job | null = ctx.repos.jobs.getById(proposal.jobIds[0]!);
  if (!job) {
    throw new NotFoundError(`Target job ${proposal.jobIds[0]} not found`);
  }

  const parsed = parseModifyDirectives(input.instruction);
  const effectiveResumeHint = input.resumeHint ?? parsed.resumeHint;
  const effectiveShorter = input.shorterSummary ?? parsed.shorterSummary;
  const effectiveSkills = Array.from(
    new Set([...(input.emphasizeSkills ?? []), ...parsed.emphasizeSkills]),
  );
  const effectiveCoverLetter = input.addCoverLetter ?? parsed.addCoverLetter;
  const effectiveAnswers: Record<string, string> = {
    ...parsed.answerOverrides,
    ...(input.answerOverrides ?? {}),
  };

  const resumes = ctx.repos.profile.listResumes();
  if (resumes.length === 0) {
    throw new ValidationError('Upload a resume before editing a proposal.');
  }

  const changes: string[] = [];
  let resume: Resume | null = null;
  let resumeChanged = false;

  if (input.resumeId) {
    resume = resumes.find((r) => r.id === input.resumeId) ?? null;
    if (!resume) {
      changes.push(`couldn't find resume ${input.resumeId}, kept current resume`);
    }
  } else if (effectiveResumeHint) {
    resume = findResumeByHint(resumes, effectiveResumeHint);
    if (!resume) {
      changes.push(`couldn't find a resume matching "${effectiveResumeHint}", kept current resume`);
    }
  }

  if (!resume) {
    resume =
      (proposal.resumeId ? resumes.find((r) => r.id === proposal.resumeId) : null) ??
      resumes.find((r) => r.isDefault) ??
      resumes[0]!;
  } else if (resume.id !== proposal.resumeId) {
    resumeChanged = true;
    changes.push(`switched to ${resumeDisplayName(resume)}`);
  }

  const profile = ctx.repos.profile.getProfile();
  const confirmedFacts = ctx.repos.profile
    .listFacts(undefined, { confirmedOnly: true })
    .map(({ embedding: _e, ...rest }) => rest);

  let tailoredDoc = ctx.repos.jobs.getLatestTailoredDocument(job.id);
  const needRegenerate =
    resumeChanged ||
    effectiveShorter ||
    effectiveSkills.length > 0 ||
    !tailoredDoc ||
    tailoredDoc.resumeId !== resume.id ||
    tailoredDoc.isStale;

  if (needRegenerate) {
    const res = await ctx.tailorService.tailorForJob({
      job,
      resume,
      profile,
      allFacts: confirmedFacts,
    });
    tailoredDoc = { ...res.document, isStale: false };
    if (!resumeChanged) {
      changes.push(`regenerated tailored resume with ${resumeDisplayName(resume)}`);
    }
  }

  if (tailoredDoc) {
    let nextContent = tailoredDoc.content;
    let contentModified = false;

    if (effectiveShorter) {
      const trimmed = trimSummaryLines(nextContent, 2);
      nextContent = trimmed.content;
      if (trimmed.trimmed || nextContent.summary.length <= 2) {
        contentModified = true;
        changes.push('trimmed the summary to 2 short lines');
      }
    }

    if (effectiveSkills.length > 0) {
      const promoted = promoteBulletsBySkills(nextContent, effectiveSkills);
      nextContent = promoted.content;
      contentModified = true;
      changes.push(
        promoted.promotedCount > 0
          ? `moved ${effectiveSkills.join(', ')} bullets to the top`
          : `focused on ${effectiveSkills.join(', ')} (kept strictly grounded facts)`,
      );
    }

    if (contentModified) {
      const updatedDoc = ctx.repos.jobs.updateTailoredDocument(tailoredDoc.id, {
        content: nextContent,
      });
      if (updatedDoc) tailoredDoc = updatedDoc;
    }
  }

  let coverLetterAdded = false;
  let coverLetterPdfPath: string | null =
    typeof proposal.payload.coverLetterPdfPath === 'string'
      ? proposal.payload.coverLetterPdfPath
      : null;
  let coverLetterPlainText: string | null =
    typeof proposal.payload.coverLetterPlainText === 'string'
      ? proposal.payload.coverLetterPlainText
      : null;

  if (effectiveCoverLetter) {
    const companyRecord = ctx.repos.contacts.getCompanyByName(job.company);
    const cl = await ctx.tailorService.generateCoverLetter({
      job,
      resume,
      profile,
      allFacts: confirmedFacts,
      companyContext: companyRecord?.contextFacts ?? [],
    });
    coverLetterAdded = true;
    coverLetterPdfPath = cl.coverLetterPdfPath;
    coverLetterPlainText = cl.plainText.slice(0, 1200);
    changes.push(
      cl.validationStatus === 'passed'
        ? 'added a grounded cover letter'
        : 'drafted a cover letter (needs review)',
    );
  }

  const nextAnswers: Record<string, string> = { ...proposal.answers };
  const updatedAnswerFields: string[] = [];
  for (const [field, value] of Object.entries(effectiveAnswers)) {
    nextAnswers[field] = value;
    updatedAnswerFields.push(field);
    if (input.saveAnswersToBank) {
      const existing = ctx.repos.answers.findExact(field);
      if (existing) {
        ctx.repos.answers.update(existing.id, { answerText: value });
      } else {
        ctx.repos.answers.create({ questionText: field, answerText: value, factIds: [] });
      }
    }
  }
  if (updatedAnswerFields.length > 0) {
    changes.push(`updated answer for ${updatedAnswerFields.join(', ')}`);
  }

  if (changes.length === 0) {
    changes.push(`refreshed the draft with ${resumeDisplayName(resume)}`);
  }

  const updatedProposal = ctx.repos.conversation.updateProposal(proposal.id, {
    resumeId: resume.id,
    answers: nextAnswers,
    payload: {
      ...proposal.payload,
      ...(tailoredDoc ? { tailoredDocumentId: tailoredDoc.id } : {}),
      ...(coverLetterPdfPath ? { coverLetterPdfPath } : {}),
      ...(coverLetterPlainText ? { coverLetterPlainText } : {}),
      ...(effectiveSkills.length > 0 ? { emphasizedSkills: effectiveSkills } : {}),
      ...(effectiveShorter ? { shorterSummary: true } : {}),
      lastEditedAt: new Date().toISOString(),
    },
    summary: sanitizePlainPhoneText(
      `Apply to ${job.title} at ${job.company} using ${resumeDisplayName(resume)}`,
    ),
  });
  if (!updatedProposal) {
    throw new NotFoundError(`Proposal ${proposal.id} disappeared during update`);
  }

  const previewUrl = buildTailoredPreviewUrl(job.id, input.baseUrl);
  const askToProceed = !input.alreadyAuthorized;
  const changeSummary = sanitizePlainPhoneText(
    `Updated for ${job.title} at ${job.company}: ${changes.join('; ')}.`,
  );
  // Keep previewUrl verbatim (do not run UUID redaction over the clickable dashboard URL).
  const replyText = askToProceed
    ? `${changeSummary} Preview: ${previewUrl} Want me to go ahead and apply?`
    : `${changeSummary} Preview: ${previewUrl} Continuing with your application now.`;

  const message = ctx.repos.conversation.appendMessage({
    threadKey: proposal.threadKey,
    role: 'assistant',
    text: replyText,
    topic: askToProceed ? 'modify_confirm' : 'applying',
    proposalIds: [proposal.id],
  });

  return {
    proposal: updatedProposal,
    tailoredDocumentId: tailoredDoc?.id ?? null,
    resume,
    coverLetterAdded,
    previewUrl,
    changeSummary,
    replyText,
    askToProceed,
    changes,
    message,
  };
}

export async function answerJobOrCompanyQuestion(
  ctx: ServerContext,
  input: AnswerQuestionInput,
): Promise<AnswerQuestionResult> {
  const threadKey = input.threadKey ?? 'imessage:primary';
  let resolvedJobId = input.jobId;
  let resolvedCompany = input.company;

  if (!resolvedJobId && input.proposalId) {
    const prop = ctx.repos.conversation.getProposal(input.proposalId);
    if (prop?.jobIds[0]) resolvedJobId = prop.jobIds[0];
  }

  if (!resolvedJobId && input.itemNumber !== undefined) {
    const state = ctx.repos.conversation.getState(threadKey);
    const shown = state.lastShownItems.find((i) => i.number === input.itemNumber);
    if (shown) {
      resolvedJobId = shown.jobId;
      resolvedCompany = resolvedCompany ?? shown.company;
    }
  }

  if (resolvedJobId && !resolvedCompany) {
    const job = ctx.repos.jobs.getById(resolvedJobId);
    if (job) resolvedCompany = job.company;
  }

  const out = await ctx.hybridSearch.search({
    question: input.question,
    scope: input.scope ?? 'auto',
    company: resolvedCompany,
    jobId: resolvedJobId,
  });

  const companyNotes: string[] = [];
  if (resolvedCompany) {
    const saved = ctx.repos.contacts.getCompanyByName(resolvedCompany);
    if (saved) {
      for (const cf of saved.contextFacts.slice(0, 2)) {
        companyNotes.push(`${cf.text} (${cf.sourceUrl})`);
      }
    }
  }

  const lines: string[] = [];
  if (out.fromJobsData.length > 0) {
    lines.push('From your jobs data:');
    for (const item of out.fromJobsData.slice(0, 3)) {
      lines.push(`- ${item}`);
    }
  } else if (companyNotes.length > 0) {
    lines.push('From your saved company notes:');
    for (const note of companyNotes) {
      lines.push(`- ${note}`);
    }
  }

  const webSources = out.fromWeb.map((h) => h.url);
  if (out.fromWeb.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('From the web:');
    for (const hit of out.fromWeb.slice(0, 3)) {
      lines.push(`- ${hit.title}: ${truncateSentenceBoundary(hit.snippet, 160)} (${hit.url})`);
    }
  } else if (out.webWarning) {
    lines.push(out.webWarning);
  }

  const replyText = sanitizePlainPhoneText(
    lines.join('\n').trim() || "I didn't find anything on that yet in your jobs data or the web.",
  ).slice(0, 1400);

  // Explicitly mark topic='question' with empty proposalIds so a bare "yes" after Q&A asks for clarification.
  const message = ctx.repos.conversation.appendMessage({
    threadKey,
    role: 'assistant',
    text: replyText,
    topic: 'question',
    proposalIds: [],
  });

  return {
    replyText,
    fromJobsData: out.fromJobsData,
    fromWeb: out.fromWeb,
    webSources,
    webStatus: out.webStatus,
    companySaved: out.companySaved ?? null,
    message,
  };
}
