const PAGE_SIZE = 100;

function oldestId(page) {
  let oldest = null;
  for (const id of page.keys()) {
    if (oldest === null || BigInt(id) < BigInt(oldest)) {
      oldest = id;
    }
  }
  return oldest;
}

function newestId(page) {
  let newest = null;
  for (const id of page.keys()) {
    if (newest === null || BigInt(id) > BigInt(newest)) {
      newest = id;
    }
  }
  return newest;
}

export class HistoryImporter {
  #database;
  #archiver;
  #pins;
  #queue = [];
  #running = null;
  #pinsLoading = Promise.resolve();

  constructor(database, archiver, pins) {
    this.#database = database;
    this.#archiver = archiver;
    this.#pins = pins;
  }

  enqueue(channel) {
    let alreadyQueued = false;
    for (const job of this.#queue) {
      if (job.channel.id === channel.id) {
        alreadyQueued = true;
      }
    }
    if (!alreadyQueued) {
      this.#queue.push({ channel: channel, newestSavedId: this.#database.getNewestMessageId(channel.id) });
      this.#pinsLoading = this.#pinsLoading.then(() => this.#loadPins(channel));
    }
    if (this.#running === null) {
      this.#running = this.#drain();
    }
    return this.#running;
  }

  async #drain() {
    while (this.#queue.length > 0) {
      const job = this.#queue[0];
      const channel = job.channel;
      try {
        await this.#catchUp(channel, job.newestSavedId);
        await this.#importOlder(channel);
      } catch (error) {
        console.error(`[history] import of channel ${channel.id} failed:`, error.message);
      }
      await this.#pinsLoading;
      await this.#loadPins(channel);
      this.#queue.shift();
    }
    this.#running = null;
  }

  async #loadPins(channel) {
    try {
      await this.#pins.sync(channel);
    } catch (error) {
      console.error(`[history] loading the pins of channel ${channel.id} failed:`, error.message);
    }
  }

  async #importOlder(channel) {
    const state = this.#database.getHistoryState(channel.id);
    let cursor = state.cursor;
    let complete = state.complete;

    while (!complete && this.#database.isChannelArchived(channel.id)) {
      const options = { limit: PAGE_SIZE };
      if (cursor) {
        options.before = cursor;
      }
      const page = await channel.messages.fetch(options);
      for (const message of page.values()) {
        this.#archiver.save(message);
      }
      this.#pins.markImported(channel.id);

      if (page.size < PAGE_SIZE) {
        this.#database.markHistoryComplete(channel.id);
        complete = true;
      } else {
        cursor = oldestId(page);
        this.#database.setHistoryCursor(channel.id, cursor);
      }
    }
  }

  async #catchUp(channel, newestSavedId) {
    if (newestSavedId === null) {
      return;
    }

    let after = newestSavedId;
    while (this.#database.isChannelArchived(channel.id)) {
      const page = await channel.messages.fetch({ limit: PAGE_SIZE, after: after });
      for (const message of page.values()) {
        this.#archiver.save(message);
      }
      if (page.size < PAGE_SIZE) {
        return;
      }
      after = newestId(page);
    }
  }
}
