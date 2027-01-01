import { avatarUrl, SMALL_PICTURE } from './cdn.js';
import { personName } from './people.js';
import { isSnowflake } from './security.js';

const DISCORD_EPOCH = 1420070400000n;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_MONTHS = 24;
const REMEMBER_MS = 60 * 1000;
const MAX_REMEMBERED = 200;

export function accountCreatedYear(userId) {
  if (!isSnowflake(userId)) {
    return null;
  }
  // discord ids have the time they were made inside them, the last 22 bits are something else
  const millisecondsSinceDiscordEpoch = BigInt(userId) >> 22n;
  const createdAt = Number(millisecondsSinceDiscordEpoch + DISCORD_EPOCH);
  return new Date(createdAt).getUTCFullYear();
}

function fillBuckets(rows, size) {
  const counts = [];
  for (let i = 0; i < size; i++) {
    counts.push(0);
  }
  for (const row of rows) {
    if (Number.isInteger(row.bucket) && row.bucket >= 0 && row.bucket < size) {
      counts[row.bucket] = row.count;
    }
  }
  return counts;
}

function monthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function fillMonths(rows) {
  if (rows.length === 0) {
    return [];
  }

  const counts = new Map();
  for (const row of rows) {
    counts.set(row.bucket, row.count);
  }

  const first = rows[0].bucket.split('-');
  const last = rows[rows.length - 1].bucket.split('-');
  let year = Number(first[0]);
  let month = Number(first[1]);
  const lastYear = Number(last[0]);
  const lastMonth = Number(last[1]);

  const months = [];
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const key = monthKey(year, month);
    let count = 0;
    if (counts.has(key)) {
      count = counts.get(key);
    }
    months.push({ month: key, count: count });

    month = month + 1;
    if (month > 12) {
      month = 1;
      year = year + 1;
    }
  }

  if (months.length > MAX_MONTHS) {
    return months.slice(months.length - MAX_MONTHS);
  }
  return months;
}

export class AnalyticsReport {
  #database;
  #remembered = new Map();

  constructor(database) {
    this.#database = database;
  }

  build(guildId, channels, timezoneOffsetMinutes) {
    const channelIdList = [];
    for (const channel of channels) {
      channelIdList.push(channel.id);
    }
    channelIdList.sort();
    const key = `${guildId}|${timezoneOffsetMinutes}|${channelIdList.join(',')}`;

    const now = Date.now();
    const saved = this.#remembered.get(key);
    if (saved !== undefined && saved.until > now) {
      return saved.report;
    }

    const report = this.#calculate(guildId, channels, timezoneOffsetMinutes);
    if (this.#remembered.size >= MAX_REMEMBERED) {
      this.#remembered.clear();
    }
    this.#remembered.set(key, { report: report, until: now + REMEMBER_MS });
    return report;
  }

  #calculate(guildId, channels, timezoneOffsetMinutes) {
    const store = this.#database.analytics;
    const shiftSeconds = -timezoneOffsetMinutes * 60;

    const channelIds = [];
    const channelNames = new Map();
    for (const channel of channels) {
      channelIds.push(channel.id);
      channelNames.set(channel.id, channel.name);
    }

    const topAuthors = [];
    for (const author of store.topAuthors(guildId, channelIds)) {
      topAuthors.push({
        id: author.id,
        name: personName(author, 'Deleted User'),
        avatarUrl: avatarUrl(author.id, author.avatarHash, SMALL_PICTURE),
        count: author.count,
      });
    }

    const topChannels = [];
    for (const row of store.messagesByChannel(guildId, channelIds)) {
      topChannels.push({ id: row.channelId, name: channelNames.get(row.channelId), count: row.count });
    }

    const now = Date.now();
    return {
      totalMessages: store.totalMessages(guildId, channelIds),
      topAuthors: topAuthors,
      byHour: fillBuckets(store.messagesByHour(guildId, channelIds, shiftSeconds), 24),
      byWeekday: fillBuckets(store.messagesByWeekday(guildId, channelIds, shiftSeconds), 7),
      byMonth: fillMonths(store.messagesByMonth(guildId, channelIds, shiftSeconds)),
      messageTypes: store.messageTypes(guildId, channelIds),
      topEmojis: store.topEmojis(guildId, channelIds),
      topStickers: store.topStickers(guildId, channelIds),
      topReactions: store.topReactions(guildId, channelIds),
      topChannels: topChannels,
      accountYears: this.#accountYears(store.authorIds(guildId, channelIds)),
      members: {
        week: store.memberChanges(guildId, now - 7 * DAY_MS),
        month: store.memberChanges(guildId, now - 30 * DAY_MS),
        year: store.memberChanges(guildId, now - 365 * DAY_MS),
      },
    };
  }

  #accountYears(userIds) {
    const counts = new Map();
    let total = 0;
    let people = 0;
    for (const userId of userIds) {
      const year = accountCreatedYear(userId);
      if (year === null) {
        continue;
      }
      let count = 0;
      if (counts.has(year)) {
        count = counts.get(year);
      }
      counts.set(year, count + 1);
      total = total + year;
      people = people + 1;
    }

    if (people === 0) {
      return { average: null, byYear: [] };
    }

    const years = Array.from(counts.keys());
    years.sort((a, b) => a - b);
    const byYear = [];
    for (const year of years) {
      byYear.push({ year: year, count: counts.get(year) });
    }

    return {
      average: Math.round((total / people) * 10) / 10,
      byYear: byYear,
    };
  }
}
