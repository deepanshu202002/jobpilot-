import { ConflictError } from '@jobpilot/shared';

export class RunLock {
  private activeRunId: string | null = null;
  private acquiredAt: number | null = null;

  acquire(runId: string): void {
    if (this.activeRunId !== null) {
      throw new ConflictError(`Pipeline run ${this.activeRunId} is already in progress`, {
        activeRunId: this.activeRunId,
      });
    }
    this.activeRunId = runId;
    this.acquiredAt = Date.now();
  }

  release(runId: string): void {
    if (this.activeRunId === runId) {
      this.activeRunId = null;
      this.acquiredAt = null;
    }
  }

  forceClear(): void {
    this.activeRunId = null;
    this.acquiredAt = null;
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
