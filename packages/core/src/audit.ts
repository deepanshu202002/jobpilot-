import type { AuditActor } from '@jobpilot/shared';
import { redactSecrets } from './secrets.js';

export interface AuditRecordInput {
  runId?: string | null;
  actor: AuditActor;
  action: string;
  target: string;
  payload?: Record<string, unknown>;
}

export type AuditPersistFn = (entry: {
  ts: string;
  runId: string | null;
  actor: AuditActor;
  action: string;
  target: string;
  payload: Record<string, unknown>;
}) => void | Promise<void>;

export class AuditLogger {
  private readonly persist: AuditPersistFn;
  private knownSecrets: string[] = [];

  constructor(persist: AuditPersistFn) {
    this.persist = persist;
  }

  registerSecretForRedaction(secret: string): void {
    if (secret && secret.length >= 4 && !this.knownSecrets.includes(secret)) {
      this.knownSecrets.push(secret);
    }
  }

  async log(input: AuditRecordInput): Promise<void> {
    const sanitizedPayload = redactSecrets(input.payload ?? {}, this.knownSecrets);
    await this.persist({
      ts: new Date().toISOString(),
      runId: input.runId ?? null,
      actor: input.actor,
      action: input.action,
      target: input.target,
      payload: sanitizedPayload,
    });
  }
}
