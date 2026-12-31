import { Router } from 'express';
import { isSnowflake } from '../security.js';

const LIST_LIMIT = 100;
const NOT_FOUND = { error: 'Not found.' };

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
    router.get('/guilds/:guildId/deleted', (req, res) => this.#deletedMessages(req, res));
    router.post('/guilds/:guildId/keep', (req, res) => this.#keepGuild(req, res));
    router.post('/guilds/:guildId/erase', (req, res) => this.#eraseGuild(req, res));
    router.post('/deleted/:messageId/erase', (req, res) => this.#erase(req, res));
    router.post('/messages/:messageId/delete', (req, res) => this.#deleteOwnMessage(req, res));
    router.post('/channels/:channelId/keep', (req, res) => this.#keepChannel(req, res));
    router.post('/channels/:channelId/erase', (req, res) => this.#eraseChannel(req, res));
    return router;
  }

  async #deletedMessages(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }
    const before = req.query.before;
    if (before !== undefined && !isSnowflake(before)) {
      res.status(400).json({ error: 'Invalid page request.' });
      return;
    }
    const userId = req.user.userId;
    const role = await this.#access.getRole(guildId, userId);
    if (!role.isOwner) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const entries = this.#database.getDeletedMessages(guildId, LIST_LIMIT, before);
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

      message.channelName = channelName;
      message.deletedAt = entry.deletedAt;
      message.reason = entry.reason;
    }
    res.json({ messages: presented.messages, mentions: presented.mentions, hasMore: entries.length === LIST_LIMIT });
  }

  async #erase(req, res) {
    const messageId = req.params.messageId;
    if (!isSnowflake(messageId)) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }

    const message = this.#database.getMessageOwner(messageId);
    if (message === null || !message.isDeleted) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const role = await this.#access.getRole(message.guildId, req.user.userId);
    if (!role.isOwner) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    this.#database.eraseDeletedMessage(message.id, message.guildId);
    res.status(204).end();
  }

  async #deleteOwnMessage(req, res) {
    const messageId = req.params.messageId;
    if (!isSnowflake(messageId)) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }

    const userId = req.user.userId;
    const message = this.#database.getMessageOwner(messageId);
    if (message === null || message.isDeleted || message.authorId !== userId) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    const allowed = await this.#access.canReadChannel(message.channelId, userId);
    const channel = this.#database.getChannel(message.channelId);
    if (!allowed || channel === null || channel.deletedAt === null) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    if (this.#database.moveDeletedOnDiscord(message.id)) {
      this.#live.deleted(message.channelId, message.id);
    }
    res.status(204).end();
  }

  async #keepChannel(req, res) {
    const channel = await this.#ownDeletedChannel(req, res);
    if (channel === null) {
      return;
    }
    this.#database.keepDeletedChannel(channel.id);
    res.status(204).end();
  }

  async #eraseChannel(req, res) {
    const channel = await this.#ownDeletedChannel(req, res);
    if (channel === null) {
      return;
    }
    if (!this.#database.eraseDeletedChannel(channel.id)) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    res.status(204).end();
  }

  async #keepGuild(req, res) {
    const guild = await this.#ownRemovedGuild(req, res);
    if (guild === null) {
      return;
    }
    this.#database.keepRemovedGuild(guild.id);
    res.status(204).end();
  }

  async #eraseGuild(req, res) {
    const guild = await this.#ownRemovedGuild(req, res);
    if (guild === null) {
      return;
    }
    this.#database.deleteGuild(guild.id);
    res.status(204).end();
  }

  async #ownRemovedGuild(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return null;
    }
    const role = await this.#access.getRole(guildId, req.user.userId);
    const guild = this.#database.getGuild(guildId);
    if (!role.isOwner || guild === null || guild.removedAt === null) {
      res.status(404).json(NOT_FOUND);
      return null;
    }
    return guild;
  }

  async #ownDeletedChannel(req, res) {
    const channelId = req.params.channelId;
    if (!isSnowflake(channelId)) {
      res.status(400).json({ error: 'Invalid channel ID.' });
      return null;
    }
    const channel = this.#database.getChannel(channelId);
    if (channel === null || channel.deletedAt === null) {
      res.status(404).json(NOT_FOUND);
      return null;
    }
    const role = await this.#access.getRole(channel.guildId, req.user.userId);
    if (!role.isOwner) {
      res.status(404).json(NOT_FOUND);
      return null;
    }
    return channel;
  }
}
