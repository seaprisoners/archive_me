import { Client, GatewayIntentBits, Partials, Events, ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { channelRecord } from './channelRecord.js';
import { MessageArchiver } from './MessageArchiver.js';

const TRACKED_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildCategory];

export class ArchiveBot {
  #client;
  #database;
  #archiver;
  #importer;
  #pins;
  #deleters;
  #live;
  #commands = new Map();

  constructor({ database, archiver, importer, pins, deleters, live, commands }) {
    this.#database = database;
    this.#archiver = archiver;
    this.#importer = importer;
    this.#pins = pins;
    this.#deleters = deleters;
    this.#live = live;
    for (const command of commands) {
      this.#commands.set(command.data.name, command);
    }

    this.#client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessageReactions,
      ],
      partials: [Partials.Message, Partials.Reaction],
      allowedMentions: { parse: [] },
    });

    this.#registerEvents();
  }

  get client() {
    return this.#client;
  }

  async start(token) {
    await this.#client.login(token);
  }

  async stop() {
    await this.#client.destroy();
  }

  #on(event, handler) {
    this.#client.on(event, async (first, second) => {
      try {
        await handler(first, second);
      } catch (error) {
        console.error(`[bot] ${event} failed:`, error.message);
      }
    });
  }

  #registerEvents() {
    this.#client.once(Events.ClientReady, async (client) => {
      try {
        await this.#onReady(client);
      } catch (error) {
        console.error('[bot] ready failed:', error.message);
      }
    });

    this.#on(Events.GuildCreate, (guild) => this.#syncGuild(guild));
    this.#on(Events.GuildAvailable, (guild) => this.#syncGuild(guild));
    this.#on(Events.GuildUpdate, (oldGuild, guild) => this.#saveGuild(guild));
    this.#on(Events.GuildDelete, (guild) => this.#onRemovedFromGuild(guild.id));

    this.#on(Events.ChannelCreate, (channel) => this.#saveChannel(channel));
    this.#on(Events.ChannelUpdate, (oldChannel, channel) => this.#saveChannel(channel));
    this.#on(Events.ChannelDelete, (channel) => this.#onChannelDeleted(channel.guildId, channel.id));

    this.#on(Events.ChannelPinsUpdate, (channel) => this.#pins.sync(channel));

    this.#on(Events.MessageCreate, (message) => this.#onMessageCreated(message));
    this.#on(Events.MessageUpdate, (oldMessage, message) => this.#onMessageUpdated(message));
    this.#on(Events.MessageDelete, (message) => this.#onMessageDeleted(message));
    this.#on(Events.MessageBulkDelete, (messages, channel) => this.#onBulkDelete(messages, channel));

    this.#on(Events.MessageReactionAdd, (reaction) => this.#onReactionChanged(reaction));
    this.#on(Events.MessageReactionRemove, (reaction) => this.#onReactionChanged(reaction));
    this.#on(Events.MessageReactionRemoveEmoji, (reaction) => this.#onReactionEmojiRemoved(reaction));
    this.#on(Events.MessageReactionRemoveAll, (message) => this.#onReactionsCleared(message));

    this.#on(Events.GuildMemberAdd, (member) => this.#recordMemberEvent(member, 'join'));
    this.#on(Events.GuildMemberRemove, (member) => this.#recordMemberEvent(member, 'leave'));
    this.#on(Events.UserUpdate, (oldUser, user) => this.#database.updateAvatar(user.id, user.avatar));

    this.#on(Events.InteractionCreate, (interaction) => this.#onInteraction(interaction));

    this.#client.on(Events.Error, (error) => {
      console.error('[bot] Discord connection error:', error.message);
    });
  }

  async #onReady(client) {
    console.log(`[bot] Logged in as ${client.user.tag}`);

    for (const guild of client.guilds.cache.values()) {
      this.#syncGuild(guild);
    }
    for (const guildId of this.#database.getGuildIds()) {
      if (!client.guilds.cache.has(guildId)) {
        this.#onRemovedFromGuild(guildId);
      }
    }

    for (const channelId of this.#database.getArchivedChannelIds()) {
      const channel = client.channels.cache.get(channelId);
      if (channel) {
        this.#importer.enqueue(channel);
      }
    }

    for (const guild of client.guilds.cache.values()) {
      try {
        await this.#deleters.remember(guild);
      } catch (error) {
        console.error('[bot] reading the Discord audit log failed:', error.message);
      }
    }

    const commandData = [];
    for (const command of this.#commands.values()) {
      commandData.push(command.data.toJSON());
    }
    await client.application.commands.set(commandData);
  }

  #onMessageCreated(message) {
    if (this.#archiver.save(message)) {
      this.#live.created(message.channelId, message.id);
    }
  }

  async #onMessageUpdated(message) {
    const saved = await this.#archiver.update(message);
    if (saved) {
      this.#live.updated(message.channelId, message.id);
    }
  }

  async #onMessageDeleted(message) {
    const moved = this.#database.moveDeletedOnDiscord(message.id);
    this.#live.deleted(message.channelId, message.id);
    if (!moved) {
      return;
    }

    const owner = this.#database.getMessageOwner(message.id);
    const deleter = await this.#deleters.findForMessage(message.guild, message.channelId, owner.authorId);
    this.#rememberPerson(deleter.user);
    this.#database.setDeleter([message.id], deleter.userId, deleter.checked);
  }

  #rememberPerson(user) {
    if (user && user.username) {
      this.#database.saveUser({ id: user.id, username: user.username, displayName: user.globalName, avatarHash: user.avatar });
    }
  }

  async #onReactionChanged(reaction) {
    const saved = await this.#archiver.updateReaction(reaction);
    if (saved) {
      this.#live.updated(reaction.message.channelId, reaction.message.id);
    }
  }

  #onReactionsCleared(message) {
    this.#database.clearReactions(message.id);
    this.#live.updated(message.channelId, message.id);
  }

  #onReactionEmojiRemoved(reaction) {
    const info = MessageArchiver.reactionInfo(reaction);
    info.count = 0;
    this.#database.setReactionCount(reaction.message.id, info);
    this.#live.updated(reaction.message.channelId, reaction.message.id);
  }

  async #onInteraction(interaction) {
    if (!interaction.isChatInputCommand()) {
      return;
    }
    const command = this.#commands.get(interaction.commandName);
    if (command === undefined) {
      return;
    }

    if (!interaction.inCachedGuild()) {
      await this.#replyPrivately(interaction, 'Please use this command inside a server.');
      return;
    }
    if (command.adminOnly && !interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
      await this.#replyPrivately(interaction, 'Only people with the "Manage Server" permission can use this.');
      return;
    }

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`[bot] /${interaction.commandName} failed:`, error.message);
      const content = 'Something went wrong. Please try again.';
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({ content: content, flags: MessageFlags.Ephemeral });
      } else {
        await this.#replyPrivately(interaction, content);
      }
    }
  }

  async #replyPrivately(interaction, content) {
    await interaction.reply({ content: content, flags: MessageFlags.Ephemeral });
  }

  #onRemovedFromGuild(guildId) {
    this.#database.markGuildRemoved(guildId);
  }

  #onChannelDeleted(guildId, channelId) {
    if (!guildId || this.#database.getChannel(channelId) === null) {
      return;
    }
    this.#database.markChannelDeleted(channelId);
  }

  async #onBulkDelete(messages, channel) {
    if (!channel || !channel.guildId) {
      return;
    }
    const messageIds = [];
    for (const messageId of messages.keys()) {
      messageIds.push(messageId);
    }
    const moved = this.#database.moveToDeleted(messageIds, {
      guildId: channel.guildId,
      actorId: null,
      reason: 'Bulk deleted on Discord',
    });
    for (const messageId of messageIds) {
      this.#live.deleted(channel.id, messageId);
    }
    if (moved === 0) {
      return;
    }

    const deleter = await this.#deleters.findForBulkDelete(channel.guild, channel.id);
    this.#rememberPerson(deleter.user);
    this.#database.setDeleter(messageIds, deleter.userId, false);
  }

  #saveGuild(guild) {
    this.#database.saveGuild({ id: guild.id, name: guild.name, iconHash: guild.icon, ownerId: guild.ownerId });
  }

  #syncGuild(guild) {
    if (guild.available === false) {
      return;
    }
    this.#saveGuild(guild);

    const liveChannelIds = new Set();
    for (const channel of guild.channels.cache.values()) {
      if (this.#saveChannel(channel)) {
        liveChannelIds.add(channel.id);
      }
    }
    for (const stored of this.#database.getChannels(guild.id)) {
      if (!liveChannelIds.has(stored.id)) {
        this.#onChannelDeleted(guild.id, stored.id);
      }
    }
  }

  #saveChannel(channel) {
    if (!channel.guildId || !TRACKED_CHANNEL_TYPES.includes(channel.type)) {
      return false;
    }
    this.#database.saveChannel(channelRecord(channel));
    return true;
  }

  #recordMemberEvent(member, kind) {
    if (member.user.bot || this.#database.isOptedOut(member.id)) {
      return;
    }
    this.#database.recordMemberEvent(member.guild.id, member.id, kind);
  }
}
