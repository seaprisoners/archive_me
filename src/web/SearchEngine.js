const FILTER_NAMES = new Set(['from', 'in', 'has', 'before', 'after']);
const MAX_QUERY_LENGTH = 200;
const SCAN_LIMIT = 10_000;
const MAX_RESULTS = 25;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const HAS_CHECKS = new Map([
  ['link', (message) => /https?:\/\//i.test(message.content ?? '')],
  ['file', (message) => message.fileCount > 0],
  ['image', (message) => message.imageCount > 0],
  ['video', (message) => message.videoCount > 0],
  ['sticker', (message) => message.stickerCount > 0],
]);

export class SearchEngine {
  #database;

  constructor(database) {
    this.#database = database;
  }

  static parse(rawQuery) {
    const words = String(rawQuery ?? '').slice(0, MAX_QUERY_LENGTH).toLowerCase().split(/\s+/).filter(Boolean);
    const filters = { from: [], in: [], has: [], before: null, after: null };
    const textWords = [];

    for (let i = 0; i < words.length; i++) {
      const colon = words[i].indexOf(':');
      const name = words[i].slice(0, colon);
      if (colon === -1 || !FILTER_NAMES.has(name)) {
        textWords.push(words[i]);
        continue;
      }

      let value = words[i].slice(colon + 1);
      if (value === '' && i + 1 < words.length) {
        i += 1;
        value = words[i];
      }
      value = value.replace(/^#/, '');

      if (name === 'before' || name === 'after') {
        const time = Date.parse(value);
        if (!Number.isNaN(time)) filters[name] = time;
      } else if (value) {
        filters[name].push(value);
      }
    }

    return { text: textWords.join(' '), filters };
  }

  static isEmpty({ text, filters }) {
    return !text && !filters.from.length && !filters.in.length && !filters.has.length && !filters.before && !filters.after;
  }

  search(guildId, rawQuery, visibleChannels) {
    const query = SearchEngine.parse(rawQuery);
    if (SearchEngine.isEmpty(query)) return { total: 0, ids: [] };

    const channelNames = new Map(visibleChannels.map((channel) => [channel.id, channel.name.toLowerCase()]));
    const matches = this.#database
      .getSearchCandidates(guildId, SCAN_LIMIT)
      .filter((message) => channelNames.has(message.channelId) && SearchEngine.#matches(message, query, channelNames));

    return { total: matches.length, ids: matches.slice(0, MAX_RESULTS).map((message) => message.id) };
  }

  static #matches(message, { text, filters }, channelNames) {
    const author = [message.username, message.displayName].map((name) => name?.toLowerCase());

    if (text && !(message.content ?? '').toLowerCase().includes(text)) return false;
    if (filters.from.length && !filters.from.some((name) => author.includes(name))) return false;
    if (filters.in.length && !filters.in.includes(channelNames.get(message.channelId))) return false;
    if (!filters.has.every((kind) => HAS_CHECKS.get(kind)?.(message))) return false;
    if (filters.before && message.createdAt >= filters.before) return false;
    if (filters.after && message.createdAt < filters.after + ONE_DAY_MS) return false;
    return true;
  }
}
