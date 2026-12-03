const HEARTBEAT_MS = 25_000;
const MAX_STREAMS_PER_USER = 5;

export class LiveFeed {
  #live;
  #database;
  #access;
  #presenter;
  #attachments;
  #sessions;
  #openStreams = new Map();

  constructor({ live, database, access, presenter, attachments, sessions }) {
    this.#live = live;
    this.#database = database;
    this.#access = access;
    this.#presenter = presenter;
    this.#attachments = attachments;
    this.#sessions = sessions;
  }

  open(req, res, channel) {
    const { userId } = req.user;
    const open = this.#openStreams.get(userId) ?? 0;
    if (open >= MAX_STREAMS_PER_USER) return res.status(429).json({ error: 'Too many live connections open.' });
    this.#openStreams.set(userId, open + 1);

    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write(': connected\n\n');

    let closed = false;
    let queue = Promise.resolve();
    const send = (payload) => !closed && res.write(`data: ${JSON.stringify(payload)}\n\n`);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);

    const cleanUp = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      this.#openStreams.set(userId, (this.#openStreams.get(userId) ?? 1) - 1);
      if (this.#openStreams.get(userId) <= 0) this.#openStreams.delete(userId);
      res.end();
    };

    const unsubscribe = this.#live.subscribe((event) => {
      if (event.channelId !== channel.id) return;
      queue = queue
        .then(() => this.#forward(event, req, channel, send, cleanUp))
        .catch((error) => console.error('[web] live update failed:', error.message));
    });

    req.on('close', cleanUp);
  }

  async #forward(event, req, channel, send, close) {
    const stillAllowed = this.#sessions.read(req) && (await this.#access.canReadChannel(channel.id, req.user.userId));
    if (!stillAllowed) return close();

    if (event.type === 'deleted') return send({ type: 'deleted', messageId: event.messageId });

    const message = this.#database.getMessage(event.messageId);
    if (!message) return;
    await this.#attachments.prepare([message]);

    const visible = await this.#access.getVisibleChannels(channel.guildId, req.user.userId);
    const { messages, mentions } = this.#presenter.present([message], visible);
    send({ type: event.type, message: messages[0], mentions });
  }
}
