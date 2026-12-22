import {
  type ClassifiedIntentItem,
  type ConversationIntent,
  type ConversationMessage,
  type IntentClassification,
  type Proposal,
  type ReferenceResolution,
  type ShownListItem,
  intentClassificationSchema,
} from '@jobpilot/shared';
import type { LlmService } from '@jobpilot/llm';

const PURE_PRAISE_OR_SMALL_TALK_RE =
  /^(?:nice|cool|awesome|great|sweet|neat|good|thanks|thank\s+you|thx|ty|haha|lol|oh\s+nice|ok\s+cool|sounds\s+nice|appreciate\s+it|gotcha|hmm|interesting|wow|amazing|perfect)[.!\s]*$/i;

const BARE_AFFIRMATIVE_RE =
  /^(?:yes|y|yeah|yep|yup|ok|okay|sure|go|go\s+ahead|go\s+for\s+it|yes\s+go\s+for\s+it|do\s+it|sounds\s+good|please\s+do|send\s+it|apply)[.!\s]*$/i;

const PAUSE_STOP_RE =
  /^(?:stop|wait|hold\s+on|hold\s+it|pause|cancel|stop\s+everything|don['’]?t\s+send|abort)[.!\s]*$/i;

export function isPurePraiseOrSmallTalk(text: string): boolean {
  return PURE_PRAISE_OR_SMALL_TALK_RE.test(text.trim());
}

export function isBareAffirmative(text: string): boolean {
  const clean = text.trim();
  if (isPurePraiseOrSmallTalk(clean)) return false;
  return BARE_AFFIRMATIVE_RE.test(clean);
}

function extractExplicitReferences(text: string): string[] {
  const lower = text.toLowerCase();
  const refs: string[] = [];

  if (/\b(?:both|both\s+of\s+(?:them|those))\b/i.test(lower)) refs.push('both');
  if (/\b(?:all\s+of\s+(?:them|those)|all)\b/i.test(lower)) refs.push('all');
  if (/\bfirst\s+two\b|\btop\s+2\b|\btop\s+two\b|\b1\s*(?:and|&|,)\s*2\b/i.test(lower)) {
    refs.push('first_two');
  }
  if (/\b(?:first\s+one|the\s+first|#?1\b)\b/i.test(lower) && !refs.includes('first_two')) {
    refs.push('1');
  }
  if (/\b(?:second\s+one|the\s+second|#?2\b)\b/i.test(lower) && !refs.includes('first_two')) {
    refs.push('2');
  }
  if (/\b(?:third\s+one|the\s+third|#?3\b)\b/i.test(lower)) {
    refs.push('3');
  }
  if (/\b(?:that\s+one|this\s+one|the\s+last\s+one|\bit\b)\b/i.test(lower)) {
    refs.push('this');
  }

  return refs;
}

function extractResumeHint(text: string): string | null {
  const m = text.match(
    /\b(?:use|with|switch\s+to)\s+(?:the\s+|my\s+)?([a-z0-9_+.-]{2,28})\s+(?:one|resume|cv)\b/i,
  );
  return m?.[1] ? m[1].trim() : null;
}

function deterministicClassify(text: string): ClassifiedIntentItem[] {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const intents: ClassifiedIntentItem[] = [];
  const refs = extractExplicitReferences(trimmed);
  const resumeHint = extractResumeHint(trimmed);

  if (PAUSE_STOP_RE.test(trimmed)) {
    return [{ intent: 'pause_stop', confidence: 0.98, references: refs, isBareAffirmative: false }];
  }

  if (isPurePraiseOrSmallTalk(trimmed)) {
    return [{ intent: 'small_talk', confidence: 0.95, references: [], isBareAffirmative: false }];
  }

  if (/\b(?:from\s+now\s+on|always\s+apply|automatically\s+apply|auto[- ]?send|standing\s+rule)\b/i.test(lower)) {
    intents.push({
      intent: 'standing_instruction',
      confidence: 0.9,
      references: refs,
      isBareAffirmative: false,
    });
  }

  if (/\b(?:skip|pass|ignore|not\s+interested|reject|too\s+senior|wrong\s+field)\b/i.test(lower)) {
    const reasonMatch = trimmed.match(/(?:because|—|-)\s*(.+)$/i);
    intents.push({
      intent: 'skip',
      confidence: 0.88,
      references: refs,
      isBareAffirmative: false,
      reason: reasonMatch?.[1]?.trim() ?? null,
    });
  }

  if (
    resumeHint ||
    /\b(?:make\s+(?:it|the\s+summary)\s+shorter|emphasize|cover\s+letter|rewrite|trim|edit\s+summary|change\s+(?:the\s+)?resume|change\s+answer)\b/i.test(
      lower,
    )
  ) {
    intents.push({
      intent: 'modify',
      confidence: 0.86,
      references: refs,
      isBareAffirmative: false,
      resumeHint,
      modifyHint: trimmed,
    });
  }

  if (
    /\b(?:only\s+remote|ask\s+me\s+(?:first|before)|switch\s+to\s+(?:guarded|balanced)|daily\s+cap|location|threshold)\b/i.test(
      lower,
    ) &&
    !intents.some((i) => i.intent === 'standing_instruction')
  ) {
    intents.push({
      intent: 'settings_change',
      confidence: 0.84,
      references: refs,
      isBareAffirmative: false,
    });
  }

  if (/\b(?:status|how\s+many|what\s+happened|any\s+updates?|progress)\b/i.test(lower)) {
    intents.push({
      intent: 'status',
      confidence: 0.82,
      references: [],
      isBareAffirmative: false,
    });
  }

  if (/\b(?:details?|tell\s+me\s+more|show\s+more|full\s+info|card)\b/i.test(lower)) {
    intents.push({
      intent: 'details',
      confidence: 0.85,
      references: refs,
      isBareAffirmative: false,
    });
  }

  if (
    /\?$/.test(trimmed) ||
    /^(?:what|why|how|who|where|when|does|is|are|can)\b/i.test(lower)
  ) {
    intents.push({
      intent: 'question',
      confidence: 0.82,
      references: refs,
      isBareAffirmative: false,
      questionText: trimmed,
    });
  }

  if (isBareAffirmative(trimmed)) {
    intents.push({
      intent: 'approve',
      confidence: 0.9,
      references: [],
      isBareAffirmative: true,
    });
  } else if (/\b(?:apply|submit|send\s+(?:it|them|that|email)|go\s+ahead\s+with)\b/i.test(lower)) {
    intents.push({
      intent: 'approve',
      confidence: 0.88,
      references: refs,
      isBareAffirmative: false,
      resumeHint,
    });
  }

  if (intents.length === 0) {
    intents.push({
      intent: 'small_talk',
      confidence: 0.6,
      references: [],
      isBareAffirmative: false,
    });
  }

  return intents;
}

/**
 * Classifies a natural-language user message into one or more typed intents.
 * Uses the configured LLM when provided, falling back to deterministic parsing on error/timeout.
 * Praise/small talk is ALWAYS guarded in code so it can never be converted into approval.
 */
export async function classifyUserMessageIntents(params: {
  message: string;
  openProposals: readonly Proposal[];
  lastAssistantTopic?: string | null;
  lastShownItems?: readonly ShownListItem[];
  recentMessages?: readonly ConversationMessage[];
  llm?: LlmService | null;
  localOnlyMode?: boolean;
}): Promise<IntentClassification> {
  const clean = params.message.trim();

  // Hard code guards before any LLM call
  if (PAUSE_STOP_RE.test(clean)) {
    return {
      intents: [{ intent: 'pause_stop', confidence: 0.99, references: [], isBareAffirmative: false }],
      source: 'fallback',
    };
  }
  if (isPurePraiseOrSmallTalk(clean)) {
    return {
      intents: [{ intent: 'small_talk', confidence: 0.99, references: [], isBareAffirmative: false }],
      source: 'fallback',
    };
  }

  if (!params.llm) {
    return {
      intents: deterministicClassify(clean),
      source: 'fallback',
    };
  }

  const prompt = [
    'Classify the user message into one or more intents for a job-application assistant.',
    'Allowed intents: approve, modify, skip, reject, question, details, settings_change, standing_instruction, status, pause_stop, small_talk.',
    'Rules:',
    '- Return JSON: { "intents": [{ "intent": string, "confidence": number, "references": string[], "isBareAffirmative": boolean, "reason": string|null, "modifyHint": string|null, "resumeHint": string|null, "questionText": string|null }] }.',
    '- A single message may contain multiple intents (e.g., skip one + approve another + modify resume).',
    '- Praise or casual reaction ("nice", "cool", "thanks") is small_talk, NEVER approve.',
    '- Set isBareAffirmative=true ONLY for bare yes/ok/go/sure without naming a specific item.',
    `Last assistant topic: ${params.lastAssistantTopic ?? 'none'}`,
    `Open proposals: ${JSON.stringify(
      params.openProposals.map((p) => ({
        id: p.id,
        actionKind: p.actionKind,
        summary: p.summary,
        jobIds: p.jobIds,
      })),
    )}`,
    `Last shown items: ${JSON.stringify(params.lastShownItems ?? [])}`,
    `Recent messages: ${JSON.stringify(
      (params.recentMessages ?? []).slice(-6).map((m) => ({ role: m.role, text: m.text.slice(0, 200) })),
    )}`,
    `User message: ${JSON.stringify(clean)}`,
  ].join('\n');

  try {
    const res = await params.llm.complete({
      messages: [
        { role: 'system', content: 'Output valid JSON matching the requested intent schema only.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0,
      maxTokens: 400,
      jsonMode: true,
      localOnlyMode: params.localOnlyMode,
    });
    const stripped = res.content
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const raw = JSON.parse(stripped) as { intents?: unknown };
    const parsed = intentClassificationSchema.safeParse({
      intents: raw.intents,
      source: 'llm',
    });
    if (!parsed.success) {
      return { intents: deterministicClassify(clean), source: 'fallback' };
    }
    // Enforce code-level safety: pure praise never approves
    const guarded = parsed.data.intents.map((item) => {
      if (item.intent === 'approve' && isPurePraiseOrSmallTalk(clean)) {
        return { ...item, intent: 'small_talk' as ConversationIntent, isBareAffirmative: false };
      }
      if (item.intent === 'approve' && isBareAffirmative(clean)) {
        return { ...item, isBareAffirmative: true };
      }
      return item;
    });
    return { intents: guarded, source: 'llm' };
  } catch {
    return { intents: deterministicClassify(clean), source: 'fallback' };
  }
}

function buildClarifyQuestion(proposals: readonly Proposal[]): string {
  if (proposals.length === 2) {
    return `Both of those, or just one (${proposals[0]!.summary} vs ${proposals[1]!.summary})?`;
  }
  const labels = proposals.slice(0, 3).map((p, i) => `${i + 1}. ${p.summary}`);
  return `Which one did you mean? ${labels.join(' | ')}`;
}

/**
 * Resolves which open proposal(s) / job(s) a user's intent refers to, enforcing strict
 * ambiguity rules so bare "yes"/"ok"/"go" never executes the wrong or multiple actions.
 */
export function resolveProposalReferences(params: {
  message: string;
  intent: ClassifiedIntentItem;
  openProposals: readonly Proposal[];
  lastShownItems?: readonly ShownListItem[];
  lastAssistantTopic?: string | null;
  lastAssistantProposalIds?: readonly string[];
}): ReferenceResolution {
  const { message, intent, openProposals } = params;
  const lastShown = params.lastShownItems ?? [];
  const lastProps = params.lastAssistantProposalIds ?? [];
  const lower = message.toLowerCase();

  if (intent.intent === 'small_talk' || isPurePraiseOrSmallTalk(message)) {
    return {
      status: 'not_approval',
      proposalIds: [],
      jobIds: [],
      clarifyingQuestion: null,
      reason: 'small_talk_never_approves',
    };
  }

  if (openProposals.length === 0) {
    return {
      status: 'none',
      proposalIds: [],
      jobIds: [],
      clarifyingQuestion: null,
      reason: 'no_open_proposals',
    };
  }

  // Strict bare affirmative check ("yes", "ok", "go")
  if (intent.intent === 'approve' && intent.isBareAffirmative) {
    if (openProposals.length === 1) {
      const only = openProposals[0]!;
      const nonProposalTopics = new Set(['question', 'small_talk', 'status', 'digest', 'details']);
      const topicIsNonProposal =
        Boolean(params.lastAssistantTopic) &&
        nonProposalTopics.has(params.lastAssistantTopic!);
      const topicIsProposal =
        !topicIsNonProposal &&
        (params.lastAssistantTopic === 'proposal' ||
          params.lastAssistantTopic === 'modify_confirm' ||
          lastProps.includes(only.id));
      if (topicIsProposal) {
        return {
          status: 'resolved',
          proposalIds: [only.id],
          jobIds: only.jobIds,
          clarifyingQuestion: null,
          reason: 'single_open_proposal_in_context',
        };
      }
      return {
        status: 'clarify',
        proposalIds: [],
        jobIds: [],
        clarifyingQuestion: `Just checking — do you want me to go ahead with: ${only.summary}?`,
        reason: 'last_message_not_about_proposal',
      };
    }

    return {
      status: 'clarify',
      proposalIds: [],
      jobIds: [],
      clarifyingQuestion: buildClarifyQuestion(openProposals),
      reason: 'multiple_open_proposals',
    };
  }

  // Positional / bulk matching
  const matchedProposals = new Set<Proposal>();
  const refs = intent.references ?? [];

  if (refs.includes('all') || refs.includes('both')) {
    const slice = refs.includes('both') ? openProposals.slice(0, 2) : openProposals;
    for (const p of slice) matchedProposals.add(p);
  }
  if (refs.includes('first_two')) {
    for (const p of openProposals.slice(0, 2)) matchedProposals.add(p);
  }
  for (const r of refs) {
    if (/^\d+$/.test(r)) {
      const num = Number(r);
      const shown = lastShown.find((s) => s.number === num);
      if (shown) {
        const byProp = shown.proposalId
          ? openProposals.find((p) => p.id === shown.proposalId)
          : openProposals.find((p) => p.jobIds.includes(shown.jobId));
        if (byProp) matchedProposals.add(byProp);
      } else if (openProposals[num - 1]) {
        matchedProposals.add(openProposals[num - 1]!);
      }
    }
  }

  // Company / title fuzzy match against open proposals & lastShown items
  if (matchedProposals.size === 0) {
    for (const p of openProposals) {
      const summaryWords = p.summary
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !/^(with|from|that|this|resume|submit|send|email|role|engineer|senior|apply|tailor)$/.test(w));
      if (summaryWords.some((w) => lower.includes(w))) {
        matchedProposals.add(p);
      }
    }
  }
  if (matchedProposals.size === 0) {
    for (const item of lastShown) {
      const companyNorm = item.company.toLowerCase().trim();
      if (companyNorm.length >= 3 && lower.includes(companyNorm)) {
        const hit = openProposals.find(
          (p) => (item.proposalId && p.id === item.proposalId) || p.jobIds.includes(item.jobId),
        );
        if (hit) matchedProposals.add(hit);
      }
    }
  }

  // Pronoun fallback ("that one", "it", "this one")
  if (matchedProposals.size === 0 && refs.includes('this')) {
    if (lastProps.length === 1) {
      const hit = openProposals.find((p) => p.id === lastProps[0]);
      if (hit) matchedProposals.add(hit);
    } else if (openProposals.length === 1) {
      matchedProposals.add(openProposals[0]!);
    }
  }

  if (matchedProposals.size > 0) {
    const list = Array.from(matchedProposals);
    return {
      status: 'resolved',
      proposalIds: list.map((p) => p.id),
      jobIds: Array.from(new Set(list.flatMap((p) => p.jobIds))),
      clarifyingQuestion: null,
      reason: 'explicit_reference_match',
    };
  }

  return {
    status: 'clarify',
    proposalIds: [],
    jobIds: [],
    clarifyingQuestion: buildClarifyQuestion(openProposals),
    reason: 'ambiguous_reference',
  };
}
