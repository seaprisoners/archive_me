const PAGE_SIZE = 100;

const byId = (a, b) => (BigInt(a) < BigInt(b) ? -1 : 1);
const oldestId = (page) => [...page.keys()].sort(byId)[0];
const newestId = (page) => [...page.keys()].sort(byId).at(-1);

export class HistoryImporter {
  #database;
  #archiver;
  #queue = [];
  #running = null;

  constructor(database, archiver) {
    this.#database = database;
    this.#archiver = archiver;
  }

  enqueue(channel) {
    if (!this.#queue.some((queued) => queued.id === channel.id)) this.#queue.push(channel);
    if (!this.#running) this.#running = this.#drain();
    return this.#running;
  }

  async #drain() {
    while (this.#queue.length > 0) {
      const channel = this.#queue[0];
      try {
        await this.#catchUp(channel);
        await this.#importOlder(channel);
      } catch (error) {
        console.error(`[history] import of channel ${channel.id} failed:`, error.message);
      }
      this.#queue.shift();
    }
    this.#running = null;
  }

  async #importOlder(channel) {
    let { cursor, complete } = this.#database.getHistoryState(channel.id);

    while (!complete && this.#database.isChannelArchived(channel.id)) {
      const options = { limit: PAGE_SIZE };
      if (cursor) options.before = cursor;
      const page = await channel.messages.fetch(options);
      for (const message of page.values()) this.#archiver.save(message);

      if (page.size < PAGE_SIZE) {
        this.#database.markHistoryComplete(channel.id);
        complete = true;
      } else {
        cursor = oldestId(page);
        this.#database.setHistoryCursor(channel.id, cursor);
      }
    }
  }

  async #catchUp(channel) {
    let after = this.#database.getNewestMessageId(channel.id);
    if (!after) return;

    while (this.#database.isChannelArchived(channel.id)) {
      const page = await channel.messages.fetch({ limit: PAGE_SIZE, after });
      for (const message of page.values()) this.#archiver.save(message);
      if (page.size < PAGE_SIZE) return;
      after = newestId(page);
    }
  }
}
