import { cardsOf } from '../cards.js';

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
  #toFill = [];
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
    while (this.#queue.length > 0 || this.#toFill.length > 0) {
      if (this.#queue.length === 0) {
        await this.#fillNextPage();
        continue;
      }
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
      this.#toFill.push({ channel: channel, ids: this.#database.getEmptyMessageIds(channel.id) });
    }
    this.#running = null;
  }

  #savesText(channelId) {
    if (!this.#database.isChannelArchived(channelId)) {
      return false;
    }
    const settings = this.#database.getGuildSettings(this.#database.getChannel(channelId).guildId);
    return settings !== null && settings.archiveText;
  }

  // messages that were saved before the bot could read the boxes that other bots send
  async #fillNextPage() {
    const job = this.#toFill[0];
    if (job.ids.length === 0 || !this.#savesText(job.channel.id)) {
      this.#toFill.shift();
      return;
    }

    let page;
    try {
      page = await job.channel.messages.fetch({ limit: PAGE_SIZE, before: String(BigInt(job.ids[0]) + 1n) });
    } catch (error) {
      console.error(`[history] loading the empty messages of channel ${job.channel.id} failed:`, error.message);
      this.#toFill.shift();
      return;
    }

    let oldest = 0n;
    if (page.size === PAGE_SIZE) {
      oldest = BigInt(oldestId(page));
    }
    const cardsById = new Map();
    while (job.ids.length > 0 && BigInt(job.ids[0]) >= oldest) {
      const id = job.ids.shift();
      let cards = [];
      if (page.has(id)) {
        cards = cardsOf(page.get(id));
      }
      cardsById.set(id, cards);
    }
    this.#database.fillEmptyMessages(cardsById);
  }

  async #loadPins(channel) {
    try {
      await this.#pins.sync(channel);
    } catch (error) {
      console.error(`[history] loading the pins of channel ${channel.id} failed:`, error.message);
    }
  }

  // goes back 100 messages at a time and saves where it is, so it can continue there after a restart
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

  // gets the messages that were sent while the bot was off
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
