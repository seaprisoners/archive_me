import { homeConnection } from './security.js';

const HEARTBEAT_MS = 25 * 1000;
const MAX_STREAMS_PER_USER = 5;
const MAX_STREAMS_PER_ADDRESS = 20;
const MAX_WAITING_EVENTS = 1000;
const MAX_UNSENT_BYTES = 1024 * 1024;

function countOf(counts, key) {
  if (counts.has(key)) {
    return counts.get(key);
  }
  return 0;
}

function addTo(counts, key, change) {
  const total = countOf(counts, key) + change;
  if (total > 0) {
    counts.set(key, total);
  } else {
    counts.delete(key);
  }
}

export class LiveFeed {
  #live;
  #database;
  #access;
  #presenter;
  #attachments;
  #sessions;
  #streamsPerUser = new Map();
  #streamsPerAddress = new Map();

  constructor({ live, database, access, presenter, attachments, sessions }) {
    this.#live = live;
    this.#database = database;
    this.#access = access;
    this.#presenter = presenter;
    this.#attachments = attachments;
    this.#sessions = sessions;
  }

  open(req, res, channel) {
    if (res.destroyed) {
      return;
    }
    const userId = req.user.userId;
    const address = homeConnection(req.ip);
    const tooManyForUser = countOf(this.#streamsPerUser, userId) >= MAX_STREAMS_PER_USER;
    const tooManyForAddress = countOf(this.#streamsPerAddress, address) >= MAX_STREAMS_PER_ADDRESS;
    if (tooManyForUser || tooManyForAddress) {
      res.status(429).json({ error: 'Too many live connections open.' });
      return;
    }
    addTo(this.#streamsPerUser, userId, 1);
    addTo(this.#streamsPerAddress, address, 1);

    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write(': connected\n\n');

    const stream = { req, res, channel, userId, address, closed: false, busy: false, waiting: [], heartbeat: null, unsubscribe: null };

    stream.heartbeat = setInterval(() => {
      this.#write(stream, ': ping\n\n');
    }, HEARTBEAT_MS);

    stream.unsubscribe = this.#live.subscribe((event) => {
      if (event.channelId !== channel.id || stream.closed) {
        return;
      }
      if (stream.waiting.length >= MAX_WAITING_EVENTS) {
        this.#close(stream);
        return;
      }
      stream.waiting.push(event);
      this.#work(stream);
    });

    req.on('close', () => {
      this.#close(stream);
    });
  }

  #close(stream) {
    if (stream.closed) {
      return;
    }
    stream.closed = true;
    clearInterval(stream.heartbeat);
    stream.unsubscribe();

    addTo(this.#streamsPerUser, stream.userId, -1);
    addTo(this.#streamsPerAddress, stream.address, -1);
    stream.res.end();
  }

  async #work(stream) {
    if (stream.busy) {
      return;
    }
    stream.busy = true;
    while (stream.waiting.length > 0 && !stream.closed) {
      const event = stream.waiting.shift();
      try {
        await this.#forward(stream, event);
      } catch (error) {
        console.error('[web] live update failed:', error.message);
      }
    }
    stream.busy = false;
  }

  #write(stream, text) {
    if (stream.closed) {
      return;
    }
    if (stream.res.writableLength > MAX_UNSENT_BYTES) {
      this.#close(stream);
      return;
    }
    stream.res.write(text);
  }

  #send(stream, payload) {
    this.#write(stream, `data: ${JSON.stringify(payload)}\n\n`);
  }

  async #forward(stream, event) {
    const session = this.#sessions.read(stream.req);
    if (session === null) {
      this.#close(stream);
      return;
    }
    const allowed = await this.#access.canReadChannel(stream.channel.id, stream.userId);
    if (!allowed) {
      this.#close(stream);
      return;
    }

    if (event.type === 'deleted') {
      this.#send(stream, { type: 'deleted', messageId: event.messageId });
      return;
    }

    const message = this.#database.getMessage(event.messageId);
    if (message === null) {
      return;
    }
    await this.#attachments.prepare([message]);

    const visible = await this.#access.getVisibleChannels(stream.channel.guildId, stream.userId);
    const presented = this.#presenter.present([message], visible);
    this.#send(stream, { type: event.type, message: presented.messages[0], mentions: presented.mentions });
  }
}
