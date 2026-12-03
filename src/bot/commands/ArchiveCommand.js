import {
  SlashCommandBuilder,
  InteractionContextType,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
} from 'discord.js';
import { Command } from './Command.js';
import { channelRecord } from '../channelRecord.js';
import { AuditAction } from '../../database/AuditAction.js';

const ARCHIVABLE_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const NEEDED_BOT_PERMISSIONS = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];

const yesNo = (value) => (value ? '✅ yes' : '❌ no');

export class ArchiveCommand extends Command {
  adminOnly = true;
  #importer;

  constructor(database, importer) {
    super(database);
    this.#importer = importer;
  }

  get data() {
    return new SlashCommandBuilder()
      .setName('archive')
      .setDescription('Choose what this bot archives')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .setContexts(InteractionContextType.Guild)
      .addSubcommand((sub) =>
        sub
          .setName('add')
          .setDescription('Start archiving a channel')
          .addChannelOption((option) =>
            option.setName('channel').setDescription('The channel to archive').setRequired(true).addChannelTypes(...ARCHIVABLE_TYPES),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('remove')
          .setDescription('Stop archiving a channel (messages saved so far are kept)')
          .addChannelOption((option) =>
            option.setName('channel').setDescription('The channel to stop archiving').setRequired(true).addChannelTypes(...ARCHIVABLE_TYPES),
          ),
      )
      .addSubcommand((sub) => sub.setName('list').setDescription('Show which channels are archived'))
      .addSubcommand((sub) =>
        sub
          .setName('settings')
          .setDescription('Choose what gets saved. Leave everything empty to see the current settings.')
          .addBooleanOption((o) => o.setName('text').setDescription('Save message text?'))
          .addBooleanOption((o) => o.setName('attachments').setDescription('Save links to images, videos and files?'))
          .addBooleanOption((o) => o.setName('stickers').setDescription('Save stickers?'))
          .addBooleanOption((o) =>
            o.setName('deleted-log').setDescription('Keep messages deleted on Discord for moderators to see (30 days)?'),
          ),
      );
  }

  get helpLines() {
    return [
      { usage: '/archive add #channel', description: 'Saves that channel\'s entire history, then keeps saving new messages.' },
      { usage: '/archive remove #channel', description: 'Stops saving that channel. What was saved so far stays.' },
      { usage: '/archive list', description: 'Shows every channel being archived.' },
      {
        usage: '/archive settings',
        description: 'Choose whether text, attachments and stickers are saved, and whether moderators get a 30-day log of deleted messages.',
      },
    ];
  }

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

    switch (subcommand) {
      case 'add':
        return reply(this.#add(interaction));
      case 'remove':
        return reply(this.#remove(interaction));
      case 'list':
        return reply(this.#list(interaction.guildId));
      case 'settings':
        return reply(this.#settings(interaction));
    }
  }

  #add(interaction) {
    const channel = interaction.options.getChannel('channel', true, ARCHIVABLE_TYPES);
    if (channel.guildId !== interaction.guildId) return 'That channel is not in this server.';

    if (!channel.permissionsFor(interaction.member)?.has(PermissionFlagsBits.ViewChannel)) {
      return 'You can only archive channels you can see yourself.';
    }

    const botCanRead = channel.permissionsFor(interaction.guild.members.me)?.has(NEEDED_BOT_PERMISSIONS);
    if (!botCanRead) {
      return `I can't read <#${channel.id}>. Give me "View Channel" and "Read Message History" there first.`;
    }

    this.database.saveChannel(channelRecord(channel));
    this.database.setChannelArchived(channel.id, true);
    this.#audit(interaction, AuditAction.ARCHIVE_CHANNEL_ADDED, channel.id);
    this.#importer.enqueue(channel);
    return `📁 Now archiving <#${channel.id}>. Older messages are being imported in the background, which can take a while in big channels. Check progress with \`/archive list\`.`;
  }

  #remove(interaction) {
    const channel = interaction.options.getChannel('channel', true, ARCHIVABLE_TYPES);
    if (channel.guildId !== interaction.guildId) return 'That channel is not in this server.';

    this.database.setChannelArchived(channel.id, false);
    this.#audit(interaction, AuditAction.ARCHIVE_CHANNEL_REMOVED, channel.id);
    return `Stopped archiving <#${channel.id}>.`;
  }

  #audit(interaction, action, channelId = null) {
    const { user } = interaction;
    this.database.saveUser({ id: user.id, username: user.username, displayName: user.globalName, avatarHash: user.avatar });
    this.database.addAuditEntry({ guildId: interaction.guildId, actorId: user.id, action, channelId });
  }

  #list(guildId) {
    const archived = this.database.getChannels(guildId).filter((channel) => channel.isArchived);
    if (archived.length === 0) return 'No channels are archived yet. Use `/archive add #channel`.';
    const status = (channel) => (channel.historyComplete ? '✅ full history saved' : '⏳ importing older messages...');
    return `**Archived channels:**\n${archived.map((channel) => `• <#${channel.id}>: ${status(channel)}`).join('\n')}`;
  }

  #settings(interaction) {
    const current = this.database.getGuildSettings(interaction.guildId);
    if (!current) return 'I am still setting up this server. Try again in a few seconds.';
    const updated = {
      archiveText: interaction.options.getBoolean('text') ?? current.archiveText,
      archiveAttachments: interaction.options.getBoolean('attachments') ?? current.archiveAttachments,
      archiveStickers: interaction.options.getBoolean('stickers') ?? current.archiveStickers,
      logDeleted: interaction.options.getBoolean('deleted-log') ?? current.logDeleted,
    };
    const changed = Object.keys(updated).some((key) => updated[key] !== current[key]);
    if (changed) {
      this.database.updateGuildSettings(interaction.guildId, updated);
      this.#audit(interaction, AuditAction.ARCHIVE_SETTINGS_CHANGED);
    }

    return [
      '**What gets saved in this server:**',
      `Text: ${yesNo(updated.archiveText)}`,
      `Attachments (links only): ${yesNo(updated.archiveAttachments)}`,
      `Stickers: ${yesNo(updated.archiveStickers)}`,
      `Deleted-message log for moderators (kept 30 days): ${yesNo(updated.logDeleted)}`,
    ].join('\n');
  }
}
