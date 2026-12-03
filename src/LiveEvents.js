import { EventEmitter } from 'node:events';

const EVENT = 'message';

export class LiveEvents {
  #emitter = new EventEmitter();

  constructor() {
    this.#emitter.setMaxListeners(0);
  }

  created(channelId, messageId) {
    this.#emitter.emit(EVENT, { type: 'created', channelId, messageId });
  }

  updated(channelId, messageId) {
    this.#emitter.emit(EVENT, { type: 'updated', channelId, messageId });
  }

  deleted(channelId, messageId) {
    this.#emitter.emit(EVENT, { type: 'deleted', channelId, messageId });
  }

  subscribe(listener) {
    this.#emitter.on(EVENT, listener);
    return () => this.#emitter.off(EVENT, listener);
  }
}
