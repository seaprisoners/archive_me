import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AnalyticsStore } from './AnalyticsStore.js';

const SCHEMA_PATH = join(import.meta.dirname, 'schema.sql');
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MEMBER_EVENT_KINDS = new Set(['join', 'leave']);
const EMBED_KINDS = new Set(['gifv', 'image']);

const MIGRATIONS = [
  'ALTER TABLE guilds ADD COLUMN log_deleted INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE guilds ADD COLUMN owner_id TEXT',
  'ALTER TABLE guilds ADD COLUMN removed_at INTEGER',
  'ALTER TABLE channels ADD COLUMN deleted_at INTEGER',
  'ALTER TABLE channels ADD COLUMN permission_snapshot TEXT',
];

const NOT_IN_RECYCLE_BIN = 'NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id)';

const toFlag = (value) => (value ? 1 : 0);

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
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

    this.#db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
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

  async backupTo(filePath) {
    mkdirSync(dirname(filePath), { recursive: true });
    await backup(this.#db, filePath);
  }

  saveGuild({ id, name, iconHash = null, ownerId = null }) {
    this.#sql.upsertGuild.run(id, name, iconHash, ownerId, Date.now());
  }

  markGuildRemoved(guildId) {
    return this.#sql.markGuildRemoved.run(Date.now(), guildId).changes === 1;
  }

  deleteGuildsRemovedBefore(olderThanMs) {
    this.#sql.deleteGuildsRemovedBefore.run(Date.now() - olderThanMs);
  }

  getGuild(guildId) {
    const row = this.#sql.getGuild.get(guildId);
    return row ? { id: row.id, name: row.name, iconHash: row.icon_hash, ownerId: row.owner_id, removedAt: row.removed_at } : null;
  }

  getGuildIds() {
    return this.#sql.getGuildIds.all().map((row) => row.id);
  }

  getGuildSettings(guildId) {
    const row = this.#sql.getGuildSettings.get(guildId);
    if (!row) return null;
    return {
      archiveText: row.archive_text === 1,
      archiveAttachments: row.archive_attachments === 1,
      archiveStickers: row.archive_stickers === 1,
      logDeleted: row.log_deleted === 1,
    };
  }

  updateGuildSettings(guildId, { archiveText, archiveAttachments, archiveStickers, logDeleted = false }) {
    this.#sql.updateGuildSettings.run(
      toFlag(archiveText),
      toFlag(archiveAttachments),
      toFlag(archiveStickers),
      toFlag(logDeleted),
      guildId,
    );
  }

  saveChannel({ id, guildId, name, type, parentId = null, position = 0, permissionOverwrites = null }) {
    const snapshot = permissionOverwrites ? JSON.stringify(permissionOverwrites) : null;
    this.#sql.upsertChannel.run(id, guildId, name, type, parentId, position, snapshot);
  }

  markChannelDeleted(channelId) {
    return this.#sql.markChannelDeleted.run(Date.now(), channelId).changes === 1;
  }

  setChannelArchived(channelId, isArchived) {
    this.#sql.setChannelArchived.run(toFlag(isArchived), channelId);
  }

  isChannelArchived(channelId) {
    return this.#sql.isChannelArchived.get(channelId)?.is_archived === 1;
  }

  getChannels(guildId) {
    return this.#sql.getChannels.all(guildId).map((row) => ({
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
    }));
  }

  getChannel(channelId) {
    const row = this.#sql.getChannel.get(channelId);
    return row
      ? { id: row.id, guildId: row.guild_id, name: row.name, isArchived: row.is_archived === 1, deletedAt: row.deleted_at }
      : null;
  }

  getArchivedChannelIds() {
    return this.#sql.getArchivedChannelIds.all().map((row) => row.id);
  }

  getHistoryState(channelId) {
    const row = this.#sql.getHistoryState.get(channelId);
    return { cursor: row?.history_cursor ?? null, complete: row?.history_complete === 1 };
  }

  setHistoryCursor(channelId, cursor) {
    this.#sql.setHistoryCursor.run(cursor, channelId);
  }

  markHistoryComplete(channelId) {
    this.#sql.markHistoryComplete.run(channelId);
  }

  getNewestMessageId(channelId) {
    return this.#sql.getNewestMessageId.get(channelId)?.id ?? null;
  }

  saveUser({ id, username, displayName = null, avatarHash = null }) {
    this.#sql.upsertUser.run(id, username, displayName, avatarHash);
  }

  getUser(userId) {
    const row = this.#sql.getUser.get(userId);
    return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash } : null;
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
  }

  createSession(tokenHash, { id, username, displayName = null, avatarHash = null }, expiresAt) {
    this.#sql.insertSession.run(tokenHash, id, username, displayName, avatarHash, Date.now(), expiresAt);
  }

  getSession(tokenHash) {
    const row = this.#sql.getSession.get(tokenHash, Date.now());
    if (!row) return null;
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

  saveMessage({
    id, channelId, guildId, authorId, content, createdAt, editedAt = null,
    attachments = [], emojis = [], stickers = [], embeds = [], reactions = [],
  }) {
    this.#transaction(() => {
      this.#sql.insertMessage.run(id, channelId, guildId, authorId, this.#encryptor.encrypt(content), createdAt, editedAt);

      for (const file of attachments) {
        this.#sql.insertAttachment.run(
          file.id,
          id,
          this.#encryptor.encrypt(file.filename),
          this.#encryptor.encrypt(file.url),
          file.contentType ?? null,
          file.size ?? null,
        );
      }
      this.#insertEmojis(id, emojis);
      for (const sticker of stickers) {
        this.#sql.insertSticker.run(id, sticker.id, sticker.name, sticker.format);
      }
      this.#insertEmbeds(id, embeds);
      for (const reaction of reactions) this.setReactionCount(id, reaction);
    });
  }

  setReactionCount(messageId, { key, name = null, isCustom = false, animated = false, count }) {
    if (count > 0) {
      this.#sql.upsertReaction.run(messageId, key, name, toFlag(isCustom), toFlag(animated), count, messageId);
    } else {
      this.#sql.deleteReaction.run(messageId, key);
    }
  }

  clearReactions(messageId) {
    this.#sql.deleteReactions.run(messageId);
  }

  editMessage(messageId, newContent, editedAt, emojis = [], embeds = []) {
    this.#transaction(() => {
      const result = this.#sql.editMessage.run(this.#encryptor.encrypt(newContent), editedAt, messageId);
      if (result.changes === 0) return;
      this.#sql.deleteEmojis.run(messageId);
      this.#insertEmojis(messageId, emojis);
      this.#sql.deleteEmbeds.run(messageId);
      this.#insertEmbeds(messageId, embeds);
    });
  }

  deleteMessage(messageId, { keepForModerators = false } = {}) {
    this.#transaction(() => {
      if (keepForModerators) this.#sql.logDeletedMessage.run(Date.now(), messageId);
      this.#sql.deleteMessage.run(messageId);
    });
  }

  getDeletedMessages(guildId, limit) {
    return this.#sql.getDeletedMessages.all(guildId, limit).map((row) => ({
      id: row.id,
      channelId: row.channel_id,
      content: this.#encryptor.decrypt(row.content),
      attachmentCount: row.attachment_count,
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
      author: { id: row.author_id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash },
    }));
  }

  deleteOldDeletedMessages(olderThanMs) {
    this.#sql.deleteOldDeletedMessages.run(Date.now() - olderThanMs);
  }

  getMessages(channelId, { before = Number.MAX_SAFE_INTEGER, limit = DEFAULT_PAGE_SIZE } = {}) {
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const safeBefore = Number.isFinite(Number(before)) ? Number(before) : Number.MAX_SAFE_INTEGER;

    return this.#sql.getMessages.all(channelId, safeBefore, safeLimit).map((row) => this.#presentMessage(row));
  }

  getMessage(messageId) {
    const row = this.#sql.getMessage.get(messageId);
    return row ? this.#presentMessage(row) : null;
  }

  getMessagePreview(messageId, maxLength = 120) {
    const row = this.#sql.getMessageIncludingRecycleBin.get(messageId);
    if (!row) return null;
    const content = this.#encryptor.decrypt(row.content) ?? '';
    return {
      authorName: row.display_name ?? row.username ?? 'Deleted User',
      content: content.length > maxLength ? `${content.slice(0, maxLength)}…` : content,
    };
  }

  getMessageOwner(messageId) {
    const row = this.#sql.getMessageOwner.get(messageId);
    return row
      ? { id: row.id, channelId: row.channel_id, guildId: row.guild_id, authorId: row.author_id, inRecycleBin: row.in_bin === 1 }
      : null;
  }

  getSearchCandidates(guildId, limit) {
    return this.#sql.getSearchCandidates.all(guildId, limit).map((row) => ({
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
    }));
  }

  updateAttachmentUrl(attachmentId, url) {
    this.#sql.updateAttachmentUrl.run(this.#encryptor.encrypt(url), attachmentId);
  }

  updateEmbedUrl(messageId, position, url) {
    this.#sql.updateEmbedUrl.run(this.#encryptor.encrypt(url), messageId, position);
  }

  moveToRecycleBin(messageIds, { guildId, actorId = null, reason = null, action }) {
    return this.#transaction(() => {
      let moved = 0;
      const encryptedReason = this.#encryptor.encrypt(reason);
      for (const messageId of messageIds) {
        moved += this.#sql.insertRecycleBin.run(messageId, actorId, encryptedReason, Date.now(), messageId, guildId).changes;
      }
      if (moved > 0) {
        const channelId = messageIds.length === 1 ? this.#sql.getMessageOwner.get(messageIds[0])?.channel_id : null;
        this.#insertAudit({ guildId, actorId, action, channelId, messageId: messageIds.length === 1 ? messageIds[0] : null, itemCount: moved, reason });
      }
      return moved;
    });
  }

  restoreFromRecycleBin(messageId, { guildId, actorId }) {
    return this.#transaction(() => {
      const owner = this.#sql.getMessageOwner.get(messageId);
      const restored = this.#sql.deleteFromRecycleBin.run(messageId, guildId).changes;
      if (restored) this.#insertAudit({ guildId, actorId, action: 'message_restored', channelId: owner.channel_id, messageId, itemCount: 1 });
      return restored === 1;
    });
  }

  eraseFromRecycleBin(messageId, { guildId, actorId }) {
    return this.#transaction(() => {
      const owner = this.#sql.getMessageOwner.get(messageId);
      if (!owner || owner.guild_id !== guildId || owner.in_bin !== 1) return false;
      this.#sql.deleteMessage.run(messageId);
      this.#insertAudit({ guildId, actorId, action: 'message_erased', channelId: owner.channel_id, messageId, itemCount: 1 });
      return true;
    });
  }

  getRecycleBin(guildId, limit) {
    return this.#sql.getRecycleBin.all(guildId, limit).map((row) => ({
      ...this.#presentMessage(row),
      deletedBy: row.deleted_by,
      reason: this.#encryptor.decrypt(row.reason),
      deletedAt: row.deleted_at,
    }));
  }

  countRecentAuditActions(guildId, actorId, action, sinceMs) {
    return this.#sql.countRecentAuditActions.get(guildId, actorId, action, Date.now() - sinceMs).total;
  }

  addAuditEntry(entry) {
    this.#insertAudit(entry);
  }

  getAuditLog(guildId, limit) {
    return this.#sql.getAuditLog.all(guildId, limit).map((row) => ({
      id: row.id,
      action: row.action,
      actor: row.actor_id
        ? { id: row.actor_id, username: row.username, displayName: row.display_name, avatarHash: row.avatar_hash }
        : null,
      channelId: row.channel_id,
      channelName: row.channel_name,
      messageId: row.message_id,
      itemCount: row.item_count,
      reason: this.#encryptor.decrypt(row.reason),
      createdAt: row.created_at,
    }));
  }

  recordMemberEvent(guildId, userId, kind, at = Date.now()) {
    if (!MEMBER_EVENT_KINDS.has(kind)) {
      throw new Error(`Unknown member event kind: ${kind}`);
    }
    this.#sql.insertMemberEvent.run(guildId, userId, kind, at);
  }

  #insertAudit({ guildId, actorId = null, action, channelId = null, messageId = null, itemCount = null, reason = null }) {
    this.#sql.insertAudit.run(guildId, actorId, action, channelId, messageId, itemCount, this.#encryptor.encrypt(reason), Date.now());
  }

  #presentMessage(row) {
    return {
      id: row.id,
      channelId: row.channel_id,
      content: this.#encryptor.decrypt(row.content),
      createdAt: row.created_at,
      editedAt: row.edited_at,
      author: {
        id: row.author_id,
        username: row.username,
        displayName: row.display_name,
        avatarHash: row.avatar_hash,
      },
      attachments: this.#sql.getAttachments.all(row.id).map((file) => ({
        id: file.id,
        filename: this.#encryptor.decrypt(file.filename),
        url: this.#encryptor.decrypt(file.url),
        contentType: file.content_type,
        size: file.size,
      })),
      stickers: this.#sql.getStickers.all(row.id).map((s) => ({ id: s.sticker_id, name: s.name, format: s.format })),
      embeds: this.#sql.getEmbeds.all(row.id).map((embed) => ({
        messageId: row.id,
        position: embed.position,
        kind: embed.kind,
        url: this.#encryptor.decrypt(embed.url),
        sourceUrl: this.#encryptor.decrypt(embed.source_url),
        width: embed.width,
        height: embed.height,
      })),
    };
  }

  #insertEmojis(messageId, emojis) {
    for (const emoji of emojis) {
      this.#sql.insertEmoji.run(messageId, emoji.key, emoji.name ?? null, toFlag(emoji.isCustom), toFlag(emoji.animated), emoji.count ?? 1);
    }
  }

  #insertEmbeds(messageId, embeds) {
    embeds
      .filter((embed) => EMBED_KINDS.has(embed.kind) && embed.url)
      .forEach((embed, position) => {
        this.#sql.insertEmbed.run(
          messageId,
          position,
          embed.kind,
          this.#encryptor.encrypt(embed.url),
          this.#encryptor.encrypt(embed.sourceUrl ?? null),
          embed.width ?? null,
          embed.height ?? null,
        );
      });
  }

  #migrate() {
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
    const sql = (text) => this.#db.prepare(text);
    const messageColumns = `
      m.id, m.channel_id, m.author_id, m.content, m.created_at, m.edited_at,
      u.username, u.display_name, u.avatar_hash`;

    return {
      upsertGuild: sql(`
        INSERT INTO guilds (id, name, icon_hash, owner_id, added_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon_hash = excluded.icon_hash,
          owner_id = excluded.owner_id, removed_at = NULL`),
      markGuildRemoved: sql('UPDATE guilds SET removed_at = ? WHERE id = ? AND removed_at IS NULL'),
      deleteGuildsRemovedBefore: sql('DELETE FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?'),
      getGuildIds: sql('SELECT id FROM guilds'),
      getGuild: sql('SELECT id, name, icon_hash, owner_id, removed_at FROM guilds WHERE id = ?'),
      getGuildSettings: sql('SELECT archive_text, archive_attachments, archive_stickers, log_deleted FROM guilds WHERE id = ?'),
      updateGuildSettings: sql(`
        UPDATE guilds SET archive_text = ?, archive_attachments = ?, archive_stickers = ?, log_deleted = ? WHERE id = ?`),
      logDeletedMessage: sql(`
        INSERT OR IGNORE INTO deleted_messages (id, guild_id, channel_id, author_id, content, attachment_count, created_at, deleted_at)
        SELECT m.id, m.guild_id, m.channel_id, m.author_id, m.content,
               (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id), m.created_at, ?
        FROM messages m JOIN guilds g ON g.id = m.guild_id
        WHERE m.id = ? AND g.log_deleted = 1`),
      getDeletedMessages: sql(`
        SELECT d.*, u.username, u.display_name, u.avatar_hash
        FROM deleted_messages d LEFT JOIN users u ON u.id = d.author_id
        WHERE d.guild_id = ?
        ORDER BY d.deleted_at DESC
        LIMIT ?`),
      deleteOldDeletedMessages: sql('DELETE FROM deleted_messages WHERE deleted_at < ?'),
      deleteDeletedMessagesByAuthor: sql('DELETE FROM deleted_messages WHERE author_id = ?'),

      upsertChannel: sql(`
        INSERT INTO channels (id, guild_id, name, type, parent_id, position, permission_snapshot)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, parent_id = excluded.parent_id,
          position = excluded.position, permission_snapshot = excluded.permission_snapshot, deleted_at = NULL`),
      markChannelDeleted: sql('UPDATE channels SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL'),
      setChannelArchived: sql('UPDATE channels SET is_archived = ? WHERE id = ?'),
      isChannelArchived: sql('SELECT is_archived FROM channels WHERE id = ?'),
      getChannels: sql(`
        SELECT c.*, EXISTS (SELECT 1 FROM messages m WHERE m.channel_id = c.id) AS has_messages
        FROM channels c WHERE c.guild_id = ? ORDER BY c.position`),
      getChannel: sql('SELECT id, guild_id, name, is_archived, deleted_at FROM channels WHERE id = ?'),
      getArchivedChannelIds: sql('SELECT id FROM channels WHERE is_archived = 1 AND deleted_at IS NULL'),
      getHistoryState: sql('SELECT history_cursor, history_complete FROM channels WHERE id = ?'),
      setHistoryCursor: sql('UPDATE channels SET history_cursor = ? WHERE id = ?'),
      markHistoryComplete: sql('UPDATE channels SET history_complete = 1 WHERE id = ?'),

      upsertUser: sql(`
        INSERT INTO users (id, username, display_name, avatar_hash) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET username = excluded.username,
          display_name = excluded.display_name, avatar_hash = excluded.avatar_hash`),
      deleteUser: sql('DELETE FROM users WHERE id = ?'),
      getUser: sql('SELECT * FROM users WHERE id = ?'),
      deleteSessionsForUser: sql('DELETE FROM sessions WHERE user_id = ?'),
      insertSession: sql(`
        INSERT INTO sessions (token_hash, user_id, username, display_name, avatar_hash, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`),
      getSession: sql('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?'),
      deleteSession: sql('DELETE FROM sessions WHERE token_hash = ?'),
      deleteExpiredSessions: sql('DELETE FROM sessions WHERE expires_at <= ?'),
      deleteMessagesByAuthor: sql('DELETE FROM messages WHERE author_id = ?'),
      deleteMemberEventsByUser: sql('DELETE FROM member_events WHERE user_id = ?'),
      insertOptOut: sql('INSERT INTO opted_out_users (user_id, opted_out_at) VALUES (?, ?) ON CONFLICT DO NOTHING'),
      isOptedOut: sql('SELECT 1 FROM opted_out_users WHERE user_id = ?'),

      insertMessage: sql(`
        INSERT INTO messages (id, channel_id, guild_id, author_id, content, created_at, edited_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
      getNewestMessageId: sql('SELECT id FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT 1'),
      editMessage: sql('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?'),
      deleteMessage: sql('DELETE FROM messages WHERE id = ?'),
      getMessages: sql(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND m.created_at < ? AND ${NOT_IN_RECYCLE_BIN}
        ORDER BY m.created_at DESC
        LIMIT ?`),
      getMessage: sql(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.id = ? AND ${NOT_IN_RECYCLE_BIN}`),
      getMessageIncludingRecycleBin: sql(`
        SELECT ${messageColumns}
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.id = ?`),
      getMessageOwner: sql(`
        SELECT m.id, m.channel_id, m.guild_id, m.author_id,
               EXISTS (SELECT 1 FROM recycle_bin r WHERE r.message_id = m.id) AS in_bin
        FROM messages m WHERE m.id = ?`),
      getSearchCandidates: sql(`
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

      insertRecycleBin: sql(`
        INSERT OR IGNORE INTO recycle_bin (message_id, guild_id, deleted_by, reason, deleted_at)
        SELECT ?, m.guild_id, ?, ?, ? FROM messages m WHERE m.id = ? AND m.guild_id = ?`),
      deleteFromRecycleBin: sql('DELETE FROM recycle_bin WHERE message_id = ? AND guild_id = ?'),
      getRecycleBin: sql(`
        SELECT ${messageColumns}, r.deleted_by, r.reason, r.deleted_at
        FROM recycle_bin r
        JOIN messages m ON m.id = r.message_id
        LEFT JOIN users u ON u.id = m.author_id
        WHERE r.guild_id = ?
        ORDER BY r.deleted_at DESC
        LIMIT ?`),

      insertAudit: sql(`
        INSERT INTO audit_log (guild_id, actor_id, action, channel_id, message_id, item_count, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
      countRecentAuditActions: sql(`
        SELECT COALESCE(SUM(item_count), 0) AS total FROM audit_log
        WHERE guild_id = ? AND actor_id = ? AND action = ? AND created_at >= ?`),
      getAuditLog: sql(`
        SELECT a.*, u.username, u.display_name, u.avatar_hash, c.name AS channel_name
        FROM audit_log a
        LEFT JOIN users u ON u.id = a.actor_id
        LEFT JOIN channels c ON c.id = a.channel_id
        WHERE a.guild_id = ?
        ORDER BY a.id DESC
        LIMIT ?`),

      insertAttachment: sql(`
        INSERT INTO attachments (id, message_id, filename, url, content_type, size)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
      getAttachments: sql('SELECT * FROM attachments WHERE message_id = ?'),
      updateAttachmentUrl: sql('UPDATE attachments SET url = ? WHERE id = ?'),
      deleteEmojis: sql('DELETE FROM message_emojis WHERE message_id = ?'),
      insertEmoji: sql(`
        INSERT INTO message_emojis (message_id, emoji_key, name, is_custom, animated, count)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`),
      insertSticker: sql(`
        INSERT INTO message_stickers (message_id, sticker_id, name, format)
        VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`),
      getStickers: sql('SELECT sticker_id, name, format FROM message_stickers WHERE message_id = ?'),
      insertEmbed: sql(`
        INSERT OR REPLACE INTO message_embeds (message_id, position, kind, url, source_url, width, height)
        VALUES (?, ?, ?, ?, ?, ?, ?)`),
      deleteEmbeds: sql('DELETE FROM message_embeds WHERE message_id = ?'),
      updateEmbedUrl: sql('UPDATE message_embeds SET url = ? WHERE message_id = ? AND position = ?'),
      upsertReaction: sql(`
        INSERT INTO message_reactions (message_id, emoji_key, name, is_custom, animated, count)
        SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)
        ON CONFLICT(message_id, emoji_key) DO UPDATE SET count = excluded.count`),
      deleteReaction: sql('DELETE FROM message_reactions WHERE message_id = ? AND emoji_key = ?'),
      deleteReactions: sql('DELETE FROM message_reactions WHERE message_id = ?'),
      getEmbeds: sql('SELECT * FROM message_embeds WHERE message_id = ? ORDER BY position'),

      insertMemberEvent: sql('INSERT INTO member_events (guild_id, user_id, kind, at) VALUES (?, ?, ?, ?)'),
    };
  }
}
