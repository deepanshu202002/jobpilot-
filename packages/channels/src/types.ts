import type { Job, JobScore, Resume } from '@jobpilot/shared';

export interface ApprovalRequestPayload {
  approvalId: string;
  job: Job;
  score: JobScore | null;
  resume: Resume | null;
}

export interface Channel {
  readonly id: string;
  readonly name: string;
  isConfigured(): boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  sendApprovalRequest(payload: ApprovalRequestPayload): Promise<string | null>;
  sendNotification(message: string): Promise<void>;
  askQuestion(prompt: string, timeoutMs?: number): Promise<string>;
}
