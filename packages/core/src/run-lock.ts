import { ConflictError } from '@jobpilot/shared';

export class RunLock {
  private activeRunId: string | null = null;
  private acquiredAt: number | null = null;
  private abortController: AbortController | null = null;
  private cancelRequestedForRunId: string | null = null;

  acquire(runId: string): void {
    if (this.activeRunId !== null) {
      throw new ConflictError(`Pipeline run ${this.activeRunId} is already in progress`, {
        activeRunId: this.activeRunId,
      });
    }
    this.activeRunId = runId;
    this.acquiredAt = Date.now();
    this.abortController = new AbortController();
    this.cancelRequestedForRunId = null;
  }

  requestCancel(runId?: string): string | null {
    if (!this.activeRunId) return null;
    if (runId && this.activeRunId !== runId) return null;
    this.cancelRequestedForRunId = this.activeRunId;
    this.abortController?.abort();
    return this.activeRunId;
  }

  isCancelled(runId?: string): boolean {
    if (!this.cancelRequestedForRunId) return false;
    return runId
      ? this.cancelRequestedForRunId === runId
      : this.activeRunId === this.cancelRequestedForRunId;
  }

  getSignal(runId?: string): AbortSignal | undefined {
    if (!this.abortController) return undefined;
    if (runId && this.activeRunId !== runId) return undefined;
    return this.abortController.signal;
  }

  release(runId: string): void {
    if (this.activeRunId === runId) {
      this.activeRunId = null;
      this.acquiredAt = null;
      this.abortController = null;
      this.cancelRequestedForRunId = null;
    }
  }

  forceClear(): void {
    this.activeRunId = null;
    this.acquiredAt = null;
    this.abortController = null;
    this.cancelRequestedForRunId = null;
  }

  isLocked(): boolean {
    return this.activeRunId !== null;
  }

  getActiveRunId(): string | null {
    return this.activeRunId;
  }

  getAcquiredAt(): number | null {
    return this.acquiredAt;
  }
}
