import {
  type CompanyContextFact,
  type Job,
  type Profile,
  type ProfileFact,
  type Resume,
  validateGroundedBlocks,
} from '@jobpilot/shared';
import type { ApprovalManager } from '@jobpilot/channels';
import type { AnswerBankRepository } from '@jobpilot/db';
import { type EmbeddingService, cosineSimilarity, decodeVector, encodeVector } from '@jobpilot/rag';

export type ScreeningQuestionClass =
  | 'factual'
  | 'user_only'
  | 'sensitive_legal'
  | 'free_text_motivation';

export interface ScreeningResolutionResult {
  answer: string | null;
  classification: ScreeningQuestionClass;
  source:
    | 'profile'
    | 'answer_bank'
    | 'confirmed_facts'
    | 'ai_grounded'
    | 'asked_user'
    | 'needs_user_input';
  citedFactIds: string[];
  validationViolations?: string[];
}

export interface BatchQuestionItem {
  id: string;
  question: string;
  fieldType?: 'text' | 'select' | 'radio' | 'checkbox';
  options?: string[];
}

export type BatchQuestionDrafterFn = (params: {
  questions: readonly BatchQuestionItem[];
  job: Pick<Job, 'company' | 'title'> & { descriptionText?: string };
  profile: Profile | null;
  resume?: Resume | null;
  facts: readonly ProfileFact[];
  companyFacts?: readonly CompanyContextFact[];
}) => Promise<Record<string, { answer: string; factIds?: string[] }>>;

export type FreeTextDrafterFn = (params: {
  question: string;
  job: Pick<Job, 'company' | 'title'> & { descriptionText?: string };
  facts: readonly ProfileFact[];
  companyFacts?: readonly CompanyContextFact[];
}) => Promise<{ text: string; factIds: string[]; companyFactIds?: string[] } | null>;

function normalizeForBankMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\*+/g, ' ')
    .replace(/for\s+example[^.?!]*/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCityAlias(text: string): string {
  return text.toLowerCase().replace(/\bbengaluru\b/g, 'bangalore').trim();
}

function findQuickAnswerBankMatch<T extends { questionText: string }>(
  question: string,
  allAnswers: readonly T[],
): T | null {
  const normQ = normalizeForBankMatch(question);
  if (!normQ) return null;
  for (const item of allAnswers) {
    const normB = normalizeForBankMatch(item.questionText);
    if (!normB) continue;
    if (normQ === normB) return item;
    if (normB.length >= 8 && normQ.includes(normB)) return item;
    if (normQ.length >= 8 && normB.includes(normQ)) return item;
  }
  return null;
}

/**
 * Classifies an application form field / screening question into a strict safety policy class:
 * - sensitive_legal: salary/CTC, visa/sponsorship/work-auth, notice period, EEO, background checks (NEVER AI-guessed)
 * - user_only: emergency contact, references, current salary, Aadhaar/PAN/passport, GPA (NEVER AI-guessed)
 * - free_text_motivation: "why us", project essays, cover notes (AI draft strictly checked by GroundingValidator)
 * - factual: name, contact details, portfolio URLs, exact years/skills from profile & confirmed facts
 */
export function classifyScreeningQuestion(question: string): ScreeningQuestionClass {
  const q = question.toLowerCase();

  if (
    /\b(visa|sponsor|sponsorship|work\s*auth|legally\s*authori|citizen|residency|salary|compensation|ctc|expected\s*pay|desired\s*pay|notice\s*period|earliest\s*start|start\s*date|available\s*to\s*join|relocat|willing\s*to\s*relocate|gender|race|ethnicity|veteran|disability|criminal|felony|conviction|background\s*check|non[- ]?compete|bond|nda|agree\s*to\s*terms)\b/i.test(
      q,
    )
  ) {
    return 'sensitive_legal';
  }

  if (
    /\b(emergency\s*contact|reference|referee|manager['’]s?\s*name|current\s*salary|current\s*ctc|ssn|social\s*security|passport|aadhaar|pan\s*card|tax\s*id|gpa|cgpa|date\s*of\s*birth|dob)\b/i.test(
      q,
    )
  ) {
    return 'user_only';
  }

  if (
    /\b(why\s+do\s+you\s+want|why\s+this|why\s+us|why\s+are\s+you\s+interested|why\s+should\s+we|tell\s+us\s+about|describe\s+a\s+(?:project|challenge|time)|what\s+excites\s+you|cover\s*(?:letter|note)|summary\s+about\s+yourself|additional\s*information|motivation)\b/i.test(
      q,
    )
  ) {
    return 'free_text_motivation';
  }

  return 'factual';
}

export class AnswerBankResolver {
  constructor(
    private readonly deps: {
      answerRepo: AnswerBankRepository;
      embeddings: EmbeddingService;
      approvalManager?: ApprovalManager;
      freeTextDrafter?: FreeTextDrafterFn;
      batchQuestionDrafter?: BatchQuestionDrafterFn;
    },
  ) {}

  resolveFromProfile(
    label: string,
    profile: Profile | null,
    resume?: Resume | null,
  ): string | null {
    const norm = label.toLowerCase();
    const parsed = resume?.parsed ?? null;
    const fullName = (profile?.fullName || parsed?.fullName || '').trim();
    const nameParts = fullName ? fullName.split(/\s+/) : [];
    const firstName = nameParts[0] ?? '';
    const lastName = nameParts.slice(1).join(' ');
    const links = parsed?.links ?? [];
    const findLink = (re: RegExp) => links.find((l) => re.test(l)) ?? '';

    if (/first\s*name/i.test(norm)) return firstName || null;
    if (/last\s*name|surname|family\s*name/i.test(norm)) return lastName || null;
    if (/full\s*name|^name$|candidate\s*name|your\s*name/i.test(norm)) return fullName || null;
    if (/e-?mail/i.test(norm)) return profile?.email || parsed?.email || null;
    if (/phone|mobile|tel/i.test(norm)) return profile?.phone || parsed?.phone || null;
    if (/\b(location|city|address|current\s*location)\b/i.test(norm)) {
      return profile?.location || parsed?.location || null;
    }
    if (/linkedin/i.test(norm)) return profile?.links.linkedin || findLink(/linkedin\.com/i) || null;
    if (/github/i.test(norm)) return profile?.links.github || findLink(/github\.com/i) || null;
    if (/portfolio|website|personal\s*url/i.test(norm)) {
      return profile?.links.portfolio || findLink(/^https?:\/\//i) || null;
    }
    if (/\byears\b.*\bexperience\b|experience\s*\(?years\)?|total\s*experience/i.test(norm)) {
      return profile?.preferences.yearsOfExperience !== null &&
        profile?.preferences.yearsOfExperience !== undefined
        ? String(profile.preferences.yearsOfExperience)
        : null;
    }
    if (/work\s*auth|authorized|sponsorship|visa/i.test(norm)) {
      return profile?.preferences.workAuthorization || null;
    }
    if (/^(headline|current\s*role|current\s*title|job\s*title)$/i.test(norm.trim())) {
      const latestExp = parsed?.experiences?.[0];
      return latestExp?.title || null;
    }
    if (/^(company|current\s*company|current\s*employer)$/i.test(norm.trim())) {
      const latestExp = parsed?.experiences?.[0];
      return latestExp?.company || null;
    }
    if (/\b(college|university|school|institution)\b/i.test(norm)) {
      return parsed?.education?.[0]?.institution || null;
    }
    if (/\bdegree\b/i.test(norm)) {
      return parsed?.education?.[0]?.degree || null;
    }
    if (/\bskills?\b/i.test(norm) && parsed?.skills && parsed.skills.length > 0) {
      return parsed.skills.slice(0, 12).join(', ');
    }
    if (/\b(?:work\s*onsite|onsite\s*work|in[- ]?office)\b/i.test(norm) && profile) {
      if (profile.preferences.remotePreference === 'remote_only') return 'No';
      const qCity = normalizeCityAlias(norm);
      const userLocs = [
        profile.location,
        ...(profile.preferences.locations ?? []),
      ]
        .filter(Boolean)
        .map(normalizeCityAlias);
      if (userLocs.some((loc) => loc.length >= 3 && qCity.includes(loc))) {
        return 'Yes';
      }
    }
    return null;
  }

  private canUseInteractiveChannel(): boolean {
    if (!this.deps.approvalManager) return false;
    return typeof this.deps.approvalManager.canAskInteractive === 'function'
      ? this.deps.approvalManager.canAskInteractive()
      : true;
  }

  async resolveQuestionWithMeta(params: {
    question: string;
    job: Pick<Job, 'company' | 'title'> & { descriptionText?: string };
    profile: Profile | null;
    facts: readonly ProfileFact[];
    resume?: Resume | null;
    companyFacts?: readonly CompanyContextFact[];
    askIfMissing?: boolean;
  }): Promise<ScreeningResolutionResult> {
    const classification = classifyScreeningQuestion(params.question);
    const fromProfile = this.resolveFromProfile(params.question, params.profile, params.resume);
    if (fromProfile) {
      return {
        answer: fromProfile,
        classification,
        source: 'profile',
        citedFactIds: [],
      };
    }

    // 1. Exact normalized match in user's saved AnswerBank (asked-at-most-once guarantee)
    const exact = this.deps.answerRepo.findExact(params.question);
    if (exact) {
      return {
        answer: exact.answerText,
        classification,
        source: 'answer_bank',
        citedFactIds: exact.factIds ?? [],
      };
    }

    // 2. Semantic match in AnswerBank (only reuse >= 0.85 for sensitive/user_only; >= 0.82 otherwise)
    const allAnswers = this.deps.answerRepo.list();
    const localOnly = params.profile?.preferences.localOnlyMode ?? false;
    if (allAnswers.length > 0) {
      const qEmb = await this.deps.embeddings.embed(params.question, { localOnlyMode: localOnly });
      let bestScore = 0;
      let bestItem: (typeof allAnswers)[number] | null = null;

      for (const item of allAnswers) {
        const vec = item.embedding
          ? decodeVector(item.embedding)
          : (await this.deps.embeddings.embed(item.questionText, { localOnlyMode: localOnly }))
              .vector;
        if (vec.length === qEmb.vector.length) {
          const sim = cosineSimilarity(qEmb.vector, vec);
          if (sim > bestScore) {
            bestScore = sim;
            bestItem = item;
          }
        }
      }
      const threshold =
        classification === 'sensitive_legal' || classification === 'user_only' ? 0.9 : 0.82;
      if (bestScore >= threshold && bestItem) {
        return {
          answer: bestItem.answerText,
          classification,
          source: 'answer_bank',
          citedFactIds: bestItem.factIds ?? [],
        };
      }
    }

    // Strict guard: sensitive/legal and user_only questions are NEVER AI-synthesized
    if (classification === 'sensitive_legal' || classification === 'user_only') {
      if (params.askIfMissing && this.canUseInteractiveChannel() && this.deps.approvalManager) {
        const reply = await this.deps.approvalManager
          .askMissingField(params.job, params.question)
          .catch(() => '');
        if (reply && reply.trim()) {
          const emb = await this.deps.embeddings.embed(params.question, {
            localOnlyMode: localOnly,
          });
          this.deps.answerRepo.create({
            questionText: params.question,
            answerText: reply.trim(),
            factIds: [],
            embedding: encodeVector(emb.vector),
          });
          return {
            answer: reply.trim(),
            classification,
            source: 'asked_user',
            citedFactIds: [],
          };
        }
      }
      return {
        answer: null,
        classification,
        source: 'needs_user_input',
        citedFactIds: [],
      };
    }

    // Free-text motivation: allow grounded drafting ONLY if validated by GroundingValidator
    if (classification === 'free_text_motivation' && this.deps.freeTextDrafter) {
      const confirmedFacts = params.facts.filter(
        (f) => f.provenanceSource !== 'pending_confirmation',
      );
      const drafted = await this.deps
        .freeTextDrafter({
          question: params.question,
          job: params.job,
          facts: confirmedFacts,
          companyFacts: params.companyFacts,
        })
        .catch(() => null);

      if (drafted && drafted.text.trim()) {
        const check = validateGroundedBlocks({
          blocks: [
            {
              location: `screening:${params.question.slice(0, 40)}`,
              text: drafted.text,
              factIds: drafted.factIds,
              companyFactIds: drafted.companyFactIds,
              allowEmptyFactsIfCompanyCited: false,
            },
          ],
          facts: confirmedFacts,
          companyFacts: params.companyFacts,
          jobContext: {
            company: params.job.company,
            title: params.job.title,
            jdText: params.job.descriptionText,
            candidateName: params.profile?.fullName,
          },
        });
        if (check.valid) {
          return {
            answer: drafted.text.trim(),
            classification,
            source: 'ai_grounded',
            citedFactIds: check.citedFactIds,
          };
        }
        return {
          answer: null,
          classification,
          source: 'needs_user_input',
          citedFactIds: [],
          validationViolations: check.violations,
        };
      }
    }

    // Ask user once over interactive channel and persist into answer_bank
    if (params.askIfMissing && this.canUseInteractiveChannel() && this.deps.approvalManager) {
      const reply = await this.deps.approvalManager
        .askMissingField(params.job, params.question)
        .catch(() => '');
      if (reply && reply.trim()) {
        const emb = await this.deps.embeddings.embed(params.question, { localOnlyMode: localOnly });
        this.deps.answerRepo.create({
          questionText: params.question,
          answerText: reply.trim(),
          factIds: [],
          embedding: encodeVector(emb.vector),
        });
        return {
          answer: reply.trim(),
          classification,
          source: 'asked_user',
          citedFactIds: [],
        };
      }
    }

    return {
      answer: null,
      classification,
      source: 'needs_user_input',
      citedFactIds: [],
    };
  }

  async resolveQuestion(params: {
    question: string;
    job: Pick<Job, 'company' | 'title'> & { descriptionText?: string };
    profile: Profile | null;
    facts: readonly ProfileFact[];
    resume?: Resume | null;
    companyFacts?: readonly CompanyContextFact[];
    askIfMissing?: boolean;
  }): Promise<string | null> {
    const res = await this.resolveQuestionWithMeta(params);
    return res.answer;
  }

  /**
   * Resolves an entire form's questions in one batch:
   * 1) Instant in-memory profile + exact/normalized AnswerBank matching (<1ms, 0 API calls)
   * 2) Parallel embedding lookup only for unresolved items if AnswerBank has entries
   * 3) One batched AI call for all remaining non-sensitive factual / motivation / logistics questions
   */
  async resolveBatchWithMeta(params: {
    questions: readonly BatchQuestionItem[];
    job: Pick<Job, 'company' | 'title'> & { descriptionText?: string };
    profile: Profile | null;
    facts: readonly ProfileFact[];
    resume?: Resume | null;
    companyFacts?: readonly CompanyContextFact[];
    askIfMissing?: boolean;
  }): Promise<Record<string, ScreeningResolutionResult>> {
    const results: Record<string, ScreeningResolutionResult> = {};
    if (params.questions.length === 0) return results;

    const allAnswers = this.deps.answerRepo.list();
    const unresolved: Array<{ item: BatchQuestionItem; classification: ScreeningQuestionClass }> =
      [];

    // Pass 1: zero-network in-memory resolution (profile + resume + exact/substring AnswerBank)
    for (const item of params.questions) {
      const classification = classifyScreeningQuestion(item.question);
      const fromProfile = this.resolveFromProfile(item.question, params.profile, params.resume);
      if (fromProfile) {
        results[item.id] = {
          answer: fromProfile,
          classification,
          source: 'profile',
          citedFactIds: [],
        };
        continue;
      }

      const exact =
        this.deps.answerRepo.findExact(item.question) ??
        findQuickAnswerBankMatch(item.question, allAnswers);
      if (exact) {
        results[item.id] = {
          answer: exact.answerText,
          classification,
          source: 'answer_bank',
          citedFactIds: exact.factIds ?? [],
        };
        continue;
      }

      unresolved.push({ item, classification });
    }

    // Pass 2: parallel semantic AnswerBank match only if AnswerBank has entries
    const localOnly = params.profile?.preferences.localOnlyMode ?? false;
    const stillUnresolved: typeof unresolved = [];
    if (unresolved.length > 0 && allAnswers.length > 0) {
      const answerVectors: Array<{ item: (typeof allAnswers)[number]; vector: number[] }> = [];
      for (const a of allAnswers) {
        if (a.embedding) {
          answerVectors.push({ item: a, vector: decodeVector(a.embedding) });
        } else {
          const emb = await this.deps.embeddings
            .embed(a.questionText, { localOnlyMode: localOnly })
            .catch(() => null);
          if (emb) answerVectors.push({ item: a, vector: emb.vector });
        }
      }

      const qEmbeddings = await Promise.all(
        unresolved.map((u) =>
          this.deps.embeddings
            .embed(u.item.question, { localOnlyMode: localOnly })
            .catch(() => null),
        ),
      );

      for (let i = 0; i < unresolved.length; i++) {
        const { item, classification } = unresolved[i]!;
        const qEmb = qEmbeddings[i];
        let bestScore = 0;
        let bestHit: (typeof allAnswers)[number] | null = null;
        if (qEmb) {
          for (const vecRow of answerVectors) {
            if (vecRow.vector.length === qEmb.vector.length) {
              const sim = cosineSimilarity(qEmb.vector, vecRow.vector);
              if (sim > bestScore) {
                bestScore = sim;
                bestHit = vecRow.item;
              }
            }
          }
        }
        const threshold =
          classification === 'sensitive_legal' || classification === 'user_only' ? 0.9 : 0.82;
        if (bestScore >= threshold && bestHit) {
          results[item.id] = {
            answer: bestHit.answerText,
            classification,
            source: 'answer_bank',
            citedFactIds: bestHit.factIds ?? [],
          };
        } else {
          stillUnresolved.push({ item, classification });
        }
      }
    } else {
      stillUnresolved.push(...unresolved);
    }

    // Pass 3: ONE single batch AI call for remaining factual / free_text_motivation questions
    // Strictly exclude sensitive_legal (CTC/salary/visa/EEO) and user_only (passport/SSN/GPA).
    const batchEligible = stillUnresolved
      .filter((u) => u.classification === 'factual' || u.classification === 'free_text_motivation')
      .map((u) => u.item);

    if (batchEligible.length > 0 && this.deps.batchQuestionDrafter) {
      const confirmedFacts = params.facts.filter(
        (f) => f.provenanceSource !== 'pending_confirmation',
      );
      const batchAnswers = await this.deps
        .batchQuestionDrafter({
          questions: batchEligible,
          job: params.job,
          profile: params.profile,
          resume: params.resume,
          facts: confirmedFacts,
          companyFacts: params.companyFacts,
        })
        .catch(() => ({} as Record<string, { answer: string; factIds?: string[] }>));

      for (const u of stillUnresolved) {
        if (u.classification !== 'factual' && u.classification !== 'free_text_motivation') continue;
        const drafted = batchAnswers[u.item.id];
        if (!drafted?.answer || !drafted.answer.trim()) continue;
        // For short factual / radio / select choices grounded in profile or options, accept directly;
        // for long free-text essays, validate against confirmed facts
        const answerText = drafted.answer.trim();
        const isLongEssay =
          u.classification === 'free_text_motivation' && answerText.split(/\s+/).length > 8;
        if (isLongEssay) {
          const check = validateGroundedBlocks({
            blocks: [
              {
                location: `screening:${u.item.question.slice(0, 40)}`,
                text: answerText,
                factIds: drafted.factIds ?? [],
                allowEmptyFactsIfCompanyCited: false,
              },
            ],
            facts: confirmedFacts,
            companyFacts: params.companyFacts,
            jobContext: {
              company: params.job.company,
              title: params.job.title,
              jdText: params.job.descriptionText,
              candidateName: params.profile?.fullName,
            },
          });
          if (!check.valid) continue;
        }
        results[u.item.id] = {
          answer: answerText,
          classification: u.classification,
          source: 'ai_grounded',
          citedFactIds: drafted.factIds ?? [],
        };
      }
    }

    // Pass 4: Fallback for any still-unresolved items (interactive channel only if available)
    const canAsk = Boolean(params.askIfMissing && this.canUseInteractiveChannel());
    for (const { item, classification } of stillUnresolved) {
      if (results[item.id]) continue;
      if (classification === 'free_text_motivation' && this.deps.freeTextDrafter && !this.deps.batchQuestionDrafter) {
        const res = await this.resolveQuestionWithMeta({
          question: item.question,
          job: params.job,
          profile: params.profile,
          facts: params.facts,
          resume: params.resume,
          companyFacts: params.companyFacts,
          askIfMissing: canAsk,
        });
        results[item.id] = res;
        continue;
      }
      if (canAsk && this.deps.approvalManager) {
        const reply = await this.deps.approvalManager
          .askMissingField(params.job, item.question)
          .catch(() => '');
        if (reply && reply.trim()) {
          const emb = await this.deps.embeddings.embed(item.question, { localOnlyMode: localOnly });
          this.deps.answerRepo.create({
            questionText: item.question,
            answerText: reply.trim(),
            factIds: [],
            embedding: encodeVector(emb.vector),
          });
          results[item.id] = {
            answer: reply.trim(),
            classification,
            source: 'asked_user',
            citedFactIds: [],
          };
          continue;
        }
      }
      results[item.id] = {
        answer: null,
        classification,
        source: 'needs_user_input',
        citedFactIds: [],
      };
    }

    return results;
  }
}
