import { Router } from 'express';
import { ChannelType } from 'discord.js';
import { isSnowflake, RateLimiter } from '../security.js';
import { avatarUrl, guildIconUrl, SMALL_PICTURE } from '../cdn.js';

const PAGE_SIZE = 50;
const HALF_PAGE = 25;
const PIN_LIMIT = 250;
const MAX_TIMEZONE_OFFSET = 14 * 60;
const NOT_FOUND = { error: 'Not found.' };
const SEARCHES_PER_MINUTE = 10;
const REPORTS_PER_MINUTE = 10;
const ONE_MINUTE_MS = 60 * 1000;

function readTime(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }
  const time = Number(value);
  if (!Number.isFinite(time)) {
    return null;
  }
  return time;
}

function readPageRequest(query) {
  let given = 0;
  if (query.before !== undefined) {
    given = given + 1;
  }
  if (query.after !== undefined) {
    given = given + 1;
  }
  if (query.around !== undefined) {
    given = given + 1;
  }

  if (given === 0) {
    return { kind: 'newest' };
  }
  if (given > 1) {
    return null;
  }

  if (query.around !== undefined) {
    if (!isSnowflake(query.around)) {
      return null;
    }
    return { kind: 'around', messageId: query.around };
  }

  if (query.after !== undefined) {
    const time = readTime(query.after);
    if (time === null) {
      return null;
    }
    return { kind: 'after', time: time };
  }

  const time = readTime(query.before);
  if (time === null) {
    return null;
  }
  return { kind: 'before', time: time };
}

function oldestFirst(newestFirst) {
  const messages = [];
  for (let i = newestFirst.length - 1; i >= 0; i--) {
    messages.push(newestFirst[i]);
  }
  return messages;
}

