import { letOthersWork } from './letOthersWork.js';
import { cardTexts } from '../cards.js';

const FILTER_NAMES = ['from', 'in', 'has', 'before', 'after'];
const MAX_QUERY_LENGTH = 200;
const SCAN_LIMIT = 10000;
const SCAN_AT_ONCE = 500;
const MAX_RESULTS = 25;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const LINK = /https?:\/\//i;

function allTextOf(message) {
  const texts = cardTexts(message.cards);
  if (message.content) {
    texts.unshift(message.content);
  }
  return texts.join('\n');
}

function hasKind(message, kind) {
  if (kind === 'link') {
    return LINK.test(allTextOf(message));
  }
  if (kind === 'file') {
    return message.fileCount > 0;
  }
  if (kind === 'image') {
    return message.imageCount > 0;
  }
  if (kind === 'video') {
    return message.videoCount > 0;
  }
  if (kind === 'sticker') {
    return message.stickerCount > 0;
  }
  return false;
}

export class SearchEngine {
  #database;

  constructor(database) {
    this.#database = database;
  }

  static parse(rawQuery) {
    let query = '';
    if (typeof rawQuery === 'string') {
      query = rawQuery;
    }

    const words = [];
    for (const word of query.slice(0, MAX_QUERY_LENGTH).toLowerCase().split(/\s+/)) {
      if (word !== '') {
        words.push(word);
      }
    }

    const filters = { from: [], in: [], has: [], before: null, after: null };
    const textWords = [];

    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const colon = word.indexOf(':');
      const name = word.slice(0, colon);
      if (colon === -1 || !FILTER_NAMES.includes(name)) {
        textWords.push(word);
        continue;
      }

      let value = word.slice(colon + 1);
      if (value === '' && i + 1 < words.length) {
        i = i + 1;
        value = words[i];
      }
      if (value.startsWith('#')) {
        value = value.slice(1);
      }

      if (name === 'before' || name === 'after') {
        const time = Date.parse(value);
        if (!Number.isNaN(time)) {
          filters[name] = time;
        }
      } else if (value !== '') {
        filters[name].push(value);
      }
    }

    return { text: textWords.join(' '), filters: filters };
  }

  static isEmpty(query) {
    const filters = query.filters;
    if (query.text !== '') {
      return false;
    }
    if (filters.from.length > 0 || filters.in.length > 0 || filters.has.length > 0) {
      return false;
    }
    if (filters.before !== null || filters.after !== null) {
      return false;
    }
    return true;
  }

  async search(guildId, rawQuery, visibleChannels) {
    const query = SearchEngine.parse(rawQuery);
    if (SearchEngine.isEmpty(query)) {
      return { total: 0, ids: [] };
    }

    const channelNames = new Map();
    for (const channel of visibleChannels) {
      channelNames.set(channel.id, channel.name.toLowerCase());
    }

    const matchIds = [];
    let scanned = 0;
    let messages = this.#database.getSearchCandidates(guildId, SCAN_AT_ONCE, null);
    while (messages.length > 0) {
      for (const message of messages) {
        if (channelNames.has(message.channelId) && SearchEngine.matches(message, query, channelNames)) {
          matchIds.push(message.id);
        }
      }
      scanned = scanned + messages.length;
      if (scanned >= SCAN_LIMIT || messages.length < SCAN_AT_ONCE) {
        break;
      }
      await letOthersWork();
      messages = this.#database.getSearchCandidates(guildId, SCAN_AT_ONCE, messages[messages.length - 1]);
    }

    return { total: matchIds.length, ids: matchIds.slice(0, MAX_RESULTS) };
  }

  static matches(message, query, channelNames) {
    const text = query.text;
    const filters = query.filters;

    if (text !== '') {
      if (!allTextOf(message).toLowerCase().includes(text)) {
        return false;
      }
    }

    if (filters.from.length > 0) {
      const names = [];
      if (message.username) {
        names.push(message.username.toLowerCase());
      }
      if (message.displayName) {
        names.push(message.displayName.toLowerCase());
      }
      let found = false;
      for (const name of filters.from) {
        if (names.includes(name)) {
          found = true;
        }
      }
      if (!found) {
        return false;
      }
    }

    if (filters.in.length > 0 && !filters.in.includes(channelNames.get(message.channelId))) {
      return false;
    }

    for (const kind of filters.has) {
      if (!hasKind(message, kind)) {
        return false;
      }
    }

    if (filters.before !== null && message.createdAt >= filters.before) {
      return false;
    }
    if (filters.after !== null && message.createdAt < filters.after + ONE_DAY_MS) {
      return false;
    }
    return true;
  }
}
