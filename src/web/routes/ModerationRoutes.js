import { Router, json } from 'express';
import { isSnowflake } from '../security.js';
import { avatarUrl, SMALL_PICTURE } from '../cdn.js';
import { personName } from '../people.js';
import { AuditAction } from '../../database/AuditAction.js';

const MAX_REASON_LENGTH = 200;
const ADMIN_DELETES_PER_HOUR = 20;
const ONE_HOUR_MS = 60 * 60 * 1000;
const LIST_LIMIT = 100;
const DELETED_LOG_SCAN = 1000;
const HIDDEN_REASON = 'Reasons are hidden in the demo.';
const NOT_FOUND = { error: 'Not found.' };

function readReason(body) {
  if (body === undefined || body === null || typeof body !== 'object') {
    return { ok: true, value: null };
  }
  const reason = body.reason;
  if (reason === undefined || reason === null || reason === '') {
    return { ok: true, value: null };
  }
  if (typeof reason !== 'string' || reason.length > MAX_REASON_LENGTH) {
    return { ok: false, value: null };
  }
  const trimmed = reason.trim();
  if (trimmed === '') {
    return { ok: true, value: null };
  }
  return { ok: true, value: trimmed };
}

export class ModerationRoutes {
  #database;
  #access;
  #presenter;
  #attachments;
  #live;
  #hideReasons;

  constructor({ database, access, presenter, attachments, live, hideReasons }) {
    this.#database = database;
    this.#access = access;
    this.#presenter = presenter;
    this.#attachments = attachments;
    this.#live = live;
    this.#hideReasons = hideReasons === true;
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
    const messageId = req.params.messageId;
    if (!isSnowflake(messageId)) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }
    const reason = readReason(req.body);
    if (!reason.ok) {
      res.status(400).json({ error: `The reason can be at most ${MAX_REASON_LENGTH} characters.` });
      return;
    }

    const message = this.#database.getMessageOwner(messageId);
    if (message === null || message.inRecycleBin) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const userId = req.user.userId;
    const role = await this.#access.getRole(message.guildId, userId);
    if (!role.isAdmin) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    const canRead = await this.#access.canReadChannel(message.channelId, userId);
    if (!canRead) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const recent = this.#database.countRecentAuditActions(message.guildId, userId, AuditAction.MESSAGE_DELETED, ONE_HOUR_MS);
    if (!role.isOwner && recent >= ADMIN_DELETES_PER_HOUR) {
      const limit = `Admins can delete at most ${ADMIN_DELETES_PER_HOUR} messages per hour.`;
      res.status(429).json({ error: `${limit} Ask the server owner if more is needed.` });
      return;
    }

    let savedReason = reason.value;
    if (this.#hideReasons && savedReason !== null) {
      savedReason = HIDDEN_REASON;
    }

