import {
  type Approval,
  ConflictError,
  ExternalServiceError,
  type Job,
  type JobScore,
  NotFoundError,
  type Resume,
} from '@jobpilot/shared';
import type { AuditLogger, EventBus } from '@jobpilot/core';
import type { ApprovalRepository, JobRepository } from '@jobpilot/db';
import { formatMissingDataPrompt, formatOtpPrompt } from './templates.js';
import type { Channel, OutreachApprovalPayload } from './types.js';

export type ApprovalApprovedCallback = (jobId: string) => Promise<void>;

export class ApprovalManager {
  private readonly channels: Channel[] = [];
  private onApproved?: ApprovalApprovedCallback;

  constructor(
    private readonly deps: {
      approvalRepo: ApprovalRepository;
      jobRepo: JobRepository;
      eventBus: EventBus;
      auditLogger: AuditLogger;
    },
  ) { }

  registerChannel(channel: Channel): void {
    if (!this.channels.some((c) => c.id === channel.id)) {
      this.channels.push(channel);
    }
  }

  setOnApproved(handler: ApprovalApprovedCallback): void {
    this.onApproved = handler;
  }

  async requestApproval(params: {
    job: Job;
    score: JobScore | null;
    resume: Resume | null;
    channelId?: string;
    notifyChannel?: boolean;
  }): Promise<Approval> {
    const existing = this.deps.approvalRepo.getLatestByJobId(params.job.id);
    if (existing && existing.status === 'pending') {
      return existing;
    }

    const activeChannel =
      this.channels.find((c) =>
        params.channelId ? c.id === params.channelId : c.isConfigured(),
      ) ?? null;

    const approval = this.deps.approvalRepo.create({
      jobId: params.job.id,
      channel: activeChannel?.id ?? 'dashboard',
    });

    this.deps.jobRepo.updateStatus(params.job.id, 'pending_approval');

    const latestDoc = this.deps.jobRepo.getLatestTailoredDocument(params.job.id);
    if (params.notifyChannel !== false && activeChannel && activeChannel.isConfigured()) {
      try {
        const msgRef = await activeChannel.sendApprovalRequest({
          approvalId: approval.id,
          job: params.job,
          score: params.score,
          resume: params.resume,
          tailoredDocumentId: latestDoc?.id ?? null,
          resumePdfPath: latestDoc?.resumePdfPath ?? null,
          coverLetterPdfPath: latestDoc?.coverLetterPdfPath ?? null,
          previewBaseUrl: process.env.JOBPILOT_PUBLIC_URL ?? null,
        });
        if (msgRef) {
          this.deps.approvalRepo.updateMessageRef(approval.id, msgRef);
          approval.messageRef = msgRef;
        }
      } catch (err) {
        this.deps.eventBus.emit({
          type: 'run.log',
          ts: new Date().toISOString(),
          runId: null,
          level: 'warn',
          stage: 'channel',
          message: `Channel ${activeChannel.name} send failed (${err instanceof Error ? err.message : String(err)}); approval queued in dashboard.`,
        });
      }
    }

    this.deps.eventBus.emit({
      type: 'approval.requested',
      ts: new Date().toISOString(),
      approvalId: approval.id,
      jobId: params.job.id,
    });
    this.deps.eventBus.emit({
      type: 'job.updated',
      ts: new Date().toISOString(),
      jobId: params.job.id,
      status: 'pending_approval',
    });
    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'approval.requested',
      target: params.job.id,
      payload: { approvalId: approval.id, channel: approval.channel },
    });

    return approval;
  }

  async decideApproval(approvalId: string, decision: 'approved' | 'skipped'): Promise<Approval> {
    const existing = this.deps.approvalRepo.getById(approvalId);
    if (!existing) {
      throw new NotFoundError('Approval not found');
    }
    if (existing.status !== 'pending') {
      throw new ConflictError(`Approval already ${existing.status}`);
    }

    const updated = this.deps.approvalRepo.decide(approvalId, decision)!;
    if (existing.jobId) {
      const nextJobStatus = decision === 'approved' ? 'approved' : 'skipped';
      this.deps.jobRepo.updateStatus(existing.jobId, nextJobStatus);

      this.deps.eventBus.emit({
        type: 'approval.decided',
        ts: new Date().toISOString(),
        approvalId: updated.id,
        status: decision,
      });
      this.deps.eventBus.emit({
        type: 'job.updated',
        ts: new Date().toISOString(),
        jobId: existing.jobId,
        status: nextJobStatus,
      });
      await this.deps.auditLogger.log({
        actor: 'user',
        action: `approval.${decision}`,
        target: existing.jobId,
        payload: { approvalId, kind: existing.kind ?? 'application' },
      });

      if (decision === 'approved' && this.onApproved && (existing.kind ?? 'application') === 'application') {
        await this.onApproved(existing.jobId);
      }
    } else {
      this.deps.eventBus.emit({
        type: 'approval.decided',
        ts: new Date().toISOString(),
        approvalId: updated.id,
        status: decision,
      });
      await this.deps.auditLogger.log({
        actor: 'user',
        action: `approval.${decision}`,
        target: existing.targetId ?? approvalId,
        payload: { approvalId, kind: existing.kind ?? 'settings_change' },
      });
    }

    return updated;
  }

  expireStaleApprovals(expiryHours: number): number {
    const cutoff = new Date(Date.now() - expiryHours * 3600 * 1000).toISOString();
    return this.deps.approvalRepo.expireOlderThan(cutoff);
  }

  async requestOutreachApproval(
    payload: OutreachApprovalPayload,
    channelId?: string,
  ): Promise<{ channel: string; messageRef: string | null }> {
    const activeChannel =
      this.channels.find((c) => (channelId ? c.id === channelId : c.isConfigured())) ?? null;

    let messageRef: string | null = null;
    if (activeChannel && activeChannel.isConfigured()) {
      try {
        if (activeChannel.sendOutreachApprovalRequest) {
          messageRef = await activeChannel.sendOutreachApprovalRequest(payload);
        } else {
          await activeChannel.sendNotification(
            `Email Approval: "${payload.subject}" to ${payload.toEmail} (${payload.job.title} @ ${payload.job.company}). Open Dashboard -> Outreach to Approve/Edit/Skip.`,
          );
        }
      } catch (err) {
        this.deps.eventBus.emit({
          type: 'run.log',
          ts: new Date().toISOString(),
          runId: null,
          level: 'warn',
          stage: 'channel',
          message: `Channel ${activeChannel.name} outreach card failed (${err instanceof Error ? err.message : String(err)}); queued in dashboard.`,
        });
      }
    }

    await this.deps.auditLogger.log({
      actor: 'agent',
      action: 'outreach.approval_card_sent',
      target: payload.outreachId,
      payload: {
        channel: activeChannel?.id ?? 'dashboard',
        toEmail: payload.toEmail,
        approvalHash: payload.approvalHash,
      },
    });

    return {
      channel: activeChannel?.id ?? 'dashboard',
      messageRef,
    };
  }

  async notify(message: string): Promise<void> {
    for (const ch of this.channels) {
      if (ch.isConfigured()) {
        try {
          await ch.sendNotification(message);
        } catch {
          // ignore transient offline channel failures during notifications
        }
      }
    }
  }

  canAskInteractive(): boolean {
    return this.channels.some(
      (c) => c.isConfigured() && (c.canAskQuestions ? c.canAskQuestions() : true),
    );
  }

  async askMissingField(
    job: Pick<Job, 'company' | 'title'>,
    question: string,
    timeoutMs = 120_000,
  ): Promise<string> {
    const ch = this.channels.find(
      (c) => c.isConfigured() && (c.canAskQuestions ? c.canAskQuestions() : true),
    );
    if (!ch) {
      throw new ExternalServiceError(
        'No interactive chat channel configured to ask for missing form field',
      );
    }
    return ch.askQuestion(formatMissingDataPrompt(job.company, job.title, question), timeoutMs);
  }

  async askOtp(job: Pick<Job, 'company'>, site: string, timeoutMs = 120_000): Promise<string> {
    const ch = this.channels.find(
      (c) => c.isConfigured() && (c.canAskQuestions ? c.canAskQuestions() : true),
    );
    if (!ch) {
      throw new ExternalServiceError('No interactive chat channel configured for OTP prompt');
    }
    // Never log or persist OTP value
    return ch.askQuestion(formatOtpPrompt(job.company, site), timeoutMs);
  }
}
