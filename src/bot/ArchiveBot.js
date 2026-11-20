import { Client, GatewayIntentBits, Partials, Events, ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';
const TRACKED_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildCategory]);

export class ArchiveBot {
  #client;
  #database;
  #archiver;
  #importer;
  #commands = new Map();

  constructor({ database, archiver, importer, commands }) {
    this.#database = database;
    this.#archiver = archiver;
    this.#importer = importer;
    for (const command of commands) this.#commands.set(command.data.name, command);

    this.#client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
      ],
      partials: [Partials.Message],
      allowedMentions: { parse: [] },
    });

    this.#registerEvents();
  }

  async start(token) {
    await this.#client.login(token);
  }

  async stop() {
    await this.#client.destroy();
  }

  #registerEvents() {
    const on = (event, handler) => this.#client.on(event, this.#safely(event, handler));
    const db = this.#database;

    this.#client.once(Events.ClientReady, this.#safely('ready', (client) => this.#onReady(client)));

    on(Events.GuildCreate, (guild) => this.#syncGuild(guild));
    on(Events.GuildUpdate, (_old, guild) => db.saveGuild({ id: guild.id, name: guild.name, iconHash: guild.icon }));
    on(Events.GuildDelete, (guild) => db.deleteGuild(guild.id));

    on(Events.ChannelCreate, (channel) => this.#saveChannel(channel));
    on(Events.ChannelUpdate, (_old, channel) => this.#saveChannel(channel));
    on(Events.ChannelDelete, (channel) => db.deleteChannel(channel.id));

    on(Events.MessageCreate, (message) => this.#archiver.save(message));
    on(Events.MessageUpdate, (_old, message) => this.#archiver.update(message));
    on(Events.MessageDelete, (message) => db.deleteMessage(message.id));
    on(Events.MessageBulkDelete, (messages) => messages.forEach((message) => db.deleteMessage(message.id)));

    on(Events.GuildMemberAdd, (member) => this.#recordMemberEvent(member, 'join'));
    on(Events.GuildMemberRemove, (member) => this.#recordMemberEvent(member, 'leave'));

    on(Events.InteractionCreate, (interaction) => this.#onInteraction(interaction));

    this.#client.on(Events.Error, (error) => console.error('[bot] Discord connection error:', error.message));
  }

  async #onReady(client) {
    console.log(`[bot] Logged in as ${client.user.tag}`);

    await client.application.commands.set([...this.#commands.values()].map((command) => command.data.toJSON()));

    const currentGuildIds = new Set(client.guilds.cache.keys());
    for (const guild of client.guilds.cache.values()) this.#syncGuild(guild);
    for (const guildId of this.#database.getGuildIds()) {
      if (!currentGuildIds.has(guildId)) this.#database.deleteGuild(guildId);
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

  #syncGuild(guild) {
    this.#database.saveGuild({ id: guild.id, name: guild.name, iconHash: guild.icon });

    const liveChannelIds = new Set();
    for (const channel of guild.channels.cache.values()) {
      if (this.#saveChannel(channel)) liveChannelIds.add(channel.id);
    }
    for (const stored of this.#database.getChannels(guild.id)) {
      if (!liveChannelIds.has(stored.id)) this.#database.deleteChannel(stored.id);
    }
  }

  #saveChannel(channel) {
    if (!channel.guildId || !TRACKED_CHANNEL_TYPES.has(channel.type)) return false;
    this.#database.saveChannel({
      id: channel.id,
      guildId: channel.guildId,
      name: channel.name,
      type: channel.type,
      parentId: channel.parentId,
      position: channel.rawPosition,
    });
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
