import { EventEmitter } from 'node:events';
import type { SseEvent } from './types.js';

export class DevDockEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emit(event: SseEvent): void {
    this.emitter.emit('event', event);
  }

  subscribe(listener: (event: SseEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => {
      this.emitter.off('event', listener);
    };
  }
}
