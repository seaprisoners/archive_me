import { AuditLogEvent, PermissionFlagsBits } from 'discord.js';

const WAIT_MS = 2000;
const TRIES = 2;
const ENTRIES_PER_CHECK = 50;
const OLDEST_ENTRY_MS = 10 * 60 * 1000;
const FRESH_ENTRY_MS = 15 * 1000;

const NOT_CHECKED = Object.freeze({ checked: false, userId: null, user: null });
const NOBODY_FOUND = Object.freeze({ checked: true, userId: null, user: null });

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class DeleterLookup {
  #waitMs;
  #usedCounts = new Map();
  #lookedBefore = new Set();
  #waiting = new Map();

  constructor({ waitMs }) {
    this.#waitMs = waitMs;
    if (waitMs === undefined) {
      this.#waitMs = WAIT_MS;
    }
  }

  async remember(guild) {
    if (!this.#mayLook(guild)) {
      return;
    }
    const entries = await this.#loadEntries(guild);
    this.#rememberCounts(guild.id, entries);
  }

  findForMessage(guild, channelId, authorId) {
    return this.#find(guild, { type: AuditLogEvent.MessageDelete, channelId: channelId, targetId: authorId });
  }

  findForBulkDelete(guild, channelId) {
    return this.#find(guild, { type: AuditLogEvent.MessageBulkDelete, channelId: channelId, targetId: channelId });
  }

  #find(guild, question) {
    if (!this.#mayLook(guild)) {
      return Promise.resolve(NOT_CHECKED);
    }
    return new Promise((resolve) => {
      const waiting = { question: question, tries: 0, resolve: resolve };
      if (this.#waiting.has(guild.id)) {
        this.#waiting.get(guild.id).push(waiting);
        return;
      }
      this.#waiting.set(guild.id, [waiting]);
      this.#answerAll(guild);
    });
  }

  #mayLook(guild) {
    if (!guild || !guild.members || !guild.members.me) {
      return false;
    }
    return guild.members.me.permissions.has(PermissionFlagsBits.ViewAuditLog);
  }

  async #answerAll(guild) {
    const waiting = this.#waiting.get(guild.id);
    while (waiting.length > 0) {
      await sleep(this.#waitMs);
      let entries;
      try {
        entries = await this.#loadEntries(guild);
      } catch (error) {
        console.error('[bot] reading the Discord audit log failed:', error.message);
        for (const item of waiting.splice(0)) {
          item.resolve(NOT_CHECKED);
        }
        break;
      }

      for (const item of waiting.splice(0)) {
        const entry = this.#findEntry(guild.id, entries, item.question);
        item.tries = item.tries + 1;
        if (entry !== null) {
          item.resolve({ checked: true, userId: entry.executorId, user: entry.executor });
        } else if (item.tries >= TRIES) {
          item.resolve(NOBODY_FOUND);
        } else {
          waiting.push(item);
        }
      }
      if (waiting.length === 0) {
        this.#rememberCounts(guild.id, entries);
      }
    }
    this.#waiting.delete(guild.id);
  }

  async #loadEntries(guild) {
    const entries = [];
    for (const type of [AuditLogEvent.MessageDelete, AuditLogEvent.MessageBulkDelete]) {
      const logs = await guild.fetchAuditLogs({ type: type, limit: ENTRIES_PER_CHECK });
      for (const entry of logs.entries.values()) {
        entries.push(entry);
      }
    }
    return entries;
  }

  #rememberCounts(guildId, entries) {
    const counts = new Map();
    for (const entry of entries) {
      counts.set(entry.id, entry.extra.count);
    }
    this.#usedCounts.set(guildId, counts);
    this.#lookedBefore.add(guildId);
  }

  #findEntry(guildId, entries, question) {
    for (const entry of entries) {
      if (!entry.executorId || entry.action !== question.type || entry.targetId !== question.targetId) {
        continue;
      }
      const isSingle = question.type === AuditLogEvent.MessageDelete;
      if (isSingle && entry.extra.channel.id !== question.channelId) {
        continue;
      }
      const used = this.#usedCount(guildId, entry);
      if (entry.extra.count <= used) {
        continue;
      }
      if (isSingle) {
        this.#usedCounts.get(guildId).set(entry.id, used + 1);
      } else {
        this.#usedCounts.get(guildId).set(entry.id, entry.extra.count);
      }
      return entry;
    }
    return null;
  }

  #usedCount(guildId, entry) {
    const age = Date.now() - entry.createdTimestamp;
    if (age > OLDEST_ENTRY_MS) {
      return entry.extra.count;
    }
    if (!this.#usedCounts.has(guildId)) {
      this.#usedCounts.set(guildId, new Map());
    }
    const counts = this.#usedCounts.get(guildId);
    if (counts.has(entry.id)) {
      return counts.get(entry.id);
    }
    if (!this.#lookedBefore.has(guildId) && age > FRESH_ENTRY_MS + this.#waitMs * TRIES) {
      return entry.extra.count;
    }
    return 0;
  }
}
