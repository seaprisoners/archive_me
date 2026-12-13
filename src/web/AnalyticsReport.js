import { avatarUrl } from './cdn.js';

const DISCORD_EPOCH = 1420070400000n;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_MONTHS = 24;

export function accountCreatedYear(userId) {
  if (!/^\d{17,20}$/.test(userId)) return null;
  const createdAt = Number((BigInt(userId) >> 22n) + DISCORD_EPOCH);
  return new Date(createdAt).getUTCFullYear();
}

function fillBuckets(rows, size) {
  const counts = new Array(size).fill(0);
  for (const row of rows) counts[row.bucket] = row.count;
  return counts;
}

function fillMonths(rows) {
  if (rows.length === 0) return [];
  const counts = new Map(rows.map((row) => [row.bucket, row.count]));
  const [firstYear, firstMonth] = rows[0].bucket.split('-').map(Number);
  const [lastYear, lastMonth] = rows.at(-1).bucket.split('-').map(Number);

  const months = [];
  let year = firstYear;
  let month = firstMonth;
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    months.push({ month: key, count: counts.get(key) ?? 0 });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months.slice(-MAX_MONTHS);
}

export class AnalyticsReport {
  #database;

  constructor(database) {
    this.#database = database;
  }

  build(guildId, channels, timezoneOffsetMinutes) {
    const store = this.#database.analytics;
    const channelIds = channels.map((channel) => channel.id);
    const shiftSeconds = -timezoneOffsetMinutes * 60;
    const channelNames = new Map(channels.map((channel) => [channel.id, channel.name]));

    return {
      totalMessages: store.totalMessages(guildId, channelIds),
      topAuthors: store.topAuthors(guildId, channelIds).map((author) => ({
        id: author.id,
        name: author.displayName ?? author.username ?? 'Deleted User',
        avatarUrl: avatarUrl(author.id, author.avatarHash),
        count: author.count,
      })),
      byHour: fillBuckets(store.messagesByHour(guildId, channelIds, shiftSeconds), 24),
      byWeekday: fillBuckets(store.messagesByWeekday(guildId, channelIds, shiftSeconds), 7),
      byMonth: fillMonths(store.messagesByMonth(guildId, channelIds, shiftSeconds)),
      busiestDay: store.busiestDay(guildId, channelIds, shiftSeconds),
      messageTypes: store.messageTypes(guildId, channelIds),
      topEmojis: store.topEmojis(guildId, channelIds),
      topStickers: store.topStickers(guildId, channelIds),
      topReactions: store.topReactions(guildId, channelIds),
      topChannels: store.messagesByChannel(guildId, channelIds).map((row) => ({
        id: row.channelId,
        name: channelNames.get(row.channelId),
        count: row.count,
      })),
      accountYears: this.#accountYears(store.authorIds(guildId, channelIds)),
      members: {
        week: store.memberChanges(guildId, Date.now() - 7 * DAY_MS),
        month: store.memberChanges(guildId, Date.now() - 30 * DAY_MS),
        year: store.memberChanges(guildId, Date.now() - 365 * DAY_MS),
      },
    };
  }

  #accountYears(userIds) {
    const years = userIds.map(accountCreatedYear).filter((year) => year !== null);
    if (years.length === 0) return { average: null, byYear: [] };

    const counts = new Map();
    for (const year of years) counts.set(year, (counts.get(year) ?? 0) + 1);
    const average = years.reduce((sum, year) => sum + year, 0) / years.length;

    return {
      average: Math.round(average * 10) / 10,
      byYear: [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([year, count]) => ({ year, count })),
    };
  }
}
