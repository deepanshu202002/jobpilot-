import path from 'node:path';
import type { Application, Job } from '@jobpilot/shared';
import { sanitizePlainPhoneText } from '@jobpilot/shared';
import type { ConversationRepository } from '@jobpilot/db';

const CANCEL_HOLD_RE =
  /^(?:wait|stop|hold\s+on|hold\s+it|pause|cancel|stop\s+everything|don['’]?t\s+send|abort|never\s*mind|nvm)[.!\s]*$/i;

export interface ActiveHoldEntry {
  proposalId: string;
  jobId: string;
  company: string;
  title: string;
  resumeLabel: string;
  threadKey: string;
  holdStartedAt: string;
  holdEndsAt: string;
}

const activeHolds = new Map<string, ActiveHoldEntry>();

export function getActiveHolds(): ActiveHoldEntry[] {
  return Array.from(activeHolds.values());
}

export function clampHoldSeconds(raw: number | undefined | null): number {
  if (raw === undefined || raw === null || !Number.isFinite(raw)) return 15;
  return Math.max(0, Math.min(60, Math.round(raw)));
}

export function isCancelHoldText(text: string): boolean {
  return CANCEL_HOLD_RE.test(text.trim());
}

export function buildReadBackLine(params: {
  company: string;
  title: string;
  resumeLabel: string;
  holdSeconds: number;
  variantSeed?: number;
}): string {
  const { company, title, resumeLabel, holdSeconds } = params;
  const variants = [
    `About to send ${title} at ${company} with ${resumeLabel} in ${holdSeconds}s — say stop or hold on if you want me to wait.`,
    `Sending your ${title} application to ${company} using ${resumeLabel} in ${holdSeconds} seconds. Tell me to wait if anything looks off.`,
    `Going ahead with ${title} at ${company} (${resumeLabel}) in ${holdSeconds}s. Say hold on to cancel.`,
    `Ready to submit ${title} at ${company} with ${resumeLabel}. Waiting ${holdSeconds}s in case you want to pause it.`,
  ];
  const idx = Math.abs(params.variantSeed ?? Math.floor(Date.now() / 1000)) % variants.length;
  return sanitizePlainPhoneText(variants[idx]!);
}

export function buildScreenshotUrl(screenshotPath: string | null, baseUrl?: string): string | null {
  if (!screenshotPath) return null;
  const name = path.basename(screenshotPath);
  if (!name) return null;
  const base = (baseUrl ?? process.env.JOBPILOT_PUBLIC_URL ?? 'http://127.0.0.1:4310').replace(
    /\/+$/,
    '',
  );
  return `${base}/api/outputs/screenshots/${encodeURIComponent(name)}`;
}

export function buildApplicationResultMessage(params: {
  job: Pick<Job, 'title' | 'company' | 'url'>;
  application: Pick<Application, 'mode' | 'status' | 'screenshotPath' | 'error'>;
  resumeLabel: string;
  baseUrl?: string;
}): { replyText: string; screenshotUrl: string | null } {
  const { job, application, resumeLabel } = params;
  const screenshotUrl = buildScreenshotUrl(application.screenshotPath, params.baseUrl);
  const linkPart = screenshotUrl ? ` Confirmation/screenshot: ${screenshotUrl}` : ` Posting: ${job.url}`;

  if (application.mode === 'dry_run') {
    return {
      screenshotUrl,
      replyText: sanitizePlainPhoneText(
        `Saved a dry-run preview for ${job.title} at ${job.company} using ${resumeLabel} (not submitted because Live Mode is off).${linkPart}`,
      ),
    };
  }

  if (application.status === 'submitted') {
    return {
      screenshotUrl,
      replyText: sanitizePlainPhoneText(
        `Done. Submitted ${job.title} to ${job.company} with ${resumeLabel}.${linkPart}`,
      ),
    };
  }

  if (application.status === 'blocked') {
    return {
      screenshotUrl,
      replyText: sanitizePlainPhoneText(
        `${job.company} (${job.title}) paused before submit: ${application.error ?? 'needs one more step'}.${linkPart}`,
      ),
    };
  }

  return {
    screenshotUrl,
    replyText: sanitizePlainPhoneText(
      `Couldn't finish ${job.title} at ${job.company} (${resumeLabel}): ${application.error ?? 'check Dashboard Applications'}.${linkPart}`,
    ),
  };
}

export async function executeApplyWithHoldWindow(params: {
  conversationRepo: ConversationRepository;
  threadKey: string;
  proposalId: string;
  approvalEvidenceMessageId: string;
  job: Job;
  resumeLabel: string;
  holdSeconds: number;
  pollIntervalMs?: number;
  onReadBack?: (text: string, entry: ActiveHoldEntry) => void | Promise<void>;
  onAuditCancel?: (cancelEvidenceMessageId: string, entry: ActiveHoldEntry) => void | Promise<void>;
  runApply: () => Promise<Application>;
  sleepFn?: (ms: number) => Promise<void>;
  baseUrl?: string;
}): Promise<{
  cancelled: boolean;
  cancelledByMessageId: string | null;
  holdSeconds: number;
  readBackText: string | null;
  application: Application | null;
  replyText: string;
  screenshotUrl: string | null;
}> {
  const holdSeconds = clampHoldSeconds(params.holdSeconds);
  const pollMs = Math.max(20, params.pollIntervalMs ?? 250);
  const sleep = params.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  let readBackText: string | null = null;
  if (holdSeconds > 0) {
    const startMs = Date.now();
    const endMs = startMs + holdSeconds * 1000;
    const entry: ActiveHoldEntry = {
      proposalId: params.proposalId,
      jobId: params.job.id,
      company: params.job.company,
      title: params.job.title,
      resumeLabel: params.resumeLabel,
      threadKey: params.threadKey,
      holdStartedAt: new Date(startMs).toISOString(),
      holdEndsAt: new Date(endMs).toISOString(),
    };
    activeHolds.set(params.proposalId, entry);
    readBackText = buildReadBackLine({
      company: params.job.company,
      title: params.job.title,
      resumeLabel: params.resumeLabel,
      holdSeconds,
    });

    try {
      await params.onReadBack?.(readBackText, entry);

      while (Date.now() < endMs) {
        const recent = params.conversationRepo.listEvidenceSince(
          params.threadKey,
          entry.holdStartedAt,
        );
        const cancelHit = recent.find(
          (ev) => ev.id !== params.approvalEvidenceMessageId && isCancelHoldText(ev.text),
        );
        if (cancelHit) {
          const consumed = params.conversationRepo.consumeCancelEvidence({
            evidenceMessageId: cancelHit.id,
            proposalId: params.proposalId,
          });
          if (consumed.ok) {
            await params.onAuditCancel?.(cancelHit.id, entry);
            return {
              cancelled: true,
              cancelledByMessageId: cancelHit.id,
              holdSeconds,
              readBackText,
              application: null,
              replyText: sanitizePlainPhoneText(
                `Got it, held off on sending ${params.job.title} at ${params.job.company}. Nothing was submitted.`,
              ),
              screenshotUrl: null,
            };
          }
        }
        const remaining = endMs - Date.now();
        if (remaining <= 0) break;
        await sleep(Math.min(pollMs, remaining));
      }

      // One final check right at the end of the hold before final submit
      const finalCheck = params.conversationRepo.listEvidenceSince(
        params.threadKey,
        entry.holdStartedAt,
      );
      const finalCancel = finalCheck.find(
        (ev) => ev.id !== params.approvalEvidenceMessageId && isCancelHoldText(ev.text),
      );
      if (finalCancel) {
        const consumed = params.conversationRepo.consumeCancelEvidence({
          evidenceMessageId: finalCancel.id,
          proposalId: params.proposalId,
        });
        if (consumed.ok) {
          await params.onAuditCancel?.(finalCancel.id, entry);
          return {
            cancelled: true,
            cancelledByMessageId: finalCancel.id,
            holdSeconds,
            readBackText,
            application: null,
            replyText: sanitizePlainPhoneText(
              `Got it, held off on sending ${params.job.title} at ${params.job.company}. Nothing was submitted.`,
            ),
            screenshotUrl: null,
          };
        }
      }
    } finally {
      activeHolds.delete(params.proposalId);
    }
  }

  const application = await params.runApply();
  const formatted = buildApplicationResultMessage({
    job: params.job,
    application,
    resumeLabel: params.resumeLabel,
    baseUrl: params.baseUrl,
  });
  return {
    cancelled: false,
    cancelledByMessageId: null,
    holdSeconds,
    readBackText,
    application,
    replyText: formatted.replyText,
    screenshotUrl: formatted.screenshotUrl,
  };
}
