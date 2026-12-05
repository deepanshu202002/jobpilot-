import { EventEmitter } from 'node:events';
import type { SSEEvent } from '@jobpilot/shared';

export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emit(event: SSEEvent): void {
    this.emitter.emit('sse', event);
  }

  subscribe(listener: (event: SSEEvent) => void): () => void {
    this.emitter.on('sse', listener);
    return () => {
      this.emitter.off('sse', listener);
    };
  }
}
