import type { Job, Profile, ProfileFact } from '@jobpilot/shared';
import type { ApprovalManager } from '@jobpilot/channels';
import type { AnswerBankRepository } from '@jobpilot/db';
import { type EmbeddingService, cosineSimilarity, decodeVector, encodeVector } from '@jobpilot/rag';

export class AnswerBankResolver {
  constructor(
    private readonly deps: {
      answerRepo: AnswerBankRepository;
      embeddings: EmbeddingService;
      approvalManager?: ApprovalManager;
    },
  ) {}

  resolveFromProfile(label: string, profile: Profile | null): string | null {
    if (!profile) return null;
    const norm = label.toLowerCase();
    const nameParts = profile.fullName.trim().split(/\s+/);
    const firstName = nameParts[0] ?? '';
    const lastName = nameParts.slice(1).join(' ');

    if (/first\s*name/i.test(norm)) return firstName || null;
    if (/last\s*name/i.test(norm)) return lastName || null;
    if (/full\s*name|^name$/i.test(norm)) return profile.fullName || null;
    if (/e-?mail/i.test(norm)) return profile.email || null;
    if (/phone|mobile|tel/i.test(norm)) return profile.phone || null;
    if (/location|city|address/i.test(norm)) return profile.location || null;
    if (/linkedin/i.test(norm)) return profile.links.linkedin || null;
    if (/github/i.test(norm)) return profile.links.github || null;
    if (/portfolio|website|url/i.test(norm)) return profile.links.portfolio || null;
    if (/work\s*auth|authorized|sponsorship|visa/i.test(norm)) {
      return profile.preferences.workAuthorization || null;
    }
    return null;
  }

  async resolveQuestion(params: {
    question: string;
    job: Pick<Job, 'company' | 'title'>;
    profile: Profile | null;
    facts: readonly ProfileFact[];
    askIfMissing?: boolean;
  }): Promise<string | null> {
    const fromProfile = this.resolveFromProfile(params.question, params.profile);
    if (fromProfile) return fromProfile;

    // 1. Exact normalized match
    const exact = this.deps.answerRepo.findExact(params.question);
    if (exact) return exact.answerText;

    // 2. Semantic match in answer_bank
    const allAnswers = this.deps.answerRepo.list();
    const localOnly = params.profile?.preferences.localOnlyMode ?? false;
    if (allAnswers.length > 0) {
      const qEmb = await this.deps.embeddings.embed(params.question, { localOnlyMode: localOnly });
      let bestScore = 0;
      let bestAnswer: string | null = null;

      for (const item of allAnswers) {
        const vec = item.embedding
          ? decodeVector(item.embedding)
          : (await this.deps.embeddings.embed(item.questionText, { localOnlyMode: localOnly }))
              .vector;
        if (vec.length === qEmb.vector.length) {
          const sim = cosineSimilarity(qEmb.vector, vec);
          if (sim > bestScore) {
            bestScore = sim;
            bestAnswer = item.answerText;
          }
        }
      }
      if (bestScore >= 0.82 && bestAnswer) {
        return bestAnswer;
      }
    }

    // 3. Ask user over interactive channel and persist into answer_bank
    if (params.askIfMissing && this.deps.approvalManager) {
      const reply = await this.deps.approvalManager.askMissingField(params.job, params.question);
      const emb = await this.deps.embeddings.embed(params.question, { localOnlyMode: localOnly });
      this.deps.answerRepo.create({
        questionText: params.question,
        answerText: reply,
        factIds: [],
        embedding: encodeVector(emb.vector),
      });
      return reply;
    }

    return null;
  }
}
