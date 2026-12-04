import { Router } from 'express';
import { ChannelType } from 'discord.js';
import { isSnowflake } from '../security.js';
import { avatarUrl, guildIconUrl } from '../cdn.js';

const PAGE_SIZE = 50;
const MAX_TIMEZONE_OFFSET = 14 * 60;
const NOT_FOUND = { error: 'Not found.' };

export class ApiRoutes {
  #database;
  #sessions;
  #access;
  #presenter;
  #attachments;
  #search;
  #liveFeed;
  #moderation;
  #analytics;

  constructor({ database, sessions, access, presenter, attachments, search, liveFeed, moderation, analytics }) {
    this.#analytics = analytics;
    this.#database = database;
    this.#sessions = sessions;
    this.#access = access;
    this.#presenter = presenter;
    this.#attachments = attachments;
    this.#search = search;
    this.#liveFeed = liveFeed;
    this.#moderation = moderation;
  }

  get router() {
    const router = Router();
    router.use(this.#sessions.requireLogin);

    router.get('/me', (req, res) => this.#me(req, res));
    router.post('/me/forget', (req, res) => this.#forgetMe(req, res));

    router.use((req, res, next) => {
      if (!this.#access.isReady) return res.status(503).json({ error: 'The bot is still starting. Try again in a moment.' });
      next();
    });
    router.get('/guilds', (req, res) => this.#guilds(req, res));
    router.get('/guilds/:guildId/channels', (req, res) => this.#channels(req, res));
    router.get('/guilds/:guildId/search', (req, res) => this.#searchGuild(req, res));
    router.get('/guilds/:guildId/analytics', (req, res) => this.#analyticsReport(req, res));
    router.get('/channels/:channelId/messages', (req, res) => this.#messages(req, res));
    router.get('/channels/:channelId/live', (req, res) => this.#liveUpdates(req, res));
    router.use(this.#moderation.router);
    return router;
  }

  #me(req, res) {
    const { userId, username, displayName, avatarHash } = req.user;
    res.json({ id: userId, username, displayName: displayName ?? username, avatarUrl: avatarUrl(userId, avatarHash) });
  }

  #forgetMe(req, res) {
    this.#database.forgetUser(req.user.userId);
    this.#sessions.end(req, res);
    res.status(204).end();
  }

  async #guilds(req, res) {
    const guildIds = await this.#access.getGuildIds(req.user.userId);
    res.json(
      guildIds
        .map((id) => this.#database.getGuild(id))
        .filter(Boolean)
        .map((guild) => ({ id: guild.id, name: guild.name, iconUrl: guildIconUrl(guild.id, guild.iconHash) })),
    );
  }

  async #channels(req, res) {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Invalid server ID.' });

    const visible = await this.#access.getVisibleChannels(guildId, req.user.userId);
    if (visible.length === 0) return res.status(404).json(NOT_FOUND);

    const guild = this.#database.getGuild(guildId);
    const parentIds = new Set(visible.map((channel) => channel.parentId));
    const categories = this.#database
      .getChannels(guildId)
      .filter((channel) => channel.type === ChannelType.GuildCategory && parentIds.has(channel.id));

    const moderated = await this.#access.getModeratedChannels(guildId, req.user.userId);
    const role = await this.#access.getRole(guildId, req.user.userId);

    res.json({
      guild: { id: guild.id, name: guild.name, iconUrl: guildIconUrl(guild.id, guild.iconHash) },
      categories: categories.map(({ id, name, position }) => ({ id, name, position })),
      channels: visible.map(({ id, name, parentId, position, type, deletedAt }) => ({ id, name, parentId, position, type, deletedAt })),
      you: { isAdmin: role.isAdmin, isOwner: role.isOwner, canModerate: moderated.length > 0 },
    });
  }

  async #analyticsReport(req, res) {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Invalid server ID.' });

    const offset = req.query.tz === undefined ? 0 : Number(req.query.tz);
    if (!Number.isInteger(offset) || Math.abs(offset) > MAX_TIMEZONE_OFFSET) {
      return res.status(400).json({ error: 'Invalid time zone.' });
    }

    const visible = await this.#access.getVisibleChannels(guildId, req.user.userId);
    if (visible.length === 0) return res.status(404).json(NOT_FOUND);

    const channelId = req.query.channel ?? 'all';
    let channels = visible;
    if (channelId !== 'all') {
      channels = visible.filter((channel) => channel.id === channelId);
      if (channels.length === 0) return res.status(404).json(NOT_FOUND);
    }

    res.json(this.#analytics.build(guildId, channels, offset));
  }

  async #liveUpdates(req, res) {
    const { channelId } = req.params;
    if (!isSnowflake(channelId)) return res.status(400).json({ error: 'Invalid channel ID.' });
    if (!(await this.#access.canReadChannel(channelId, req.user.userId))) return res.status(404).json(NOT_FOUND);

    this.#liveFeed.open(req, res, this.#database.getChannel(channelId));
  }

  async #messages(req, res) {
    const { channelId } = req.params;
    if (!isSnowflake(channelId)) return res.status(400).json({ error: 'Invalid channel ID.' });

    const before = req.query.before === undefined ? undefined : Number(req.query.before);
    if (before !== undefined && !Number.isFinite(before)) return res.status(400).json({ error: 'Invalid "before" value.' });

    if (!(await this.#access.canReadChannel(channelId, req.user.userId))) return res.status(404).json(NOT_FOUND);

    const channel = this.#database.getChannel(channelId);
    const messages = this.#database.getMessages(channelId, { before, limit: PAGE_SIZE });
    await this.#attachments.prepare(messages);

    const visible = await this.#access.getVisibleChannels(channel.guildId, req.user.userId);
    res.json({ ...this.#presenter.present(messages, visible), hasMore: messages.length === PAGE_SIZE });
  }

  async #searchGuild(req, res) {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Invalid server ID.' });
    if (typeof req.query.q !== 'string') return res.status(400).json({ error: 'Missing search text.' });

    const visible = await this.#access.getVisibleChannels(guildId, req.user.userId);
    if (visible.length === 0) return res.status(404).json(NOT_FOUND);

    const { total, ids } = this.#search.search(guildId, req.query.q, visible);
    const messages = ids.map((id) => this.#database.getMessage(id)).filter(Boolean);
    await this.#attachments.prepare(messages);

    const names = new Map(visible.map((channel) => [channel.id, channel.name]));
    const presented = this.#presenter.present(messages, visible);
    presented.messages.forEach((message) => (message.channelName = names.get(message.channelId)));
    res.json({ ...presented, total });
  }
}
