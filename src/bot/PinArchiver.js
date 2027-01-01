const PAGE_SIZE = 50;
const MAX_PAGES = 20;

export class PinArchiver {
  #database;
  #busy = new Set();
  #changedAgain = new Set();
  #latest = new Map();

  constructor(database) {
    this.#database = database;
  }

  async sync(channel) {
    if (!this.#database.isChannelArchived(channel.id)) {
      return;
    }
    if (this.#busy.has(channel.id)) {
      this.#changedAgain.add(channel.id);
      return;
    }

    this.#busy.add(channel.id);
    try {
      // if someone pins something while we're still loading, load everything again
      let upToDate = false;
      while (!upToDate) {
        this.#changedAgain.delete(channel.id);
        this.#latest.delete(channel.id);
        const pins = await this.#fetchAll(channel);
        if (this.#database.isChannelArchived(channel.id)) {
          this.#database.savePins(channel.id, pins);
          if (!this.#database.getHistoryState(channel.id).complete) {
            this.#latest.set(channel.id, pins);
          }
        }
        upToDate = !this.#changedAgain.has(channel.id);
      }
    } finally {
      this.#busy.delete(channel.id);
      this.#changedAgain.delete(channel.id);
    }
  }

  markImported(channelId) {
    const pins = this.#latest.get(channelId);
    if (pins !== undefined) {
      this.#database.savePins(channelId, pins);
    }
  }

  async #fetchAll(channel) {
    const pins = [];
    let before = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const options = { limit: PAGE_SIZE, cache: false };
      if (before !== null) {
        options.before = before;
      }
      const page = await channel.messages.fetchPins(options);
      for (const item of page.items) {
        pins.push({ messageId: item.message.id, pinnedAt: item.pinnedTimestamp });
        before = item.pinnedTimestamp;
      }
      if (!page.hasMore || page.items.length === 0) {
        return pins;
      }
    }
    throw new Error('Discord sent more pins than expected.');
  }
}
