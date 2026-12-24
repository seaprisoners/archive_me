import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AnalyticsStore } from './AnalyticsStore.js';

const SCHEMA_PATH = join(import.meta.dirname, 'schema.sql');
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MEMBER_EVENT_KINDS = ['join', 'leave'];
const EMBED_KINDS = ['gifv', 'image'];

const MIGRATIONS = [
  'ALTER TABLE guilds ADD COLUMN log_deleted INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE guilds ADD COLUMN owner_id TEXT',
  'ALTER TABLE guilds ADD COLUMN removed_at INTEGER',
  'ALTER TABLE channels ADD COLUMN deleted_at INTEGER',
  'ALTER TABLE channels ADD COLUMN permission_snapshot TEXT',
  'CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_guild_time ON messages(guild_id, created_at)',
];

const NOT_IN_RECYCLE_BIN = 'NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id)';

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

  deleteGuild(guildId) {
    this.#sql.deleteGuild.run(guildId);
  }

  getGuild(guildId) {
    const row = this.#sql.getGuild.get(guildId);
    if (row === undefined) {
      return null;
    }
    return { id: row.id, name: row.name, iconHash: row.icon_hash, ownerId: row.owner_id, removedAt: row.removed_at };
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
      logDeleted: row.log_deleted === 1,
    };
  }

  updateGuildSettings(guildId, { archiveText, archiveAttachments, archiveStickers, logDeleted }) {
    this.#sql.updateGuildSettings.run(
      toFlag(archiveText),
      toFlag(archiveAttachments),
      toFlag(archiveStickers),
      toFlag(logDeleted),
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
    this.#sql.upsertChannel.run(id, guildId, name, type, orNull(parentId), safePosition, snapshot);
  }

  markChannelDeleted(channelId) {
    const result = this.#sql.markChannelDeleted.run(Date.now(), channelId);
    return result.changes === 1;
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
    const channels = [];
    for (const row of this.#sql.getChannels.all(guildId)) {
      channels.push({
        id: row.id,
        name: row.name,
        type: row.type,
        parentId: row.parent_id,
        position: row.position,
        isArchived: row.is_archived === 1,
        historyComplete: row.history_complete === 1,
        hasMessages: row.has_messages === 1,
        deletedAt: row.deleted_at,
        permissionOverwrites: parseJson(row.permission_snapshot),
      });
    }
    return channels;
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
      this.#sql.deleteDeletedMessagesByAuthor.run(userId);
      this.#sql.deleteMemberEventsByUser.run(userId);
      this.#sql.deleteUser.run(userId);
      this.#sql.deleteSessionsForUser.run(userId);
      this.#sql.insertOptOut.run(userId, Date.now());
    });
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

  clearReactions(messageId) {
    this.#sql.deleteReactions.run(messageId);
  }

  editMessage(messageId, newContent, editedAt, emojis, embeds) {
    this.#transaction(() => {
      const result = this.#sql.editMessage.run(this.#encryptor.encrypt(newContent), orNull(editedAt), messageId);
      if (result.changes === 0) {
        return;
      }
      this.#sql.deleteEmojis.run(messageId);
      if (Array.isArray(emojis)) {
        this.#insertEmojis(messageId, emojis);
      }
      this.#sql.deleteEmbeds.run(messageId);
      if (Array.isArray(embeds)) {
        this.#insertEmbeds(messageId, embeds);
      }
    });
  }

  deleteMessage(messageId, options) {
    let keepForModerators = false;
    if (options !== undefined && options.keepForModerators === true) {
      keepForModerators = true;
    }
    this.#transaction(() => {
      if (keepForModerators) {
        this.#sql.logDeletedMessage.run(Date.now(), messageId);
      }
      this.#sql.deleteMessage.run(messageId);
    });
  }

  getDeletedMessages(guildId, limit) {
    const entries = [];
    for (const row of this.#sql.getDeletedMessages.all(guildId, limit)) {
      entries.push({
        id: row.id,
        channelId: row.channel_id,
        content: this.#encryptor.decrypt(row.content),
        attachmentCount: row.attachment_count,
        createdAt: row.created_at,
        deletedAt: row.deleted_at,
        author: authorOf(row),
      });
    }
    return entries;
  }

  deleteOldDeletedMessages(olderThanMs) {
    this.#sql.deleteOldDeletedMessages.run(Date.now() - olderThanMs);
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

  getMessage(messageId) {
    const row = this.#sql.getMessage.get(messageId);
    if (row === undefined) {
      return null;
    }
    return this.#presentMessage(row);
  }

  getMessagePreview(messageId, maxLength) {
    const row = this.#sql.getMessageIncludingRecycleBin.get(messageId);
    if (row === undefined) {
      return null;
    }

    let longest = 120;
    if (Number.isInteger(maxLength)) {
      longest = maxLength;
    }
    let content = this.#encryptor.decrypt(row.content);
    if (content === null) {
      content = '';
    }
    if (content.length > longest) {
      content = `${content.slice(0, longest)}…`;
    }

    let authorName = 'Deleted User';
    if (row.display_name) {
      authorName = row.display_name;
    } else if (row.username) {
      authorName = row.username;
    }
    return { authorName: authorName, content: content };
  }

  getMessageOwner(messageId) {
    const row = this.#sql.getMessageOwner.get(messageId);
    if (row === undefined) {
      return null;
    }
    return { id: row.id, channelId: row.channel_id, guildId: row.guild_id, authorId: row.author_id, inRecycleBin: row.in_bin === 1 };
  }

  getSearchCandidates(guildId, limit) {
    const candidates = [];
    for (const row of this.#sql.getSearchCandidates.all(guildId, limit)) {
      candidates.push({
        id: row.id,
        channelId: row.channel_id,
        authorId: row.author_id,
        username: row.username,
        displayName: row.display_name,
        content: this.#encryptor.decrypt(row.content),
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

  moveToRecycleBin(messageIds, { guildId, actorId, reason, action }) {
    const actor = orNull(actorId);
    const why = orNull(reason);
    return this.#transaction(() => {
      let moved = 0;
      const encryptedReason = this.#encryptor.encrypt(why);
      for (const messageId of messageIds) {
        const result = this.#sql.insertRecycleBin.run(messageId, actor, encryptedReason, Date.now(), messageId, guildId);
        moved = moved + result.changes;
      }

      if (moved > 0) {
        let channelId = null;
        let messageId = null;
        if (messageIds.length === 1) {
          messageId = messageIds[0];
          const owner = this.#sql.getMessageOwner.get(messageId);
          if (owner !== undefined) {
            channelId = owner.channel_id;
          }
        }
        this.#insertAudit({ guildId, actorId: actor, action, channelId, messageId, itemCount: moved, reason: why });
      }
      return moved;
    });
  }

  restoreFromRecycleBin(messageId, { guildId, actorId }) {
    return this.#transaction(() => {
      const owner = this.#sql.getMessageOwner.get(messageId);
      if (owner === undefined || owner.guild_id !== guildId) {
        return false;
      }
      const result = this.#sql.deleteFromRecycleBin.run(messageId, guildId);
      if (result.changes !== 1) {
        return false;
      }
      this.#insertAudit({ guildId, actorId, action: 'message_restored', channelId: owner.channel_id, messageId, itemCount: 1, reason: null });
      return true;
    });
  }

  eraseFromRecycleBin(messageId, { guildId, actorId }) {
    return this.#transaction(() => {
      const owner = this.#sql.getMessageOwner.get(messageId);
      if (owner === undefined || owner.guild_id !== guildId || owner.in_bin !== 1) {
        return false;
      }
      this.#sql.deleteMessage.run(messageId);
      this.#insertAudit({ guildId, actorId, action: 'message_erased', channelId: owner.channel_id, messageId, itemCount: 1, reason: null });
      return true;
    });
  }

  getRecycleBin(guildId, limit) {
    const entries = [];
    for (const row of this.#sql.getRecycleBin.all(guildId, limit)) {
      const entry = this.#presentMessage(row);
      entry.deletedBy = row.deleted_by;
      entry.reason = this.#encryptor.decrypt(row.reason);
      entry.deletedAt = row.deleted_at;
      entries.push(entry);
    }
    return entries;
  }

  countRecentAuditActions(guildId, actorId, action, sinceMs) {
    const row = this.#sql.countRecentAuditActions.get(guildId, actorId, action, Date.now() - sinceMs);
    return row.total;
  }

  addAuditEntry({ guildId, actorId, action, channelId, messageId, itemCount, reason }) {
    this.#insertAudit({
      guildId,
      actorId: orNull(actorId),
      action,
      channelId: orNull(channelId),
      messageId: orNull(messageId),
      itemCount: orNull(itemCount),
      reason: orNull(reason),
    });
  }

  getAuditLog(guildId, limit, beforeId) {
    let before = Number.MAX_SAFE_INTEGER;
    if (Number.isInteger(beforeId)) {
      before = beforeId;
    }
    const entries = [];
    for (const row of this.#sql.getAuditLog.all(guildId, before, limit)) {
      let actor = null;
      if (row.actor_id) {
        actor = { id: row.actor_id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash };
      }
      entries.push({
        id: row.id,
        action: row.action,
        actor: actor,
        channelId: row.channel_id,
        channelName: row.channel_name,
        messageId: row.message_id,
        itemCount: row.item_count,
        reason: this.#encryptor.decrypt(row.reason),
        createdAt: row.created_at,
      });
    }
    return entries;
  }

  recordMemberEvent(guildId, userId, kind, at) {
    if (!MEMBER_EVENT_KINDS.includes(kind)) {
      throw new Error(`Unknown member event kind: ${kind}`);
    }
    let time = Date.now();
    if (Number.isFinite(at)) {
      time = at;
    }
    this.#sql.insertMemberEvent.run(guildId, userId, kind, time);
  }

  #insertAudit({ guildId, actorId, action, channelId, messageId, itemCount, reason }) {
    this.#sql.insertAudit.run(guildId, actorId, action, channelId, messageId, itemCount, this.#encryptor.encrypt(reason), Date.now());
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
      createdAt: row.created_at,
      editedAt: row.edited_at,
      author: authorOf(row),
      attachments: attachments,
      stickers: stickers,
      embeds: embeds,
    };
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
      m.id, m.channel_id, m.author_id, m.content, m.created_at, m.edited_at,
      u.username, u.display_name, u.avatar_hash`;

    return {
      upsertGuild: db.prepare(`
        INSERT INTO guilds (id, name, icon_hash, owner_id, added_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon_hash = excluded.icon_hash,
          owner_id = excluded.owner_id, removed_at = NULL`),
      markGuildRemoved: db.prepare('UPDATE guilds SET removed_at = ? WHERE id = ? AND removed_at IS NULL'),
      deleteGuildsRemovedBefore: db.prepare('DELETE FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?'),
      deleteGuild: db.prepare('DELETE FROM guilds WHERE id = ?'),
      getGuildIds: db.prepare('SELECT id FROM guilds'),
      getGuild: db.prepare('SELECT id, name, icon_hash, owner_id, removed_at FROM guilds WHERE id = ?'),
      getGuildSettings: db.prepare('SELECT archive_text, archive_attachments, archive_stickers, log_deleted FROM guilds WHERE id = ?'),
      updateGuildSettings: db.prepare(`
        UPDATE guilds SET archive_text = ?, archive_attachments = ?, archive_stickers = ?, log_deleted = ? WHERE id = ?`),
      logDeletedMessage: db.prepare(`
        INSERT OR IGNORE INTO deleted_messages (id, guild_id, channel_id, author_id, content, attachment_count, created_at, deleted_at)
        SELECT m.id, m.guild_id, m.channel_id, m.author_id, m.content,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id), m.created_at, ?
        FROM messages m JOIN guilds g ON g.id = m.guild_id
        WHERE m.id = ? AND g.log_deleted = 1`),
      getDeletedMessages: db.prepare(`
        SELECT d.*, u.username, u.display_name, u.avatar_hash
        FROM deleted_messages d LEFT JOIN users u ON u.id = d.author_id
        WHERE d.guild_id = ?
        ORDER BY d.deleted_at DESC
        LIMIT ?`),
      deleteOldDeletedMessages: db.prepare('DELETE FROM deleted_messages WHERE deleted_at < ?'),
      deleteDeletedMessagesByAuthor: db.prepare('DELETE FROM deleted_messages WHERE author_id = ?'),

      upsertChannel: db.prepare(`
        INSERT INTO channels (id, guild_id, name, type, parent_id, position, permission_snapshot)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, parent_id = excluded.parent_id,
          position = excluded.position, permission_snapshot = excluded.permission_snapshot, deleted_at = NULL`),
      markChannelDeleted: db.prepare('UPDATE channels SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL'),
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
        INSERT INTO messages (id, channel_id, guild_id, author_id, content, created_at, edited_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
      getNewestMessageId: db.prepare('SELECT id FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT 1'),
      editMessage: db.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?'),
      deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?'),
      getMessages: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND m.created_at < ? AND ${NOT_IN_RECYCLE_BIN}
        ORDER BY m.created_at DESC
        LIMIT ?`),
      getMessagesAfter: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND m.created_at > ? AND ${NOT_IN_RECYCLE_BIN}
        ORDER BY m.created_at ASC
        LIMIT ?`),
      getMessage: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.id = ? AND ${NOT_IN_RECYCLE_BIN}`),
      getMessageIncludingRecycleBin: db.prepare(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.id = ?`),
      getMessageOwner: db.prepare(`
        SELECT m.id, m.channel_id, m.guild_id, m.author_id,
               EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id) AS in_bin
        FROM messages m WHERE m.id = ?`),
      getSearchCandidates: db.prepare(`
        SELECT m.id, m.channel_id, m.author_id, m.content, m.created_at,
               u.username, u.display_name,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id) AS file_count,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'image/%') AS image_count,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'video/%') AS video_count,
               (SELECT COUNT(*) FROM message_stickers s WHERE s.message_id = m.id) AS sticker_count
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.guild_id = ? AND ${NOT_IN_RECYCLE_BIN}
        ORDER BY m.created_at DESC
        LIMIT ?`),

      insertRecycleBin: db.prepare(`
        INSERT OR IGNORE INTO recycle_bin (message_id, guild_id, deleted_by, reason, deleted_at)
        SELECT ?, m.guild_id, ?, ?, ? FROM messages m WHERE m.id = ? AND m.guild_id = ?`),
      deleteFromRecycleBin: db.prepare('DELETE FROM recycle_bin WHERE message_id = ? AND guild_id = ?'),
      getRecycleBin: db.prepare(`
        SELECT ${messageColumns}, r.deleted_by, r.reason, r.deleted_at
        FROM recycle_bin r
        JOIN messages m ON m.id = r.message_id
        LEFT JOIN users u ON u.id = m.author_id
        WHERE r.guild_id = ?
        ORDER BY r.deleted_at DESC
        LIMIT ?`),

      insertAudit: db.prepare(`
        INSERT INTO audit_log (guild_id, actor_id, action, channel_id, message_id, item_count, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
      countRecentAuditActions: db.prepare(`
        SELECT COALESCE(SUM(item_count), 0) AS total FROM audit_log
        WHERE guild_id = ? AND actor_id = ? AND action = ? AND created_at >= ?`),
      getAuditLog: db.prepare(`
        SELECT a.*, u.username, u.display_name, u.avatar_hash, c.name AS channel_name
        FROM audit_log a
        LEFT JOIN users u ON u.id = a.actor_id
        LEFT JOIN channels c ON c.id = a.channel_id
        WHERE a.guild_id = ? AND a.id < ?
        ORDER BY a.id DESC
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
      upsertReaction: db.prepare(`
        INSERT INTO message_reactions (message_id, emoji_key, name, is_custom, animated, count)
        SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)
        ON CONFLICT(message_id, emoji_key) DO UPDATE SET count = excluded.count`),
      deleteReaction: db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND emoji_key = ?'),
      deleteReactions: db.prepare('DELETE FROM message_reactions WHERE message_id = ?'),
      getEmbeds: db.prepare('SELECT * FROM message_embeds WHERE message_id = ? ORDER BY position'),

      insertMemberEvent: db.prepare('INSERT INTO member_events (guild_id, user_id, kind, at) VALUES (?, ?, ?, ?)'),
    };
  }
}
