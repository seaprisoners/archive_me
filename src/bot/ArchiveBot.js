import { Client, GatewayIntentBits, Partials, Events, ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { AuditAction } from '../database/AuditAction.js';
import { channelRecord } from './channelRecord.js';
import { MessageArchiver } from './MessageArchiver.js';

const TRACKED_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildCategory]);

export class ArchiveBot {
  #client;
  #database;
  #archiver;
  #importer;
  #live;
  #commands = new Map();

  constructor({ database, archiver, importer, live, commands }) {
    this.#database = database;
    this.#archiver = archiver;
    this.#importer = importer;
    this.#live = live;
    for (const command of commands) this.#commands.set(command.data.name, command);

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

  #registerEvents() {
    const on = (event, handler) => this.#client.on(event, this.#safely(event, handler));

    this.#client.once(Events.ClientReady, this.#safely('ready', (client) => this.#onReady(client)));

    on(Events.GuildCreate, (guild) => this.#syncGuild(guild));
    on(Events.GuildUpdate, (_old, guild) => this.#saveGuild(guild));
    on(Events.GuildDelete, (guild) => this.#onRemovedFromGuild(guild.id));

    on(Events.ChannelCreate, (channel) => this.#saveChannel(channel));
    on(Events.ChannelUpdate, (_old, channel) => this.#saveChannel(channel));
    on(Events.ChannelDelete, (channel) => this.#onChannelDeleted(channel.guildId, channel.id));

    on(Events.MessageCreate, (message) => {
      if (this.#archiver.save(message)) this.#live.created(message.channelId, message.id);
    });
    on(Events.MessageUpdate, async (_old, message) => {
      if (await this.#archiver.update(message)) this.#live.updated(message.channelId, message.id);
    });
    on(Events.MessageDelete, (message) => {
      this.#database.deleteMessage(message.id, { keepForModerators: true });
      this.#live.deleted(message.channelId, message.id);
    });
    on(Events.MessageBulkDelete, (messages, channel) => this.#onBulkDelete([...messages.keys()], channel));

    on(Events.MessageReactionAdd, (reaction) => this.#archiver.updateReaction(reaction));
    on(Events.MessageReactionRemove, (reaction) => this.#archiver.updateReaction(reaction));
    on(Events.MessageReactionRemoveEmoji, (reaction) => {
      this.#database.setReactionCount(reaction.message.id, { ...MessageArchiver.reactionInfo(reaction), count: 0 });
    });
    on(Events.MessageReactionRemoveAll, (message) => this.#database.clearReactions(message.id));

    on(Events.GuildMemberAdd, (member) => this.#recordMemberEvent(member, 'join'));
    on(Events.GuildMemberRemove, (member) => this.#recordMemberEvent(member, 'leave'));

    on(Events.InteractionCreate, (interaction) => this.#onInteraction(interaction));

    this.#client.on(Events.Error, (error) => console.error('[bot] Discord connection error:', error.message));
  }

  async #onReady(client) {
    console.log(`[bot] Logged in as ${client.user.tag}`);

    await client.application.commands.set([...this.#commands.values()].map((command) => command.data.toJSON()));

    for (const guild of client.guilds.cache.values()) this.#syncGuild(guild);
    for (const guildId of this.#database.getGuildIds()) {
      if (!client.guilds.cache.has(guildId)) this.#onRemovedFromGuild(guildId);
    }

    for (const channelId of this.#database.getArchivedChannelIds()) {
      const channel = client.channels.cache.get(channelId);
      if (channel) this.#importer.enqueue(channel);
    }
  }

  async #onInteraction(interaction) {
    if (!interaction.isChatInputCommand()) return;
    const command = this.#commands.get(interaction.commandName);
    if (!command) return;

    const replyPrivately = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

    if (!interaction.inCachedGuild()) {
      return replyPrivately('Please use this command inside a server.');
    }
    if (command.adminOnly && !interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
      return replyPrivately('Only people with the "Manage Server" permission can use this.');
    }

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`[bot] /${interaction.commandName} failed:`, error.message);
      const content = 'Something went wrong. Please try again.';
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      } else {
        await replyPrivately(content);
      }
    }
  }

  #onRemovedFromGuild(guildId) {
    if (this.#database.markGuildRemoved(guildId)) {
      this.#database.addAuditEntry({ guildId, action: AuditAction.BOT_REMOVED });
    }
  }

  #onChannelDeleted(guildId, channelId) {
    if (!guildId || !this.#database.getChannel(channelId)) return;
    if (this.#database.markChannelDeleted(channelId)) {
      this.#database.addAuditEntry({ guildId, action: AuditAction.CHANNEL_DELETED_ON_DISCORD, channelId });
    }
  }

  #onBulkDelete(messageIds, channel) {
    if (!channel?.guildId) return;
    this.#database.moveToRecycleBin(messageIds, {
      guildId: channel.guildId,
      reason: 'Bulk deleted on Discord',
      action: AuditAction.DISCORD_BULK_DELETE,
    });
    for (const messageId of messageIds) this.#live.deleted(channel.id, messageId);
  }

  #saveGuild(guild) {
    this.#database.saveGuild({ id: guild.id, name: guild.name, iconHash: guild.icon, ownerId: guild.ownerId });
  }

  #syncGuild(guild) {
    this.#saveGuild(guild);

    const liveChannelIds = new Set();
    for (const channel of guild.channels.cache.values()) {
      if (this.#saveChannel(channel)) liveChannelIds.add(channel.id);
    }
    for (const stored of this.#database.getChannels(guild.id)) {
      if (!liveChannelIds.has(stored.id)) this.#onChannelDeleted(guild.id, stored.id);
    }
  }

  #saveChannel(channel) {
    if (!channel.guildId || !TRACKED_CHANNEL_TYPES.has(channel.type)) return false;
    this.#database.saveChannel(channelRecord(channel));
    return true;
  }

  #recordMemberEvent(member, kind) {
    if (member.user.bot || this.#database.isOptedOut(member.id)) return;
    this.#database.recordMemberEvent(member.guild.id, member.id, kind);
  }

  #safely(eventName, handler) {
    return async (...args) => {
      try {
        await handler(...args);
      } catch (error) {
        console.error(`[bot] ${eventName} failed:`, error.message);
      }
    };
  }
}
