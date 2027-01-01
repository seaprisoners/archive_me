import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AnalyticsStore } from './AnalyticsStore.js';

const SCHEMA_PATH = join(import.meta.dirname, 'schema.sql');
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MEMBER_EVENT_KINDS = ['join', 'leave'];
const EMBED_KINDS = ['gifv', 'image'];

// every database remembers how many of these it already did. so only add new ones at the end, never change old ones
const MIGRATIONS = [
  'ALTER TABLE guilds ADD COLUMN log_deleted INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE guilds ADD COLUMN owner_id TEXT',
  'ALTER TABLE guilds ADD COLUMN removed_at INTEGER',
  'ALTER TABLE channels ADD COLUMN deleted_at INTEGER',
  'ALTER TABLE channels ADD COLUMN permission_snapshot TEXT',
  'CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_guild_time ON messages(guild_id, created_at)',
  'DROP TABLE IF EXISTS deleted_messages',
  'ALTER TABLE guilds DROP COLUMN log_deleted',
  'ALTER TABLE recycle_bin ADD COLUMN deleter_checked INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE channels ADD COLUMN kept_at INTEGER',
  'ALTER TABLE channels ADD COLUMN lost_parent_id TEXT',
  'ALTER TABLE channels ADD COLUMN lost_parent_at INTEGER',
  'ALTER TABLE recycle_bin DROP COLUMN deleter_checked',
  'ALTER TABLE recycle_bin DROP COLUMN deleted_by',
  'ALTER TABLE messages ADD COLUMN cards TEXT',
  'ALTER TABLE guilds ADD COLUMN kept_at INTEGER',
];

const SAME_MOMENT_MS = 60 * 1000;
const NOT_DELETED = 'NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id)';

function toFlag(value) {
  if (value) {
    return 1;
  }
  return 0;
}

function orNull(value) {
  if (value === undefined) {
    return null;
  }
  return value;
}

function timeOrNow(at) {
  if (Number.isFinite(at)) {
    return at;
  }
  return Date.now();
}

