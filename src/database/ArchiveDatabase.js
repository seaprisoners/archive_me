import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SCHEMA_PATH = join(import.meta.dirname, 'schema.sql');
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MEMBER_EVENT_KINDS = new Set(['join', 'leave']);

const toFlag = (value) => (value ? 1 : 0);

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
    this.#sql = this.#prepareStatements();
  }

  close() {
    this.#db.close();
  }

  saveGuild({ id, name, iconHash = null }) {
    this.#sql.upsertGuild.run(id, name, iconHash, Date.now());
  }

  deleteGuild(guildId) {
    this.#sql.deleteGuild.run(guildId);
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
    };
  }

  updateGuildSettings(guildId, { archiveText, archiveAttachments, archiveStickers }) {
    this.#sql.updateGuildSettings.run(toFlag(archiveText), toFlag(archiveAttachments), toFlag(archiveStickers), guildId);
  }

  saveChannel({ id, guildId, name, type, parentId = null, position = 0 }) {
    this.#sql.upsertChannel.run(id, guildId, name, type, parentId, position);
  }

  deleteChannel(channelId) {
    this.#sql.deleteChannel.run(channelId);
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
    }));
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

  forgetUser(userId) {
    this.#transaction(() => {
      this.#sql.deleteMessagesByAuthor.run(userId);
      this.#sql.deleteMemberEventsByUser.run(userId);
      this.#sql.deleteUser.run(userId);
      this.#sql.insertOptOut.run(userId, Date.now());
    });
  }

  isOptedOut(userId) {
    return this.#sql.isOptedOut.get(userId) !== undefined;
  }

  saveMessage({ id, channelId, guildId, authorId, content, createdAt, editedAt = null, attachments = [], emojis = [], stickers = [] }) {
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
    });
  }

  editMessage(messageId, newContent, editedAt, emojis = []) {
    this.#transaction(() => {
      const result = this.#sql.editMessage.run(this.#encryptor.encrypt(newContent), editedAt, messageId);
      if (result.changes === 0) return;
      this.#sql.deleteEmojis.run(messageId);
      this.#insertEmojis(messageId, emojis);
    });
  }

  deleteMessage(messageId) {
    this.#sql.deleteMessage.run(messageId);
  }

  getMessages(channelId, { before = Number.MAX_SAFE_INTEGER, limit = DEFAULT_PAGE_SIZE } = {}) {
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const safeBefore = Number.isFinite(Number(before)) ? Number(before) : Number.MAX_SAFE_INTEGER;

    return this.#sql.getMessages.all(channelId, safeBefore, safeLimit).map((row) => ({
      id: row.id,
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
    }));
  }

  recordMemberEvent(guildId, userId, kind, at = Date.now()) {
    if (!MEMBER_EVENT_KINDS.has(kind)) {
      throw new Error(`Unknown member event kind: ${kind}`);
    }
    this.#sql.insertMemberEvent.run(guildId, userId, kind, at);
  }

  #insertEmojis(messageId, emojis) {
    for (const emoji of emojis) {
      this.#sql.insertEmoji.run(messageId, emoji.key, emoji.name ?? null, toFlag(emoji.isCustom), toFlag(emoji.animated), emoji.count ?? 1);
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
    return {
      upsertGuild: sql(`
        INSERT INTO guilds (id, name, icon_hash, added_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon_hash = excluded.icon_hash`),
      deleteGuild: sql('DELETE FROM guilds WHERE id = ?'),
      getGuildIds: sql('SELECT id FROM guilds'),
      getGuildSettings: sql('SELECT archive_text, archive_attachments, archive_stickers FROM guilds WHERE id = ?'),
      updateGuildSettings: sql(`
        UPDATE guilds SET archive_text = ?, archive_attachments = ?, archive_stickers = ? WHERE id = ?`),

      upsertChannel: sql(`
        INSERT INTO channels (id, guild_id, name, type, parent_id, position) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type,
          parent_id = excluded.parent_id, position = excluded.position`),
      deleteChannel: sql('DELETE FROM channels WHERE id = ?'),
      setChannelArchived: sql('UPDATE channels SET is_archived = ? WHERE id = ?'),
      isChannelArchived: sql('SELECT is_archived FROM channels WHERE id = ?'),
      getChannels: sql('SELECT * FROM channels WHERE guild_id = ? ORDER BY position'),
      getArchivedChannelIds: sql('SELECT id FROM channels WHERE is_archived = 1'),
      getHistoryState: sql('SELECT history_cursor, history_complete FROM channels WHERE id = ?'),
      setHistoryCursor: sql('UPDATE channels SET history_cursor = ? WHERE id = ?'),
      markHistoryComplete: sql('UPDATE channels SET history_complete = 1 WHERE id = ?'),

      upsertUser: sql(`
        INSERT INTO users (id, username, display_name, avatar_hash) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET username = excluded.username,
          display_name = excluded.display_name, avatar_hash = excluded.avatar_hash`),
      deleteUser: sql('DELETE FROM users WHERE id = ?'),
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
        SELECT m.id, m.author_id, m.content, m.created_at, m.edited_at,
               u.username, u.display_name, u.avatar_hash
        FROM messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.channel_id = ? AND m.created_at < ?
        ORDER BY m.created_at DESC
        LIMIT ?`),

      insertAttachment: sql(`
        INSERT INTO attachments (id, message_id, filename, url, content_type, size)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
      getAttachments: sql('SELECT * FROM attachments WHERE message_id = ?'),
      deleteEmojis: sql('DELETE FROM message_emojis WHERE message_id = ?'),
      insertEmoji: sql(`
        INSERT INTO message_emojis (message_id, emoji_key, name, is_custom, animated, count)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`),
      insertSticker: sql(`
        INSERT INTO message_stickers (message_id, sticker_id, name, format)
        VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`),
      getStickers: sql('SELECT sticker_id, name, format FROM message_stickers WHERE message_id = ?'),

      insertMemberEvent: sql('INSERT INTO member_events (guild_id, user_id, kind, at) VALUES (?, ?, ?, ?)'),
    };
  }
}
