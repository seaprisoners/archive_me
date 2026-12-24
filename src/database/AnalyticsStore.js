const IN_SCOPE = `
  m.guild_id = ?
  AND m.channel_id IN (SELECT value FROM json_each(?))
  AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id)`;

const LOCAL_TIME = "datetime(m.created_at / 1000 + ?, 'unixepoch')";
const TOP = 10;

export class AnalyticsStore {
  #sql;

  constructor(db) {
    this.#sql = {
      total: db.prepare(`SELECT COUNT(*) AS total FROM messages m WHERE ${IN_SCOPE}`),
      topAuthors: db.prepare(`
        SELECT m.author_id, u.username, u.display_name, u.avatar_hash, COUNT(*) AS total
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE ${IN_SCOPE}
        GROUP BY m.author_id ORDER BY total DESC LIMIT ${TOP}`),
      byHour: db.prepare(`
        SELECT CAST(strftime('%H', ${LOCAL_TIME}) AS INTEGER) AS bucket, COUNT(*) AS total
        FROM messages m WHERE ${IN_SCOPE} GROUP BY bucket`),
      byWeekday: db.prepare(`
        SELECT CAST(strftime('%w', ${LOCAL_TIME}) AS INTEGER) AS bucket, COUNT(*) AS total
        FROM messages m WHERE ${IN_SCOPE} GROUP BY bucket`),
      byMonth: db.prepare(`
        SELECT strftime('%Y-%m', ${LOCAL_TIME}) AS bucket, COUNT(*) AS total
        FROM messages m WHERE ${IN_SCOPE} GROUP BY bucket ORDER BY bucket`),
      busiestDay: db.prepare(`
        SELECT date(${LOCAL_TIME}) AS day, COUNT(*) AS total
        FROM messages m WHERE ${IN_SCOPE}
        GROUP BY day ORDER BY total DESC, day DESC LIMIT 1`),
      types: db.prepare(`
        SELECT CASE
                 WHEN EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)
                   OR EXISTS (SELECT 1 FROM message_embeds e WHERE e.message_id = m.id) THEN 'media'
                 WHEN EXISTS (SELECT 1 FROM message_stickers s WHERE s.message_id = m.id)
                   OR EXISTS (SELECT 1 FROM message_emojis e WHERE e.message_id = m.id) THEN 'emoji'
                 ELSE 'text'
               END AS kind,
               COUNT(*) AS total
        FROM messages m WHERE ${IN_SCOPE} GROUP BY kind`),
      topEmojis: db.prepare(`
        SELECT e.emoji_key, e.name, e.is_custom, e.animated, SUM(e.count) AS total
        FROM message_emojis e JOIN messages m ON m.id = e.message_id
        WHERE ${IN_SCOPE}
        GROUP BY e.emoji_key ORDER BY total DESC LIMIT ${TOP}`),
      topStickers: db.prepare(`
        SELECT s.sticker_id, s.name, s.format, COUNT(*) AS total
        FROM message_stickers s JOIN messages m ON m.id = s.message_id
        WHERE ${IN_SCOPE}
        GROUP BY s.sticker_id ORDER BY total DESC LIMIT ${TOP}`),
      topReactions: db.prepare(`
        SELECT r.emoji_key, r.name, r.is_custom, r.animated, SUM(r.count) AS total
        FROM message_reactions r JOIN messages m ON m.id = r.message_id
        WHERE ${IN_SCOPE}
        GROUP BY r.emoji_key ORDER BY total DESC LIMIT ${TOP}`),
      byChannel: db.prepare(`
        SELECT m.channel_id, COUNT(*) AS total
        FROM messages m WHERE ${IN_SCOPE}
        GROUP BY m.channel_id ORDER BY total DESC LIMIT ${TOP}`),
      authorIds: db.prepare(`SELECT DISTINCT m.author_id FROM messages m WHERE ${IN_SCOPE}`),
      memberEvents: db.prepare(`
        SELECT kind, COUNT(*) AS total FROM member_events
        WHERE guild_id = ? AND at >= ? GROUP BY kind`),
    };
  }

  totalMessages(guildId, channelIds) {
    return this.#sql.total.get(guildId, JSON.stringify(channelIds)).total;
  }

  topAuthors(guildId, channelIds) {
    const authors = [];
    for (const row of this.#sql.topAuthors.all(guildId, JSON.stringify(channelIds))) {
      authors.push({
        id: row.author_id,
        username: row.username,
        displayName: row.display_name,
        avatarHash: row.avatar_hash,
        count: row.total,
      });
    }
    return authors;
  }

  messagesByHour(guildId, channelIds, shiftSeconds) {
    return this.#buckets(this.#sql.byHour, guildId, channelIds, shiftSeconds);
  }

  messagesByWeekday(guildId, channelIds, shiftSeconds) {
    return this.#buckets(this.#sql.byWeekday, guildId, channelIds, shiftSeconds);
  }

  messagesByMonth(guildId, channelIds, shiftSeconds) {
    return this.#buckets(this.#sql.byMonth, guildId, channelIds, shiftSeconds);
  }

  busiestDay(guildId, channelIds, shiftSeconds) {
    const row = this.#sql.busiestDay.get(shiftSeconds, guildId, JSON.stringify(channelIds));
    if (row === undefined) {
      return null;
    }
    return { date: row.day, count: row.total };
  }

  messageTypes(guildId, channelIds) {
    const types = { text: 0, media: 0, emoji: 0 };
    for (const row of this.#sql.types.all(guildId, JSON.stringify(channelIds))) {
      types[row.kind] = row.total;
    }
    return types;
  }

  topEmojis(guildId, channelIds) {
    const emojis = [];
    for (const row of this.#sql.topEmojis.all(guildId, JSON.stringify(channelIds))) {
      emojis.push(this.#emoji(row));
    }
    return emojis;
  }

  topReactions(guildId, channelIds) {
    const reactions = [];
    for (const row of this.#sql.topReactions.all(guildId, JSON.stringify(channelIds))) {
      reactions.push(this.#emoji(row));
    }
    return reactions;
  }

  topStickers(guildId, channelIds) {
    const stickers = [];
    for (const row of this.#sql.topStickers.all(guildId, JSON.stringify(channelIds))) {
      stickers.push({ id: row.sticker_id, name: row.name, format: row.format, count: row.total });
    }
    return stickers;
  }

  messagesByChannel(guildId, channelIds) {
    const channels = [];
    for (const row of this.#sql.byChannel.all(guildId, JSON.stringify(channelIds))) {
      channels.push({ channelId: row.channel_id, count: row.total });
    }
    return channels;
  }

  authorIds(guildId, channelIds) {
    const ids = [];
    for (const row of this.#sql.authorIds.all(guildId, JSON.stringify(channelIds))) {
      ids.push(row.author_id);
    }
    return ids;
  }

  memberChanges(guildId, sinceMs) {
    const changes = { joined: 0, left: 0 };
    for (const row of this.#sql.memberEvents.all(guildId, sinceMs)) {
      if (row.kind === 'join') {
        changes.joined = row.total;
      } else if (row.kind === 'leave') {
        changes.left = row.total;
      }
    }
    return changes;
  }

  #buckets(statement, guildId, channelIds, shiftSeconds) {
    const buckets = [];
    for (const row of statement.all(shiftSeconds, guildId, JSON.stringify(channelIds))) {
      buckets.push({ bucket: row.bucket, count: row.total });
    }
    return buckets;
  }

  #emoji(row) {
    return { key: row.emoji_key, name: row.name, isCustom: row.is_custom === 1, animated: row.animated === 1, count: row.total };
  }
}