function parseJson(text) {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readLimit(limit) {
  const number = Number.parseInt(limit, 10);
  if (Number.isNaN(number)) {
    return DEFAULT_PAGE_SIZE;
  }
  if (number < 1) {
    return 1;
  }
  if (number > MAX_PAGE_SIZE) {
    return MAX_PAGE_SIZE;
  }
  return number;
}

function readBefore(before) {
  const number = Number(before);
  if (before === undefined || before === null || !Number.isFinite(number)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return number;
}

function authorOf(row) {
  return { id: row.author_id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash };
}

export class ArchiveDatabase {
  #db;
  #encryptor;
  #sql;

  constructor(filePath, encryptor) {
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.#db = new DatabaseSync(filePath);
    this.#encryptor = encryptor;

    this.#db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;');
    this.#db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
    this.#migrate();
    this.#sql = this.#prepareStatements();
    this.analytics = new AnalyticsStore(this.#db);
  }

  get schemaVersion() {
    return this.#db.prepare('PRAGMA user_version').get().user_version;
  }

  close() {
    this.#db.close();
  }

  keyFits() {
    const row = this.#db.prepare('SELECT content FROM messages WHERE content IS NOT NULL LIMIT 1').get();
    if (row === undefined) {
      return true;
    }
    try {
      this.#encryptor.decrypt(row.content);
      return true;
    } catch {
      return false;
    }
  }

  async backupTo(filePath) {
    mkdirSync(dirname(filePath), { recursive: true });
    await backup(this.#db, filePath);
  }

  saveGuild({ id, name, iconHash, ownerId }) {
    this.#sql.upsertGuild.run(id, name, orNull(iconHash), orNull(ownerId), Date.now());
  }

  markGuildRemoved(guildId) {
    const result = this.#sql.markGuildRemoved.run(Date.now(), guildId);
    return result.changes === 1;
  }

  deleteGuildsRemovedBefore(olderThanMs) {
    this.#sql.deleteGuildsRemovedBefore.run(Date.now() - olderThanMs);
  }

  keepRemovedGuild(guildId) {
    return this.#sql.keepRemovedGuild.run(Date.now(), guildId).changes === 1;
  }

  deleteGuild(guildId) {
    this.#sql.deleteGuild.run(guildId);
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  getGuild(guildId) {
    const row = this.#sql.getGuild.get(guildId);
    if (row === undefined) {
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      iconHash: row.icon_hash,
      ownerId: row.owner_id,
      removedAt: row.removed_at,
      keptAt: row.kept_at,
    };
  }

  getGuildIds() {
    const ids = [];
    for (const row of this.#sql.getGuildIds.all()) {
      ids.push(row.id);
    }
    return ids;
  }

  getGuildSettings(guildId) {
    const row = this.#sql.getGuildSettings.get(guildId);
    if (row === undefined) {
      return null;
    }
    return {
      archiveText: row.archive_text === 1,
      archiveAttachments: row.archive_attachments === 1,
      archiveStickers: row.archive_stickers === 1,
    };
  }

  updateGuildSettings(guildId, { archiveText, archiveAttachments, archiveStickers }) {
    this.#sql.updateGuildSettings.run(
      toFlag(archiveText),
      toFlag(archiveAttachments),
      toFlag(archiveStickers),
      guildId,
    );
  }

  saveChannel({ id, guildId, name, type, parentId, position, permissionOverwrites }) {
    let snapshot = null;
    if (permissionOverwrites) {
      snapshot = JSON.stringify(permissionOverwrites);
    }
    let safePosition = 0;
    if (Number.isInteger(position)) {
      safePosition = position;
    }
    this.#sql.upsertChannel.run(id, guildId, name, type, orNull(parentId), safePosition, snapshot, Date.now());
  }

  markChannelDeleted(channelId) {
    const result = this.#sql.markChannelDeleted.run(Date.now(), channelId);
    return result.changes === 1;
  }

  keepDeletedChannel(channelId) {
    this.#sql.keepChannel.run(Date.now(), channelId);
  }

  eraseDeletedChannel(channelId) {
    const result = this.#sql.eraseChannel.run(channelId);
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return result.changes > 0;
  }

  setChannelArchived(channelId, isArchived) {
    this.#sql.setChannelArchived.run(toFlag(isArchived), channelId);
  }

  isChannelArchived(channelId) {
    const row = this.#sql.isChannelArchived.get(channelId);
    if (row === undefined) {
      return false;
    }
    return row.is_archived === 1;
  }

  getChannels(guildId) {
    const rows = this.#sql.getChannels.all(guildId);
    const channels = [];
    for (const row of rows) {
      channels.push({
        id: row.id,
        name: row.name,
        type: row.type,
        parentId: this.#categoryOf(row, rows),
        position: row.position,
        isArchived: row.is_archived === 1,
        historyComplete: row.history_complete === 1,
        hasMessages: row.has_messages === 1,
        deletedAt: row.deleted_at,
        keptAt: row.kept_at,
        permissionOverwrites: parseJson(row.permission_snapshot),
      });
    }
    return channels;
  }

  // if a category gets deleted, discord first moves its channels out of it.
  // so if both were deleted in the same minute, the channel still belongs in that category
  #categoryOf(channel, rows) {
    if (channel.parent_id !== null || channel.deleted_at === null || channel.lost_parent_id === null) {
      return channel.parent_id;
    }
    for (const row of rows) {
      if (row.id !== channel.lost_parent_id || row.deleted_at === null) {
        continue;
      }
      if (Math.abs(row.deleted_at - channel.lost_parent_at) < SAME_MOMENT_MS) {
        return row.id;
      }
    }
    return null;
  }

  getChannel(channelId) {
    const row = this.#sql.getChannel.get(channelId);
    if (row === undefined) {
      return null;
    }
    return { id: row.id, guildId: row.guild_id, name: row.name, isArchived: row.is_archived === 1, deletedAt: row.deleted_at };
  }

  getArchivedChannelIds() {
    const ids = [];
    for (const row of this.#sql.getArchivedChannelIds.all()) {
      ids.push(row.id);
    }
    return ids;
  }

  getHistoryState(channelId) {
    const row = this.#sql.getHistoryState.get(channelId);
    if (row === undefined) {
      return { cursor: null, complete: false };
    }
    return { cursor: row.history_cursor, complete: row.history_complete === 1 };
  }

  setHistoryCursor(channelId, cursor) {
    this.#sql.setHistoryCursor.run(cursor, channelId);
  }

  markHistoryComplete(channelId) {
    this.#sql.markHistoryComplete.run(channelId);
  }

  getNewestMessageId(channelId) {
    const row = this.#sql.getNewestMessageId.get(channelId);
    if (row === undefined) {
      return null;
    }
    return row.id;
  }

  saveUser({ id, username, displayName, avatarHash }) {
    if (this.isOptedOut(id)) {
      return;
    }
    this.#sql.upsertUser.run(id, username, orNull(displayName), orNull(avatarHash));
  }

  getUser(userId) {
    const row = this.#sql.getUser.get(userId);
    if (row === undefined) {
      return null;
    }
    return { id: row.id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash };
  }

  getUserIds() {
    const ids = [];
    for (const row of this.#sql.getUserIds.all()) {
      ids.push(row.id);
    }
    return ids;
  }

  updateAvatar(userId, avatarHash) {
    this.#sql.updateAvatar.run(orNull(avatarHash), userId);
  }

  forgetUser(userId) {
    this.#transaction(() => {
      this.#sql.deleteMessagesByAuthor.run(userId);
      this.#sql.deleteMemberEventsByUser.run(userId);
      this.#sql.deleteUser.run(userId);
      this.#sql.deleteSessionsForUser.run(userId);
      this.#sql.insertOptOut.run(userId, Date.now());
    });
    // deleted text can still be in the .db-wal file, this empties it
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  createSession(tokenHash, { id, username, displayName, avatarHash }, expiresAt) {
    this.#sql.insertSession.run(tokenHash, id, username, orNull(displayName), orNull(avatarHash), Date.now(), expiresAt);
  }

  getSession(tokenHash) {
    const row = this.#sql.getSession.get(tokenHash, Date.now());
    if (row === undefined) {
      return null;
    }
    return { userId: row.user_id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash };
  }

  deleteSession(tokenHash) {
    this.#sql.deleteSession.run(tokenHash);
  }

  deleteExpiredSessions() {
    this.#sql.deleteExpiredSessions.run(Date.now());
  }

  isOptedOut(userId) {
    return this.#sql.isOptedOut.get(userId) !== undefined;
  }

  saveMessage(message) {
    const id = message.id;
    this.#transaction(() => {
      this.#sql.insertMessage.run(
        id,
        message.channelId,
        message.guildId,
        message.authorId,
        this.#encryptor.encrypt(message.content),
        message.createdAt,
        orNull(message.editedAt),
        this.#encryptCards(message.content, message.cards),
      );

      if (Array.isArray(message.attachments)) {
        for (const file of message.attachments) {
          this.#sql.insertAttachment.run(
            file.id,
            id,
            this.#encryptor.encrypt(file.filename),
            this.#encryptor.encrypt(file.url),
            orNull(file.contentType),
            orNull(file.size),
          );
        }
      }
      if (Array.isArray(message.emojis)) {
        this.#insertEmojis(id, message.emojis);
      }
      if (Array.isArray(message.stickers)) {
        for (const sticker of message.stickers) {
          this.#sql.insertSticker.run(id, sticker.id, sticker.name, sticker.format);
        }
      }
      if (Array.isArray(message.embeds)) {
        this.#insertEmbeds(id, message.embeds);
      }
      if (Array.isArray(message.reactions)) {
        for (const reaction of message.reactions) {
          this.setReactionCount(id, reaction);
        }
      }
    });
  }

  setReactionCount(messageId, reaction) {
    if (reaction.count > 0) {
      this.#sql.upsertReaction.run(
        messageId,
        reaction.key,
        orNull(reaction.name),
        toFlag(reaction.isCustom),
        toFlag(reaction.animated),
        reaction.count,
        messageId,
      );
    } else {
      this.#sql.deleteReaction.run(messageId, reaction.key);
    }
  }

  savePins(channelId, pins, at) {
    const now = timeOrNow(at);
    this.#transaction(() => {
      const current = new Set();
      for (const pin of pins) {
        current.add(pin.messageId);
        this.#sql.upsertPin.run(pin.messageId, pin.pinnedAt, pin.messageId, channelId);
      }
      for (const row of this.#sql.getCurrentPinIds.all(channelId)) {
        if (!current.has(row.message_id)) {
          this.#sql.markUnpinned.run(now, row.message_id);
        }
      }
    });
  }

  getPins(channelId, limit) {
    const pins = [];
    for (const row of this.#sql.getPins.all(channelId, limit)) {
      const message = this.#presentMessage(row);
      message.pinnedAt = row.pinned_at;
      message.unpinnedAt = row.unpinned_at;
      pins.push(message);
    }
    return pins;
  }

  clearReactions(messageId) {
    this.#sql.deleteReactions.run(messageId);
  }

  editMessage(messageId, newContent, editedAt, emojis, embeds, cards) {
    this.#transaction(() => {
      const result = this.#sql.editMessage.run(this.#encryptor.encrypt(newContent), orNull(editedAt), messageId);
      if (result.changes === 0) {
        return;
      }
      if (Array.isArray(cards)) {
        this.#sql.setCards.run(this.#encryptCards(newContent, cards), messageId);
      }
      this.#sql.deleteEmojis.run(messageId);
      if (Array.isArray(emojis)) {
        this.#insertEmojis(messageId, emojis);
      }
      if (Array.isArray(embeds)) {
        this.#sql.deleteEmbeds.run(messageId);
        this.#insertEmbeds(messageId, embeds);
      }
    });
  }

  getEmptyMessageIds(channelId) {
    const ids = [];
    for (const row of this.#sql.getEmptyMessageIds.all(channelId)) {
      ids.push(row.id);
    }
    return ids;
  }

  fillEmptyMessages(cardsById) {
    this.#transaction(() => {
      for (const [messageId, cards] of cardsById) {
        this.#sql.setCards.run(this.#encryptCards('', cards), messageId);
      }
    });
  }

  editEmbeds(messageId, embeds) {
    this.#transaction(() => {
      if (this.#sql.getMessageOwner.get(messageId) === undefined) {
        return;
      }
      this.#sql.deleteEmbeds.run(messageId);
      this.#insertEmbeds(messageId, embeds);
    });
  }

  moveDeletedOnDiscord(messageId, at) {
    const owner = this.#sql.getMessageOwner.get(messageId);
    if (owner === undefined) {
      return false;
    }
    const result = this.#sql.insertDeleted.run(messageId, null, timeOrNow(at), messageId, owner.guild_id);
    return result.changes === 1;
  }

  getMessages(channelId, options) {
    let before;
    let limit;
    if (options !== undefined) {
      before = options.before;
      limit = options.limit;
    }
    const rows = this.#sql.getMessages.all(channelId, readBefore(before), readLimit(limit));
    const messages = [];
    for (const row of rows) {
      messages.push(this.#presentMessage(row));
    }
    return messages;
  }

  getMessagesAfter(channelId, after, limit) {
    const rows = this.#sql.getMessagesAfter.all(channelId, after, readLimit(limit));
    const messages = [];
    for (const row of rows) {
      messages.push(this.#presentMessage(row));
    }
    return messages;
  }

  getEveryMessage(channelId, after, limit) {
    let afterTime = -1;
    let afterId = '';
    if (after !== null) {
      afterTime = after.createdAt;
      afterId = after.id;
    }
    const messages = [];
    for (const row of this.#sql.getEveryMessage.all(channelId, afterTime, afterId, limit)) {
      const message = this.#presentMessage(row);
      message.pinnedAt = row.pinned_at;
      message.unpinnedAt = row.unpinned_at;
      message.deletion = null;
      if (row.bin_deleted_at !== null) {
        message.deletion = { deletedAt: row.bin_deleted_at, reason: this.#encryptor.decrypt(row.bin_reason) };
      }
      messages.push(message);
    }
    return messages;
  }

  getMessage(messageId) {
    const row = this.#sql.getMessage.get(messageId);
    if (row === undefined) {
      return null;
    }
    return this.#presentMessage(row);
  }

  getMessageOwner(messageId) {
    const row = this.#sql.getMessageOwner.get(messageId);
    if (row === undefined) {
      return null;
    }
    return { id: row.id, channelId: row.channel_id, guildId: row.guild_id, authorId: row.author_id, isDeleted: row.in_bin === 1 };
  }

  getSearchCandidates(guildId, limit, lastSeen) {
    let olderThan = Number.MAX_SAFE_INTEGER;
    let olderThanId = '';
    if (lastSeen !== null) {
      olderThan = lastSeen.createdAt;
      olderThanId = lastSeen.id;
    }

    const candidates = [];
    for (const row of this.#sql.getSearchCandidates.all(guildId, olderThan, olderThanId, limit)) {
      candidates.push({
        id: row.id,
        channelId: row.channel_id,
        authorId: row.author_id,
        username: row.username,
        displayName: row.display_name,
        content: this.#encryptor.decrypt(row.content),
        cards: this.#decryptCards(row.cards),
        createdAt: row.created_at,
        fileCount: row.file_count,
        imageCount: row.image_count,
        videoCount: row.video_count,
        stickerCount: row.sticker_count,
      });
    }
    return candidates;
  }

  updateAttachmentUrl(attachmentId, url) {
    this.#sql.updateAttachmentUrl.run(this.#encryptor.encrypt(url), attachmentId);
  }

  updateEmbedUrl(messageId, position, url) {
    this.#sql.updateEmbedUrl.run(this.#encryptor.encrypt(url), messageId, position);
  }

  moveToDeleted(messageIds, { guildId, reason, at }) {
    const time = timeOrNow(at);
    return this.#transaction(() => {
      let moved = 0;
      const encryptedReason = this.#encryptor.encrypt(orNull(reason));
      for (const messageId of messageIds) {
        const result = this.#sql.insertDeleted.run(messageId, encryptedReason, time, messageId, guildId);
        moved = moved + result.changes;
      }

      return moved;
    });
  }

  eraseDeletedMessage(messageId, guildId) {
    const owner = this.#sql.getMessageOwner.get(messageId);
    if (owner === undefined || owner.guild_id !== guildId || owner.in_bin !== 1) {
      return false;
    }
    this.#sql.deleteMessage.run(messageId);
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return true;
  }

  getDeletedMessages(guildId, limit, olderThanId) {
    const olderThan = orNull(olderThanId);
    const entries = [];
    for (const row of this.#sql.getDeletedMessages.all(guildId, olderThan, olderThan, limit)) {
      const entry = this.#presentMessage(row);
      entry.reason = this.#encryptor.decrypt(row.reason);
      entry.deletedAt = row.deleted_at;
      entries.push(entry);
    }
    return entries;
  }

  recordMemberEvent(guildId, userId, kind, at) {
    if (!MEMBER_EVENT_KINDS.includes(kind)) {
      throw new Error(`Unknown member event kind: ${kind}`);
    }
    this.#sql.insertMemberEvent.run(guildId, userId, kind, timeOrNow(at));
  }

  #presentMessage(row) {
    const attachments = [];
    for (const file of this.#sql.getAttachments.all(row.id)) {
      attachments.push({
        id: file.id,
        filename: this.#encryptor.decrypt(file.filename),
        url: this.#encryptor.decrypt(file.url),
        contentType: file.content_type,
        size: file.size,
      });
    }

    const stickers = [];
    for (const sticker of this.#sql.getStickers.all(row.id)) {
      stickers.push({ id: sticker.sticker_id, name: sticker.name, format: sticker.format });
    }

    const reactions = [];
    for (const reaction of this.#sql.getReactions.all(row.id)) {
      reactions.push({
        key: reaction.emoji_key,
        name: reaction.name,
        isCustom: reaction.is_custom === 1,
        animated: reaction.animated === 1,
        count: reaction.count,
      });
    }

    const embeds = [];
    for (const embed of this.#sql.getEmbeds.all(row.id)) {
      embeds.push({
        messageId: row.id,
        position: embed.position,
        kind: embed.kind,
        url: this.#encryptor.decrypt(embed.url),
        sourceUrl: this.#encryptor.decrypt(embed.source_url),
        width: embed.width,
        height: embed.height,
      });
    }

    return {
      id: row.id,
      channelId: row.channel_id,
      content: this.#encryptor.decrypt(row.content),
      cards: this.#decryptCards(row.cards),
      createdAt: row.created_at,
      editedAt: row.edited_at,
      author: authorOf(row),
      attachments: attachments,
      stickers: stickers,
      embeds: embeds,
      reactions: reactions,
    };
  }

  // a message without any text always gets a list, even an empty one: that way it counts as checked
  #encryptCards(content, cards) {
    if (!Array.isArray(cards) || (cards.length === 0 && content !== '')) {
      return null;
    }
    return this.#encryptor.encrypt(JSON.stringify(cards));
  }

  #decryptCards(stored) {
    const cards = parseJson(this.#encryptor.decrypt(stored));
    if (cards === null) {
      return [];
    }
    return cards;
  }

  #insertEmojis(messageId, emojis) {
    for (const emoji of emojis) {
      let count = 1;
      if (Number.isInteger(emoji.count)) {
        count = emoji.count;
      }
      this.#sql.insertEmoji.run(messageId, emoji.key, orNull(emoji.name), toFlag(emoji.isCustom), toFlag(emoji.animated), count);
    }
  }

  #insertEmbeds(messageId, embeds) {
    let position = 0;
    for (const embed of embeds) {
      if (!EMBED_KINDS.includes(embed.kind) || !embed.url) {
        continue;
      }
      this.#sql.insertEmbed.run(
        messageId,
        position,
        embed.kind,
        this.#encryptor.encrypt(embed.url),
        this.#encryptor.encrypt(orNull(embed.sourceUrl)),
        orNull(embed.width),
        orNull(embed.height),
      );
      position = position + 1;
    }
  }

  #migrate() {
    if (this.schemaVersion >= MIGRATIONS.length) {
      return;
    }
    this.#db.exec('VACUUM');
    for (let version = this.schemaVersion; version < MIGRATIONS.length; version++) {
      this.#transaction(() => {
        this.#db.exec(MIGRATIONS[version]);
        this.#db.exec(`PRAGMA user_version = ${Number(version + 1)}`);
      });
    }
  }

  #transaction(work) {
    this.#db.exec('BEGIN');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #prepareStatements() {
    const db = this.#db;
    const messageColumns = `
      m.id, m.channel_id, m.author_id, m.content, m.cards, m.created_at, m.edited_at,
      u.username, u.display_name, u.avatar_hash`;

    return {
      upsertGuild: db.prepare(`
        INSERT INTO guilds (id, name, icon_hash, owner_id, added_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon_hash = excluded.icon_hash,
          owner_id = excluded.owner_id, removed_at = NULL, kept_at = NULL`),
      markGuildRemoved: db.prepare('UPDATE guilds SET removed_at = ? WHERE id = ? AND removed_at IS NULL'),
      keepRemovedGuild: db.prepare('UPDATE guilds SET kept_at = ? WHERE id = ? AND removed_at IS NOT NULL'),
      deleteGuildsRemovedBefore: db.prepare('DELETE FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ? AND kept_at IS NULL'),
      deleteGuild: db.prepare('DELETE FROM guilds WHERE id = ?'),
      getGuildIds: db.prepare('SELECT id FROM guilds'),
      getGuild: db.prepare('SELECT id, name, icon_hash, owner_id, removed_at, kept_at FROM guilds WHERE id = ?'),
      getGuildSettings: db.prepare('SELECT archive_text, archive_attachments, archive_stickers FROM guilds WHERE id = ?'),
      updateGuildSettings: db.prepare(`
        UPDATE guilds SET archive_text = ?, archive_attachments = ?, archive_stickers = ? WHERE id = ?`),

      upsertChannel: db.prepare(`
        INSERT INTO channels (id, guild_id, name, type, parent_id, position, permission_snapshot)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT(id) DO UPDATE SET
          lost_parent_at = CASE WHEN excluded.parent_id IS NULL AND parent_id IS NOT NULL THEN ?8 ELSE lost_parent_at END,
          lost_parent_id = CASE WHEN excluded.parent_id IS NULL AND parent_id IS NOT NULL THEN parent_id ELSE lost_parent_id END,
          name = excluded.name, type = excluded.type, parent_id = excluded.parent_id,
          position = excluded.position, permission_snapshot = excluded.permission_snapshot, deleted_at = NULL, kept_at = NULL`),
      markChannelDeleted: db.prepare('UPDATE channels SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL'),
      keepChannel: db.prepare('UPDATE channels SET kept_at = ? WHERE id = ? AND deleted_at IS NOT NULL'),
      eraseChannel: db.prepare('DELETE FROM channels WHERE id = ? AND deleted_at IS NOT NULL'),
      setChannelArchived: db.prepare('UPDATE channels SET is_archived = ? WHERE id = ?'),
      isChannelArchived: db.prepare('SELECT is_archived FROM channels WHERE id = ?'),
      getChannels: db.prepare(`
        SELECT c.*, EXISTS (SELECT 1 FROM messages m WHERE m.channel_id = c.id) AS has_messages
        FROM channels c WHERE c.guild_id = ? ORDER BY c.position`),
      getChannel: db.prepare('SELECT id, guild_id, name, is_archived, deleted_at FROM channels WHERE id = ?'),
      getArchivedChannelIds: db.prepare('SELECT id FROM channels WHERE is_archived = 1 AND deleted_at IS NULL'),
      getHistoryState: db.prepare('SELECT history_cursor, history_complete FROM channels WHERE id = ?'),
      setHistoryCursor: db.prepare('UPDATE channels SET history_cursor = ? WHERE id = ?'),
      markHistoryComplete: db.prepare('UPDATE channels SET history_complete = 1 WHERE id = ?'),

      upsertUser: db.prepare(`
        INSERT INTO users (id, username, display_name, avatar_hash) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET username = excluded.username,
          display_name = excluded.display_name, avatar_hash = excluded.avatar_hash`),
      deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
      getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
      getUserIds: db.prepare('SELECT id FROM users'),
      updateAvatar: db.prepare('UPDATE users SET avatar_hash = ? WHERE id = ?'),
      deleteSessionsForUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
      insertSession: db.prepare(`
        INSERT INTO sessions (token_hash, user_id, username, display_name, avatar_hash, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`),
      getSession: db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?'),
      deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
      deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
      deleteMessagesByAuthor: db.prepare('DELETE FROM messages WHERE author_id = ?'),
      deleteMemberEventsByUser: db.prepare('DELETE FROM member_events WHERE user_id = ?'),
      insertOptOut: db.prepare('INSERT INTO opted_out_users (user_id, opted_out_at) VALUES (?, ?) ON CONFLICT DO NOTHING'),
      isOptedOut: db.prepare('SELECT 1 FROM opted_out_users WHERE user_id = ?'),

      insertMessage: db.prepare(`
        INSERT INTO messages (id, channel_id, guild_id, author_id, content, created_at, edited_at, cards)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
      getNewestMessageId: db.prepare('SELECT id FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT 1'),
      editMessage: db.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?'),
      setCards: db.prepare('UPDATE messages SET cards = ? WHERE id = ?'),
      // encrypted text looks like v1:iv:tag:text, so if there's nothing after the last : the message was empty
      getEmptyMessageIds: db.prepare(`
        SELECT m.id FROM messages m
        WHERE m.channel_id = ? AND m.cards IS NULL AND substr(m.content, -1) = ':'
          AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)
          AND NOT EXISTS (SELECT 1 FROM message_stickers s WHERE s.message_id = m.id)
        ORDER BY m.created_at DESC`),
      deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?'),
      getMessages: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND m.created_at < ? AND ${NOT_DELETED}
        ORDER BY m.created_at DESC
        LIMIT ?`),
      getMessagesAfter: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND m.created_at > ? AND ${NOT_DELETED}
        ORDER BY m.created_at ASC
        LIMIT ?`),
      getEveryMessage: db.prepare(`
        SELECT ${messageColumns}, p.pinned_at, p.unpinned_at,
               r.deleted_at AS bin_deleted_at, r.reason AS bin_reason
        FROM messages m
        LEFT JOIN users u ON u.id = m.author_id
        LEFT JOIN message_pins p ON p.message_id = m.id
        LEFT JOIN recycle_bin r ON r.message_id = m.id
        WHERE m.channel_id = ? AND (m.created_at, m.id) > (?, ?)
        ORDER BY m.created_at, m.id
        LIMIT ?`),
      getMessage: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.id = ? AND ${NOT_DELETED}`),
      getMessageOwner: db.prepare(`
        SELECT m.id, m.channel_id, m.guild_id, m.author_id,
               EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id) AS in_bin
        FROM messages m WHERE m.id = ?`),
      getSearchCandidates: db.prepare(`
        SELECT m.id, m.channel_id, m.author_id, m.content, m.cards, m.created_at,
               u.username, u.display_name,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id) AS file_count,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'image/%') AS image_count,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'video/%') AS video_count,
               (SELECT COUNT(*) FROM message_stickers s WHERE s.message_id = m.id) AS sticker_count
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.guild_id = ? AND (m.created_at, m.id) < (?, ?) AND ${NOT_DELETED}
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ?`),

      insertDeleted: db.prepare(`
        INSERT OR IGNORE INTO recycle_bin (message_id, guild_id, reason, deleted_at)
        SELECT ?, m.guild_id, ?, ? FROM messages m WHERE m.id = ? AND m.guild_id = ?`),
      getDeletedMessages: db.prepare(`
        SELECT ${messageColumns}, r.reason, r.deleted_at
        FROM recycle_bin r
        JOIN messages m ON m.id = r.message_id
        LEFT JOIN users u ON u.id = m.author_id
        WHERE r.guild_id = ? AND (? IS NULL OR (r.deleted_at, r.message_id) <
          (SELECT o.deleted_at, o.message_id FROM recycle_bin o WHERE o.message_id = ?))
        ORDER BY r.deleted_at DESC, r.message_id DESC
        LIMIT ?`),

      insertAttachment: db.prepare(`
        INSERT INTO attachments (id, message_id, filename, url, content_type, size)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
      getAttachments: db.prepare('SELECT * FROM attachments WHERE message_id = ?'),
      updateAttachmentUrl: db.prepare('UPDATE attachments SET url = ? WHERE id = ?'),
      deleteEmojis: db.prepare('DELETE FROM message_emojis WHERE message_id = ?'),
      insertEmoji: db.prepare(`
        INSERT INTO message_emojis (message_id, emoji_key, name, is_custom, animated, count)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`),
      insertSticker: db.prepare(`
        INSERT INTO message_stickers (message_id, sticker_id, name, format)
        VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`),
      getStickers: db.prepare('SELECT sticker_id, name, format FROM message_stickers WHERE message_id = ?'),
      insertEmbed: db.prepare(`
        INSERT OR REPLACE INTO message_embeds (message_id, position, kind, url, source_url, width, height)
        VALUES (?, ?, ?, ?, ?, ?, ?)`),
      deleteEmbeds: db.prepare('DELETE FROM message_embeds WHERE message_id = ?'),
      updateEmbedUrl: db.prepare('UPDATE message_embeds SET url = ? WHERE message_id = ? AND position = ?'),
      upsertPin: db.prepare(`
        INSERT INTO message_pins (message_id, pinned_at)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ? AND channel_id = ?)
        ON CONFLICT(message_id) DO UPDATE SET pinned_at = excluded.pinned_at, unpinned_at = NULL`),
      getCurrentPinIds: db.prepare(`
        SELECT p.message_id FROM message_pins p JOIN messages m ON m.id = p.message_id
        WHERE m.channel_id = ? AND p.unpinned_at IS NULL`),
      markUnpinned: db.prepare('UPDATE message_pins SET unpinned_at = ? WHERE message_id = ?'),
      getPins: db.prepare(`
        SELECT ${messageColumns}, p.pinned_at, p.unpinned_at
        FROM message_pins p
        JOIN messages m ON m.id = p.message_id
        LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND ${NOT_DELETED}
        ORDER BY p.unpinned_at IS NOT NULL, p.pinned_at DESC
        LIMIT ?`),
      upsertReaction: db.prepare(`
        INSERT INTO message_reactions (message_id, emoji_key, name, is_custom, animated, count)
        SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)
        ON CONFLICT(message_id, emoji_key) DO UPDATE SET count = excluded.count`),
      deleteReaction: db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND emoji_key = ?'),
      getReactions: db.prepare(`
        SELECT emoji_key, name, is_custom, animated, count FROM message_reactions WHERE message_id = ? ORDER BY rowid`),
      deleteReactions: db.prepare('DELETE FROM message_reactions WHERE message_id = ?'),
      getEmbeds: db.prepare('SELECT * FROM message_embeds WHERE message_id = ? ORDER BY position'),

      insertMemberEvent: db.prepare('INSERT INTO member_events (guild_id, user_id, kind, at) VALUES (?, ?, ?, ?)'),
    };
  }
}
