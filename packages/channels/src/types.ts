import type { Job, JobScore, Resume } from '@jobpilot/shared';

export interface ApprovalRequestPayload {
  approvalId: string;
  job: Job;
  score: JobScore | null;
  resume: Resume | null;
  tailoredDocumentId?: string | null;
  resumePdfPath?: string | null;
  coverLetterPdfPath?: string | null;
  previewBaseUrl?: string | null;
}

export interface OutreachApprovalPayload {
  outreachId: string;
  job: Job;
  toEmail: string;
  contactType?: string;
  verifiedMx?: string;
  subject: string;
  bodyExcerpt: string;
  attachments: string[];
  validationStatus: 'passed' | 'warning' | 'failed';
  violations: string[];
  approvalHash: string;
  previewBaseUrl?: string | null;
}

export interface Channel {
  readonly id: string;
  readonly name: string;
  isConfigured(): boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  sendApprovalRequest(payload: ApprovalRequestPayload): Promise<string | null>;
  sendOutreachApprovalRequest?(payload: OutreachApprovalPayload): Promise<string | null>;
  sendNotification(message: string): Promise<void>;
  askQuestion(prompt: string, timeoutMs?: number): Promise<string>;
  canAskQuestions?(): boolean;
}