    this.#rememberActor(req.user);
    this.#database.moveToRecycleBin([messageId], {
      guildId: message.guildId,
      actorId: userId,
      reason: savedReason,
      action: AuditAction.MESSAGE_DELETED,
    });
    this.#live.deleted(message.channelId, messageId);
    res.status(204).end();
  }

  async #auditLog(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }
    let before = Number.MAX_SAFE_INTEGER;
    if (req.query.before !== undefined) {
      before = Number(req.query.before);
    }
    if (!Number.isSafeInteger(before)) {
      res.status(400).json({ error: 'Invalid page request.' });
      return;
    }
    const role = await this.#access.getRole(guildId, req.user.userId);
    if (!role.isAdmin) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const entries = [];
    for (const entry of this.#database.getAuditLog(guildId, LIST_LIMIT, before)) {
      let actor = null;
      if (entry.actor !== null) {
        actor = {
          id: entry.actor.id,
          name: personName(entry.actor, 'Unknown user'),
          avatarUrl: avatarUrl(entry.actor.id, entry.actor.avatarHash, SMALL_PICTURE),
        };
      }
      let target = null;
      if (entry.messageId) {
        target = this.#database.getMessagePreview(entry.messageId);
      }
      entries.push({
        id: entry.id,
        action: entry.action,
        actor: actor,
        channelName: entry.channelName,
        itemCount: entry.itemCount,
        reason: entry.reason,
        createdAt: entry.createdAt,
        target: target,
      });
    }
    res.json({ entries: entries, hasMore: entries.length === LIST_LIMIT });
  }

  async #recycleBin(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }
    const userId = req.user.userId;
    const role = await this.#access.getRole(guildId, userId);
    if (!role.isOwner) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const entries = this.#database.getRecycleBin(guildId, LIST_LIMIT);
    await this.#attachments.prepare(entries);
    const visible = await this.#access.getVisibleChannels(guildId, userId);
    const channelNames = new Map();
    for (const channel of visible) {
      channelNames.set(channel.id, channel.name);
    }

    const presented = this.#presenter.present(entries, visible);
    for (let i = 0; i < presented.messages.length; i++) {
      const message = presented.messages[i];
      const entry = entries[i];

      let channelName = 'unknown';
      if (channelNames.has(message.channelId)) {
        channelName = channelNames.get(message.channelId);
      }
      let deletedBy = 'Discord';
      if (entry.deletedBy) {
        deletedBy = personName(this.#database.getUser(entry.deletedBy), 'Unknown user');
      }

      message.channelName = channelName;
      message.deletedAt = entry.deletedAt;
      message.reason = entry.reason;
      message.deletedBy = deletedBy;
    }
    res.json(presented);
  }

  async #restore(req, res) {
    await this.#ownerAction(req, res, 'restore');
  }

  async #erase(req, res) {
    await this.#ownerAction(req, res, 'erase');
  }

  async #ownerAction(req, res, action) {
    const messageId = req.params.messageId;
    if (!isSnowflake(messageId)) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }

    const message = this.#database.getMessageOwner(messageId);
    if (message === null || !message.inRecycleBin) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const userId = req.user.userId;
    const role = await this.#access.getRole(message.guildId, userId);
    if (!role.isOwner) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    this.#rememberActor(req.user);
    let done = false;
    if (action === 'restore') {
      done = this.#database.restoreFromRecycleBin(message.id, { guildId: message.guildId, actorId: userId });
      if (done) {
        this.#live.created(message.channelId, message.id);
      }
    } else if (action === 'erase') {
      done = this.#database.eraseFromRecycleBin(message.id, { guildId: message.guildId, actorId: userId });
    }

    if (!done) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    res.status(204).end();
  }

  async #deletedLog(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }

    const userId = req.user.userId;
    const moderated = await this.#access.getModeratedChannels(guildId, userId);
    if (moderated.length === 0) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const channelNames = new Map();
    for (const channel of moderated) {
      channelNames.set(channel.id, channel.name);
    }

    const entries = [];
    for (const entry of this.#database.getDeletedMessages(guildId, DELETED_LOG_SCAN)) {
      if (channelNames.has(entry.channelId) && entries.length < LIST_LIMIT) {
        entry.editedAt = null;
        entry.attachments = [];
        entry.stickers = [];
        entry.embeds = [];
        entries.push(entry);
      }
    }

    const visible = await this.#access.getVisibleChannels(guildId, userId);
    const presented = this.#presenter.present(entries, visible);
    for (let i = 0; i < presented.messages.length; i++) {
      const message = presented.messages[i];
      message.channelName = channelNames.get(message.channelId);
      message.deletedAt = entries[i].deletedAt;
      message.attachmentCount = entries[i].attachmentCount;
    }

    let logEnabled = false;
    const settings = this.#database.getGuildSettings(guildId);
    if (settings !== null) {
      logEnabled = settings.logDeleted;
    }
    res.json({ messages: presented.messages, mentions: presented.mentions, logEnabled: logEnabled });
  }

  #rememberActor(user) {
    if (this.#database.getUser(user.userId) !== null) {
      return;
    }
    this.#database.saveUser({ id: user.userId, username: user.username, displayName: user.displayName, avatarHash: user.avatarHash });
  }
}
