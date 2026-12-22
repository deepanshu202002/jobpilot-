import crypto from 'node:crypto';
import { and, desc, eq, gte, isNull, lt } from 'drizzle-orm';
import type {
  ConversationMessage,
  ConversationState,
  InboundEvidenceMessage,
  Proposal,
  ProposalActionKind,
  ProposalStatus,
  ShownListItem,
} from '@jobpilot/shared';
import type { JobpilotDb } from '../client.js';
import {
  agentProposals,
  conversationMessages,
  conversationState,
  inboundEvidenceMessages,
} from '../schema.js';

export type VerifyEvidenceResult =
  | { ok: true; proposal: Proposal; evidence: InboundEvidenceMessage }
  | {
      ok: false;
      reason:
        | 'proposal_not_found'
        | 'proposal_not_open'
        | 'proposal_expired'
        | 'action_mismatch'
        | 'evidence_not_found'
        | 'untrusted_source'
        | 'unverified_webhook'
        | 'sender_not_allowlisted'
        | 'already_consumed'
        | 'before_proposal'
        | 'after_expiry';
      message: string;
    };

export class ConversationRepository {
  constructor(private readonly db: JobpilotDb) {}

  createProposal(input: {
    id?: string;
    threadKey: string;
    approvalId?: string | null;
    actionKind: ProposalActionKind;
    jobIds: string[];
    resumeId?: string | null;
    answers?: Record<string, string>;
    payload?: Record<string, unknown>;
    summary: string;
    shownInMessageId?: string | null;
    ttlHours?: number;
  }): Proposal {
    const id = input.id ?? `prop_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    const ttlMs = (input.ttlHours ?? 24) * 3_600_000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    this.db
      .insert(agentProposals)
      .values({
        id,
        threadKey: input.threadKey,
        approvalId: input.approvalId ?? null,
        actionKind: input.actionKind,
        jobIdsJson: JSON.stringify(input.jobIds),
        resumeId: input.resumeId ?? null,
        answersJson: JSON.stringify(input.answers ?? {}),
        payloadJson: JSON.stringify(input.payload ?? {}),
        summary: input.summary,
        shownInMessageId: input.shownInMessageId ?? null,
        shownAt: input.shownInMessageId ? now : null,
        status: 'open',
        expiresAt,
        evidenceMessageId: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = this.getProposal(id);
    if (!created) throw new Error('Failed to create proposal');
    return created;
  }

  getProposal(id: string): Proposal | null {
    const row = this.db.select().from(agentProposals).where(eq(agentProposals.id, id)).get();
    return row ? this.mapProposal(row) : null;
  }

  listOpenProposals(threadKey: string, nowMs = Date.now()): Proposal[] {
    const rows = this.db
      .select()
      .from(agentProposals)
      .where(and(eq(agentProposals.threadKey, threadKey), eq(agentProposals.status, 'open')))
      .orderBy(desc(agentProposals.createdAt))
      .all();

    return rows
      .filter((r) => Date.parse(r.expiresAt) > nowMs)
      .map((r) => this.mapProposal(r));
  }

  expireStaleProposals(nowIso = new Date().toISOString()): number {
    const res = this.db
      .update(agentProposals)
      .set({ status: 'expired', updatedAt: nowIso })
      .where(and(eq(agentProposals.status, 'open'), lt(agentProposals.expiresAt, nowIso)))
      .run();
    return res.changes;
  }

  markProposalShown(id: string, messageId: string): Proposal | null {
    const now = new Date().toISOString();
    this.db
      .update(agentProposals)
      .set({ shownInMessageId: messageId, shownAt: now, updatedAt: now })
      .where(eq(agentProposals.id, id))
      .run();
    return this.getProposal(id);
  }

  updateProposal(
    id: string,
    patch: {
      resumeId?: string | null;
      answers?: Record<string, string>;
      payload?: Record<string, unknown>;
      summary?: string;
    },
  ): Proposal | null {
    const existing = this.getProposal(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .update(agentProposals)
      .set({
        ...(patch.resumeId !== undefined ? { resumeId: patch.resumeId } : {}),
        ...(patch.answers !== undefined ? { answersJson: JSON.stringify(patch.answers) } : {}),
        ...(patch.payload !== undefined ? { payloadJson: JSON.stringify(patch.payload) } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        updatedAt: now,
      })
      .where(eq(agentProposals.id, id))
      .run();
    return this.getProposal(id);
  }

  updateProposalStatus(
    id: string,
    status: ProposalStatus,
    evidenceMessageId?: string | null,
  ): Proposal | null {
    const now = new Date().toISOString();
    this.db
      .update(agentProposals)
      .set({
        status,
        ...(evidenceMessageId !== undefined ? { evidenceMessageId } : {}),
        updatedAt: now,
      })
      .where(eq(agentProposals.id, id))
      .run();
    return this.getProposal(id);
  }

  appendMessage(input: {
    id?: string;
    threadKey: string;
    role: 'user' | 'assistant';
    text: string;
    topic?: string | null;
    proposalIds?: string[];
    externalMessageId?: string | null;
  }): ConversationMessage {
    const id = input.id ?? `cmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db
      .insert(conversationMessages)
      .values({
        id,
        threadKey: input.threadKey,
        role: input.role,
        text: input.text,
        topic: input.topic ?? null,
        proposalIdsJson: JSON.stringify(input.proposalIds ?? []),
        externalMessageId: input.externalMessageId ?? null,
        createdAt: now,
      })
      .run();

    if (input.role === 'assistant') {
      const clearActiveProposals =
        input.topic === 'question' && (!input.proposalIds || input.proposalIds.length === 0);
      this.upsertState(input.threadKey, {
        lastAssistantTopic: input.topic ?? null,
        lastAssistantMessageId: id,
        ...(clearActiveProposals
          ? { activeProposalIds: [] }
          : input.proposalIds && input.proposalIds.length > 0
            ? { activeProposalIds: input.proposalIds }
            : {}),
      });
    }

    const row = this.db
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.id, id))
      .get()!;
    return this.mapMessage(row);
  }

  getRecentMessages(threadKey: string, limit = 10): ConversationMessage[] {
    const rows = this.db
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.threadKey, threadKey))
      .orderBy(desc(conversationMessages.createdAt))
      .limit(limit)
      .all();
    return rows.reverse().map((r) => this.mapMessage(r));
  }

  getRecentAssistantMessages(threadKey: string, limit = 30): ConversationMessage[] {
    const rows = this.db
      .select()
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.threadKey, threadKey),
          eq(conversationMessages.role, 'assistant'),
        ),
      )
      .orderBy(desc(conversationMessages.createdAt))
      .limit(limit)
      .all();
    return rows.map((r) => this.mapMessage(r));
  }

  getState(threadKey: string): ConversationState {
    const row = this.db
      .select()
      .from(conversationState)
      .where(eq(conversationState.threadKey, threadKey))
      .get();
    if (!row) {
      return {
        threadKey,
        activeJobIds: [],
        activeProposalIds: [],
        lastAssistantTopic: null,
        lastAssistantMessageId: null,
        lastShownItems: [],
        updatedAt: new Date(0).toISOString(),
      };
    }
    return {
      threadKey: row.threadKey,
      activeJobIds: JSON.parse(row.activeJobIdsJson || '[]') as string[],
      activeProposalIds: JSON.parse(row.activeProposalIdsJson || '[]') as string[],
      lastAssistantTopic: row.lastAssistantTopic ?? null,
      lastAssistantMessageId: row.lastAssistantMessageId ?? null,
      lastShownItems: JSON.parse(row.lastShownItemsJson || '[]') as ShownListItem[],
      updatedAt: row.updatedAt,
    };
  }

  upsertState(
    threadKey: string,
    patch: {
      activeJobIds?: string[];
      activeProposalIds?: string[];
      lastAssistantTopic?: string | null;
      lastAssistantMessageId?: string | null;
      lastShownItems?: ShownListItem[];
    },
  ): ConversationState {
    const cur = this.getState(threadKey);
    const now = new Date().toISOString();
    const next = {
      threadKey,
      activeJobIdsJson: JSON.stringify(patch.activeJobIds ?? cur.activeJobIds),
      activeProposalIdsJson: JSON.stringify(patch.activeProposalIds ?? cur.activeProposalIds),
      lastAssistantTopic:
        patch.lastAssistantTopic !== undefined
          ? patch.lastAssistantTopic
          : cur.lastAssistantTopic,
      lastAssistantMessageId:
        patch.lastAssistantMessageId !== undefined
          ? patch.lastAssistantMessageId
          : cur.lastAssistantMessageId,
      lastShownItemsJson: JSON.stringify(patch.lastShownItems ?? cur.lastShownItems),
      updatedAt: now,
    };
    this.db
      .insert(conversationState)
      .values(next)
      .onConflictDoUpdate({
        target: conversationState.threadKey,
        set: {
          activeJobIdsJson: next.activeJobIdsJson,
          activeProposalIdsJson: next.activeProposalIdsJson,
          lastAssistantTopic: next.lastAssistantTopic,
          lastAssistantMessageId: next.lastAssistantMessageId,
          lastShownItemsJson: next.lastShownItemsJson,
          updatedAt: next.updatedAt,
        },
      })
      .run();
    return this.getState(threadKey);
  }

  recordInboundEvidence(input: {
    id: string;
    threadKey: string;
    sender: string;
    channel?: string;
    text: string;
    webhookVerified: boolean;
    allowlistedSender: boolean;
    sourceKind?: 'webhook' | 'tool' | 'web' | 'email';
    receivedAt?: string;
  }): InboundEvidenceMessage {
    const receivedAt = input.receivedAt ?? new Date().toISOString();
    this.db
      .insert(inboundEvidenceMessages)
      .values({
        id: input.id,
        threadKey: input.threadKey,
        sender: input.sender,
        channel: input.channel ?? 'imessage',
        text: input.text,
        webhookVerified: input.webhookVerified,
        allowlistedSender: input.allowlistedSender,
        sourceKind: input.sourceKind ?? 'webhook',
        receivedAt,
        consumedAt: null,
        consumedForProposalId: null,
        consumedForAction: null,
      })
      .onConflictDoNothing()
      .run();

    const row = this.db
      .select()
      .from(inboundEvidenceMessages)
      .where(eq(inboundEvidenceMessages.id, input.id))
      .get();
    if (!row) throw new Error('Failed to record inbound evidence message');
    return this.mapEvidence(row);
  }

  getInboundEvidence(id: string): InboundEvidenceMessage | null {
    const row = this.db
      .select()
      .from(inboundEvidenceMessages)
      .where(eq(inboundEvidenceMessages.id, id))
      .get();
    return row ? this.mapEvidence(row) : null;
  }

  /**
   * Lists unconsumed, signature-verified, allow-listed webhook messages received at or after
   * `sinceIso` for hold-window cancellation checks.
   */
  listEvidenceSince(threadKey: string, sinceIso: string): InboundEvidenceMessage[] {
    const rows = this.db
      .select()
      .from(inboundEvidenceMessages)
      .where(
        and(
          eq(inboundEvidenceMessages.threadKey, threadKey),
          eq(inboundEvidenceMessages.sourceKind, 'webhook'),
          eq(inboundEvidenceMessages.webhookVerified, true),
          eq(inboundEvidenceMessages.allowlistedSender, true),
          isNull(inboundEvidenceMessages.consumedAt),
          gte(inboundEvidenceMessages.receivedAt, sinceIso),
        ),
      )
      .orderBy(desc(inboundEvidenceMessages.receivedAt))
      .all();
    return rows.map((r) => this.mapEvidence(r));
  }

  /**
   * Atomically consumes a verified inbound cancel message during an active hold window
   * and marks the proposal cancelled so submission never proceeds.
   */
  consumeCancelEvidence(params: {
    evidenceMessageId: string;
    proposalId: string;
    nowMs?: number;
  }): { ok: true; evidence: InboundEvidenceMessage } | { ok: false; reason: string } {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    return this.db.transaction((tx) => {
      const evRow = tx
        .select()
        .from(inboundEvidenceMessages)
        .where(eq(inboundEvidenceMessages.id, params.evidenceMessageId))
        .get();
      if (!evRow) return { ok: false, reason: 'evidence_not_found' };
      if (evRow.sourceKind !== 'webhook' || !evRow.webhookVerified || !evRow.allowlistedSender) {
        return { ok: false, reason: 'untrusted_evidence' };
      }
      if (evRow.consumedAt) {
        return { ok: false, reason: 'already_consumed' };
      }

      tx.update(inboundEvidenceMessages)
        .set({
          consumedAt: nowIso,
          consumedForProposalId: params.proposalId,
          consumedForAction: 'cancel_hold',
        })
        .where(eq(inboundEvidenceMessages.id, evRow.id))
        .run();

      tx.update(agentProposals)
        .set({
          status: 'cancelled',
          evidenceMessageId: evRow.id,
          updatedAt: nowIso,
        })
        .where(eq(agentProposals.id, params.proposalId))
        .run();

      const updated = tx
        .select()
        .from(inboundEvidenceMessages)
        .where(eq(inboundEvidenceMessages.id, evRow.id))
        .get()!;
      return { ok: true, evidence: this.mapEvidence(updated) };
    });
  }

  /**
   * Atomically validates that an inbound message exists in the gateway's verified
   * webhook log, arrived from an allow-listed sender after the proposal was created,
   * has not expired or already been consumed, and matches the target action kind.
   */
  verifyAndConsumeEvidence(params: {
    proposalId: string;
    evidenceMessageId: string;
    expectedActionKinds?: readonly ProposalActionKind[];
    nowMs?: number;
  }): VerifyEvidenceResult {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    return this.db.transaction((tx) => {
      const propRow = tx
        .select()
        .from(agentProposals)
        .where(eq(agentProposals.id, params.proposalId))
        .get();
      if (!propRow) {
        return {
          ok: false,
          reason: 'proposal_not_found',
          message: 'Proposal not found.',
        };
      }
      if (propRow.status !== 'open') {
        return {
          ok: false,
          reason: 'proposal_not_open',
          message: `Proposal is no longer open (status: ${propRow.status}).`,
        };
      }
      const propExpiresMs = Date.parse(propRow.expiresAt);
      if (!Number.isFinite(propExpiresMs) || nowMs > propExpiresMs) {
        tx.update(agentProposals)
          .set({ status: 'expired', updatedAt: nowIso })
          .where(eq(agentProposals.id, propRow.id))
          .run();
        return {
          ok: false,
          reason: 'proposal_expired',
          message: 'Proposal has expired.',
        };
      }
      if (
        params.expectedActionKinds &&
        !params.expectedActionKinds.includes(propRow.actionKind as ProposalActionKind)
      ) {
        return {
          ok: false,
          reason: 'action_mismatch',
          message: `Proposal action "${propRow.actionKind}" does not match expected action.`,
        };
      }

      const evRow = tx
        .select()
        .from(inboundEvidenceMessages)
        .where(eq(inboundEvidenceMessages.id, params.evidenceMessageId))
        .get();
      if (!evRow) {
        return {
          ok: false,
          reason: 'evidence_not_found',
          message: 'Inbound evidence message not found in gateway log.',
        };
      }
      if (evRow.sourceKind !== 'webhook') {
        return {
          ok: false,
          reason: 'untrusted_source',
          message: `Untrusted source "${evRow.sourceKind}" cannot be used as approval evidence.`,
        };
      }
      if (!evRow.webhookVerified) {
        return {
          ok: false,
          reason: 'unverified_webhook',
          message: 'Evidence message did not pass webhook signature verification.',
        };
      }
      if (!evRow.allowlistedSender) {
        return {
          ok: false,
          reason: 'sender_not_allowlisted',
          message: 'Evidence message did not come from an allow-listed sender.',
        };
      }
      if (evRow.consumedAt) {
        return {
          ok: false,
          reason: 'already_consumed',
          message: 'Evidence message was already used as approval (replay rejected).',
        };
      }
      const evMs = Date.parse(evRow.receivedAt);
      const propCreatedMs = Date.parse(propRow.createdAt);
      if (!Number.isFinite(evMs) || evMs < propCreatedMs) {
        return {
          ok: false,
          reason: 'before_proposal',
          message: 'Evidence message arrived before the proposal was created.',
        };
      }
      if (evMs > propExpiresMs) {
        return {
          ok: false,
          reason: 'after_expiry',
          message: 'Evidence message arrived after the proposal expired.',
        };
      }

      tx.update(inboundEvidenceMessages)
        .set({
          consumedAt: nowIso,
          consumedForProposalId: propRow.id,
          consumedForAction: propRow.actionKind,
        })
        .where(eq(inboundEvidenceMessages.id, evRow.id))
        .run();

      tx.update(agentProposals)
        .set({
          status: 'approved',
          evidenceMessageId: evRow.id,
          updatedAt: nowIso,
        })
        .where(eq(agentProposals.id, propRow.id))
        .run();

      const updatedProp = tx
        .select()
        .from(agentProposals)
        .where(eq(agentProposals.id, propRow.id))
        .get()!;
      const updatedEv = tx
        .select()
        .from(inboundEvidenceMessages)
        .where(eq(inboundEvidenceMessages.id, evRow.id))
        .get()!;

      return {
        ok: true,
        proposal: this.mapProposal(updatedProp),
        evidence: this.mapEvidence(updatedEv),
      };
    });
  }

  consumeEvidenceForAction(
    evidenceMessageId: string,
    targetId: string,
    action: string,
  ): boolean {
    const nowIso = new Date().toISOString();
    const res = this.db
      .update(inboundEvidenceMessages)
      .set({
        consumedAt: nowIso,
        consumedForProposalId: targetId,
        consumedForAction: action,
      })
      .where(
        and(
          eq(inboundEvidenceMessages.id, evidenceMessageId),
          isNull(inboundEvidenceMessages.consumedAt),
          eq(inboundEvidenceMessages.sourceKind, 'webhook'),
          eq(inboundEvidenceMessages.webhookVerified, true),
          eq(inboundEvidenceMessages.allowlistedSender, true),
        ),
      )
      .run();
    return res.changes > 0;
  }

  private mapProposal(r: typeof agentProposals.$inferSelect): Proposal {
    return {
      id: r.id,
      threadKey: r.threadKey,
      approvalId: r.approvalId ?? null,
      actionKind: r.actionKind as ProposalActionKind,
      jobIds: JSON.parse(r.jobIdsJson || '[]') as string[],
      resumeId: r.resumeId ?? null,
      answers: JSON.parse(r.answersJson || '{}') as Record<string, string>,
      payload: JSON.parse(r.payloadJson || '{}') as Record<string, unknown>,
      summary: r.summary,
      shownInMessageId: r.shownInMessageId ?? null,
      shownAt: r.shownAt ?? null,
      status: r.status as ProposalStatus,
      expiresAt: r.expiresAt,
      evidenceMessageId: r.evidenceMessageId ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  private mapMessage(r: typeof conversationMessages.$inferSelect): ConversationMessage {
    return {
      id: r.id,
      threadKey: r.threadKey,
      role: r.role as 'user' | 'assistant',
      text: r.text,
      topic: r.topic ?? null,
      proposalIds: JSON.parse(r.proposalIdsJson || '[]') as string[],
      externalMessageId: r.externalMessageId ?? null,
      createdAt: r.createdAt,
    };
  }

  private mapEvidence(r: typeof inboundEvidenceMessages.$inferSelect): InboundEvidenceMessage {
    return {
      id: r.id,
      threadKey: r.threadKey,
      sender: r.sender,
      channel: r.channel,
      text: r.text,
      webhookVerified: r.webhookVerified,
      allowlistedSender: r.allowlistedSender,
      sourceKind: r.sourceKind as InboundEvidenceMessage['sourceKind'],
      receivedAt: r.receivedAt,
      consumedAt: r.consumedAt ?? null,
      consumedForProposalId: r.consumedForProposalId ?? null,
      consumedForAction: r.consumedForAction ?? null,
    };
  }
}
