import { Router, json } from 'express';
import { isSnowflake } from '../security.js';
import { avatarUrl } from '../cdn.js';
import { AuditAction } from '../../database/AuditAction.js';

const MAX_REASON_LENGTH = 200;
const ADMIN_DELETES_PER_HOUR = 20;
const ONE_HOUR_MS = 60 * 60 * 1000;
const LIST_LIMIT = 100;
const DELETED_LOG_SCAN = 1000;
const NOT_FOUND = { error: 'Not found.' };

function readReason(body) {
  const reason = body?.reason;
  if (reason === undefined || reason === null || reason === '') return { ok: true, value: null };
  if (typeof reason !== 'string' || reason.length > MAX_REASON_LENGTH) return { ok: false };
  return { ok: true, value: reason.trim() || null };
}

export class ModerationRoutes {
  #database;
  #access;
  #presenter;
  #attachments;
  #live;

  constructor({ database, access, presenter, attachments, live }) {
    this.#database = database;
    this.#access = access;
    this.#presenter = presenter;
    this.#attachments = attachments;
    this.#live = live;
  }

  get router() {
    const router = Router();
    router.use(json({ limit: '2kb' }));

    router.post('/messages/:messageId/delete', (req, res) => this.#deleteMessage(req, res));
    router.get('/guilds/:guildId/audit-log', (req, res) => this.#auditLog(req, res));
    router.get('/guilds/:guildId/recycle-bin', (req, res) => this.#recycleBin(req, res));
    router.post('/recycle-bin/:messageId/restore', (req, res) => this.#restore(req, res));
    router.post('/recycle-bin/:messageId/erase', (req, res) => this.#erase(req, res));
    router.get('/guilds/:guildId/deleted', (req, res) => this.#deletedLog(req, res));
    return router;
  }

  async #deleteMessage(req, res) {
    const { messageId } = req.params;
    if (!isSnowflake(messageId)) return res.status(400).json({ error: 'Invalid message ID.' });
    const reason = readReason(req.body);
    if (!reason.ok) return res.status(400).json({ error: `The reason can be at most ${MAX_REASON_LENGTH} characters.` });

    const message = this.#database.getMessageOwner(messageId);
    if (!message || message.inRecycleBin) return res.status(404).json(NOT_FOUND);

    const { userId } = req.user;
    const role = await this.#access.getRole(message.guildId, userId);
    if (!role.isAdmin || !(await this.#access.canReadChannel(message.channelId, userId))) {
      return res.status(404).json(NOT_FOUND);
    }

    const recent = this.#database.countRecentAuditActions(message.guildId, userId, AuditAction.MESSAGE_DELETED, ONE_HOUR_MS);
    if (!role.isOwner && recent >= ADMIN_DELETES_PER_HOUR) {
      return res.status(429).json({ error: `Admins can delete at most ${ADMIN_DELETES_PER_HOUR} messages per hour. Ask the server owner if more is needed.` });
    }

    this.#rememberActor(req.user);
    this.#database.moveToRecycleBin([messageId], {
      guildId: message.guildId,
      actorId: userId,
      reason: reason.value,
      action: AuditAction.MESSAGE_DELETED,
    });
    this.#live.deleted(message.channelId, messageId);
    res.status(204).end();
  }

  async #auditLog(req, res) {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Invalid server ID.' });
    const role = await this.#access.getRole(guildId, req.user.userId);
    if (!role.isAdmin) return res.status(404).json(NOT_FOUND);

    const entries = this.#database.getAuditLog(guildId, LIST_LIMIT).map((entry) => ({
      id: entry.id,
      action: entry.action,
      actor: entry.actor
        ? { id: entry.actor.id, name: entry.actor.displayName ?? entry.actor.username ?? 'Unknown user', avatarUrl: avatarUrl(entry.actor.id, entry.actor.avatarHash) }
        : null,
      channelName: entry.channelName,
      itemCount: entry.itemCount,
      reason: entry.reason,
      createdAt: entry.createdAt,
      target: entry.messageId ? this.#database.getMessagePreview(entry.messageId) : null,
    }));
    res.json({ entries });
  }

  async #recycleBin(req, res) {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Invalid server ID.' });
    const role = await this.#access.getRole(guildId, req.user.userId);
    if (!role.isOwner) return res.status(404).json(NOT_FOUND);

    const entries = this.#database.getRecycleBin(guildId, LIST_LIMIT);
    await this.#attachments.prepare(entries);
    const visible = await this.#access.getVisibleChannels(guildId, req.user.userId);
    const names = new Map(visible.map((channel) => [channel.id, channel.name]));
    const presented = this.#presenter.present(entries, visible);
    presented.messages.forEach((message, index) => {
      const entry = entries[index];
      const deleter = entry.deletedBy ? this.#database.getUser(entry.deletedBy) : null;
      Object.assign(message, {
        channelName: names.get(message.channelId) ?? 'unknown',
        deletedAt: entry.deletedAt,
        reason: entry.reason,
        deletedBy: entry.deletedBy ? (deleter?.displayName ?? deleter?.username ?? 'Unknown user') : 'Discord',
      });
    });
    res.json(presented);
  }

  async #restore(req, res) {
    await this.#ownerAction(req, res, (message, userId) => {
      const restored = this.#database.restoreFromRecycleBin(message.id, { guildId: message.guildId, actorId: userId });
      if (restored) this.#live.created(message.channelId, message.id);
      return restored;
    });
  }

  async #erase(req, res) {
    await this.#ownerAction(req, res, (message, userId) =>
      this.#database.eraseFromRecycleBin(message.id, { guildId: message.guildId, actorId: userId }),
    );
  }

  async #ownerAction(req, res, action) {
    const { messageId } = req.params;
    if (!isSnowflake(messageId)) return res.status(400).json({ error: 'Invalid message ID.' });

    const message = this.#database.getMessageOwner(messageId);
    if (!message || !message.inRecycleBin) return res.status(404).json(NOT_FOUND);

    const role = await this.#access.getRole(message.guildId, req.user.userId);
    if (!role.isOwner) return res.status(404).json(NOT_FOUND);

    this.#rememberActor(req.user);
    if (!action(message, req.user.userId)) return res.status(404).json(NOT_FOUND);
    res.status(204).end();
  }

  async #deletedLog(req, res) {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Invalid server ID.' });

    const moderated = await this.#access.getModeratedChannels(guildId, req.user.userId);
    if (moderated.length === 0) return res.status(404).json(NOT_FOUND);

    const names = new Map(moderated.map((channel) => [channel.id, channel.name]));
    const entries = this.#database
      .getDeletedMessages(guildId, DELETED_LOG_SCAN)
      .filter((entry) => names.has(entry.channelId))
      .slice(0, LIST_LIMIT);

    const visible = await this.#access.getVisibleChannels(guildId, req.user.userId);
    const presented = this.#presenter.present(
      entries.map((entry) => ({ ...entry, editedAt: null, attachments: [], stickers: [], embeds: [] })),
      visible,
    );
    presented.messages.forEach((message, index) => {
      message.channelName = names.get(message.channelId);
      message.deletedAt = entries[index].deletedAt;
      message.attachmentCount = entries[index].attachmentCount;
    });

    res.json({ ...presented, logEnabled: this.#database.getGuildSettings(guildId).logDeleted });
  }

  #rememberActor({ userId, username, displayName, avatarHash }) {
    this.#database.saveUser({ id: userId, username, displayName, avatarHash });
  }
}