function guildSummary(guild) {
  return { id: guild.id, name: guild.name, iconUrl: guildIconUrl(guild.id, guild.iconHash) };
}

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
  #backup;
  #stickers;
  #searchLimiter = new RateLimiter({ limit: SEARCHES_PER_MINUTE, windowMs: ONE_MINUTE_MS });
  #reportLimiter = new RateLimiter({ limit: REPORTS_PER_MINUTE, windowMs: ONE_MINUTE_MS });

  constructor({ database, sessions, access, presenter, attachments, search, liveFeed, moderation, analytics, backup, stickers }) {
    this.#database = database;
    this.#sessions = sessions;
    this.#access = access;
    this.#presenter = presenter;
    this.#attachments = attachments;
    this.#search = search;
    this.#liveFeed = liveFeed;
    this.#moderation = moderation;
    this.#analytics = analytics;
    this.#backup = backup;
    this.#stickers = stickers;
  }

  get router() {
    const router = Router();
    router.use((req, res, next) => this.#sessions.requireLogin(req, res, next));

    router.get('/me', (req, res) => this.#me(req, res));
    router.post('/me/forget', (req, res) => this.#forgetMe(req, res));
    router.get('/stickers/:stickerId', (req, res) => this.#sticker(req, res));

    router.use((req, res, next) => {
      if (!this.#access.isReady) {
        res.status(503).json({ error: 'The bot is still starting. Try again in a moment.' });
        return;
      }
      next();
    });
    router.get('/guilds', (req, res) => this.#guilds(req, res));
    router.get('/guilds/:guildId/channels', (req, res) => this.#channels(req, res));
    router.get('/guilds/:guildId/search', (req, res) => this.#searchGuild(req, res));
    router.get('/guilds/:guildId/analytics', (req, res) => this.#analyticsReport(req, res));
    router.get('/channels/:channelId/messages', (req, res) => this.#messages(req, res));
    router.get('/channels/:channelId/pins', (req, res) => this.#pins(req, res));
    router.get('/channels/:channelId/live', (req, res) => this.#liveUpdates(req, res));
    router.use(this.#backup.router);
    router.use(this.#moderation.router);
    return router;
  }

  #me(req, res) {
    const user = req.user;
    let displayName = user.displayName;
    if (displayName === null || displayName === undefined) {
      displayName = user.username;
    }
    res.json({
      id: user.userId,
      username: user.username,
      displayName: displayName,
      avatarUrl: avatarUrl(user.userId, user.avatarHash, SMALL_PICTURE),
    });
  }

  #forgetMe(req, res) {
    this.#database.forgetUser(req.user.userId);
    this.#sessions.end(req, res);
    res.status(204).end();
  }

  async #sticker(req, res) {
    const stickerId = req.params.stickerId;
    if (!isSnowflake(stickerId)) {
      res.status(400).json({ error: 'Invalid sticker ID.' });
      return;
    }
    const animation = await this.#stickers.get(stickerId);
    if (animation === null) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('json').send(animation);
  }

  async #guilds(req, res) {
    const guildIds = await this.#access.getGuildIds(req.user.userId);
    const guilds = [];
    for (const guildId of guildIds) {
      const guild = this.#database.getGuild(guildId);
      if (guild !== null) {
        guilds.push(guildSummary(guild));
      }
    }
    res.json(guilds);
  }

  async #channels(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }

    const userId = req.user.userId;
    const visible = await this.#access.getVisibleChannels(guildId, userId);
    const guild = this.#database.getGuild(guildId);
    if (visible.length === 0 || guild === null) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const parentIds = new Set();
    const channels = [];
    for (const channel of visible) {
      parentIds.add(channel.parentId);
      channels.push({
        id: channel.id,
        name: channel.name,
        parentId: channel.parentId,
        position: channel.position,
        type: channel.type,
        deletedAt: channel.deletedAt,
        keptAt: channel.keptAt,
      });
    }

    const categories = [];
    for (const channel of this.#database.getChannels(guildId)) {
      if (channel.type === ChannelType.GuildCategory && parentIds.has(channel.id)) {
        categories.push({ id: channel.id, name: channel.name, position: channel.position });
      }
    }

    const role = await this.#access.getRole(guildId, userId);

    res.json({
      guild: guildSummary(guild),
      categories: categories,
      channels: channels,
      you: { isOwner: role.isOwner },
      removedAt: guild.removedAt,
      keptAt: guild.keptAt,
    });
  }

  async #analyticsReport(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }

    let offset = 0;
    if (req.query.tz !== undefined) {
      offset = Number(req.query.tz);
    }
    if (!Number.isInteger(offset) || Math.abs(offset) > MAX_TIMEZONE_OFFSET) {
      res.status(400).json({ error: 'Invalid time zone.' });
      return;
    }

    const userId = req.user.userId;
    const visible = await this.#access.getVisibleChannels(guildId, userId);
    if (visible.length === 0) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    if (!this.#reportLimiter.isAllowed(userId)) {
      res.status(429).json({ error: 'Analytics were loaded too often. Wait a minute and try again.' });
      return;
    }

    let channels = visible;
    const channelId = req.query.channel;
    if (channelId !== undefined && channelId !== 'all') {
      channels = [];
      for (const channel of visible) {
        if (channel.id === channelId) {
          channels.push(channel);
        }
      }
      if (channels.length === 0) {
        res.status(404).json(NOT_FOUND);
        return;
      }
    }

    res.json(this.#analytics.build(guildId, channels, offset));
  }

  async #liveUpdates(req, res) {
    const channelId = req.params.channelId;
    if (!isSnowflake(channelId)) {
      res.status(400).json({ error: 'Invalid channel ID.' });
      return;
    }
    const allowed = await this.#access.canReadChannel(channelId, req.user.userId);
    if (!allowed) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    this.#liveFeed.open(req, res, this.#database.getChannel(channelId));
  }

  async #messages(req, res) {
    const channelId = req.params.channelId;
    if (!isSnowflake(channelId)) {
      res.status(400).json({ error: 'Invalid channel ID.' });
      return;
    }

    const page = readPageRequest(req.query);
    if (page === null) {
      res.status(400).json({ error: 'Invalid page request.' });
      return;
    }

    const userId = req.user.userId;
    const allowed = await this.#access.canReadChannel(channelId, userId);
    if (!allowed) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const loaded = this.#loadPage(channelId, page);
    if (loaded === null) {
      res.status(404).json({ error: 'That message is not in the archive anymore.' });
      return;
    }
    await this.#attachments.prepare(loaded.messages);

    const channel = this.#database.getChannel(channelId);
    if (channel === null) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    const visible = await this.#access.getVisibleChannels(channel.guildId, userId);
    const presented = this.#presenter.present(loaded.messages, visible);
    res.json({
      messages: presented.messages,
      mentions: presented.mentions,
      hasMore: loaded.hasMore,
      hasNewer: loaded.hasNewer,
    });
  }

  async #pins(req, res) {
    const channelId = req.params.channelId;
    if (!isSnowflake(channelId)) {
      res.status(400).json({ error: 'Invalid channel ID.' });
      return;
    }
    const userId = req.user.userId;
    const allowed = await this.#access.canReadChannel(channelId, userId);
    if (!allowed) {
      res.status(404).json(NOT_FOUND);
      return;
    }

    const pins = this.#database.getPins(channelId, PIN_LIMIT);
    await this.#attachments.prepare(pins);
    const channel = this.#database.getChannel(channelId);
    if (channel === null) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    const visible = await this.#access.getVisibleChannels(channel.guildId, userId);
    const presented = this.#presenter.present(pins, visible);
    for (let i = 0; i < pins.length; i++) {
      presented.messages[i].pinnedAt = pins[i].pinnedAt;
      presented.messages[i].unpinnedAt = pins[i].unpinnedAt;
    }
    res.json({ messages: presented.messages, mentions: presented.mentions });
  }

  #loadPage(channelId, page) {
    if (page.kind === 'around') {
      return this.#loadAround(channelId, page.messageId);
    }
    if (page.kind === 'after') {
      const newer = this.#database.getMessagesAfter(channelId, page.time, PAGE_SIZE);
      return { messages: newer, hasMore: false, hasNewer: newer.length === PAGE_SIZE };
    }
    const older = this.#database.getMessages(channelId, { before: page.time, limit: PAGE_SIZE });
    return { messages: oldestFirst(older), hasMore: older.length === PAGE_SIZE, hasNewer: false };
  }

  #loadAround(channelId, messageId) {
    const target = this.#database.getMessage(messageId);
    if (target === null || target.channelId !== channelId) {
      return null;
    }
    const older = this.#database.getMessages(channelId, { before: target.createdAt, limit: HALF_PAGE });
    const newer = this.#database.getMessagesAfter(channelId, target.createdAt, HALF_PAGE);

    const messages = oldestFirst(older);
    messages.push(target);
    for (const message of newer) {
      messages.push(message);
    }
    return { messages: messages, hasMore: older.length === HALF_PAGE, hasNewer: newer.length === HALF_PAGE };
  }

  async #searchGuild(req, res) {
    const guildId = req.params.guildId;
    if (!isSnowflake(guildId)) {
      res.status(400).json({ error: 'Invalid server ID.' });
      return;
    }
    if (typeof req.query.q !== 'string') {
      res.status(400).json({ error: 'Missing search text.' });
      return;
    }

    const userId = req.user.userId;
    const visible = await this.#access.getVisibleChannels(guildId, userId);
    if (visible.length === 0) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    if (!this.#searchLimiter.isAllowed(userId)) {
      res.status(429).json({ error: 'You are searching too fast. Wait a minute and try again.' });
      return;
    }

    const result = await this.#search.search(guildId, req.query.q, visible);
    const messages = [];
    for (const messageId of result.ids) {
      const message = this.#database.getMessage(messageId);
      if (message !== null) {
        messages.push(message);
      }
    }
    await this.#attachments.prepare(messages);

    const channelNames = new Map();
    for (const channel of visible) {
      channelNames.set(channel.id, channel.name);
    }

    const presented = this.#presenter.present(messages, visible);
    for (const message of presented.messages) {
      message.channelName = channelNames.get(message.channelId);
    }
    res.json({ messages: presented.messages, mentions: presented.mentions, total: result.total });
  }
}
