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

function yesNo(value) {
  if (value) {
    return '✅ yes';
  }
  return '❌ no';
}

function pickBoolean(value, current) {
  if (value === null || value === undefined) {
    return current;
  }
  return value;
}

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
      .addSubcommand((subcommand) =>
        subcommand
          .setName('add')
          .setDescription('Start archiving a channel')
          .addChannelOption((option) =>
            option.setName('channel').setDescription('The channel to archive').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName('remove')
          .setDescription('Stop archiving a channel (messages saved so far are kept)')
          .addChannelOption((option) =>
            option.setName('channel').setDescription('The channel to stop archiving').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
          ),
      )
      .addSubcommand((subcommand) => subcommand.setName('list').setDescription('Show which channels are archived'))
      .addSubcommand((subcommand) =>
        subcommand
          .setName('settings')
          .setDescription('Choose what gets saved. Leave everything empty to see the current settings.')
          .addBooleanOption((option) => option.setName('text').setDescription('Save message text?'))
          .addBooleanOption((option) => option.setName('attachments').setDescription('Save links to images, videos and files?'))
          .addBooleanOption((option) => option.setName('stickers').setDescription('Save stickers?'))
          .addBooleanOption((option) =>
            option.setName('deleted-log').setDescription('Keep messages deleted on Discord for moderators to see (30 days)?'),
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
    let answer = 'Unknown command.';
    if (subcommand === 'add') {
      answer = this.#add(interaction);
    } else if (subcommand === 'remove') {
      answer = this.#remove(interaction);
    } else if (subcommand === 'list') {
      answer = this.#list(interaction.guildId);
    } else if (subcommand === 'settings') {
      answer = this.#settings(interaction);
    }
    await interaction.reply({ content: answer, flags: MessageFlags.Ephemeral });
  }

  #add(interaction) {
    const channel = interaction.options.getChannel('channel', true, ARCHIVABLE_TYPES);
    if (channel.guildId !== interaction.guildId) {
      return 'That channel is not in this server.';
    }

    const yourPermissions = channel.permissionsFor(interaction.member);
    if (!yourPermissions || !yourPermissions.has(PermissionFlagsBits.ViewChannel)) {
      return 'You can only archive channels you can see yourself.';
    }

    const botPermissions = channel.permissionsFor(interaction.guild.members.me);
    if (!botPermissions || !botPermissions.has(NEEDED_BOT_PERMISSIONS)) {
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
    if (channel.guildId !== interaction.guildId) {
      return 'That channel is not in this server.';
    }

    const yourPermissions = channel.permissionsFor(interaction.member);
    if (!yourPermissions || !yourPermissions.has(PermissionFlagsBits.ViewChannel)) {
      return 'You can only change channels you can see yourself.';
    }

    this.database.setChannelArchived(channel.id, false);
    this.#audit(interaction, AuditAction.ARCHIVE_CHANNEL_REMOVED, channel.id);
    return `Stopped archiving <#${channel.id}>.`;
  }

  #audit(interaction, action, channelId) {
    const user = interaction.user;
    this.database.saveUser({ id: user.id, username: user.username, displayName: user.globalName, avatarHash: user.avatar });
    this.database.addAuditEntry({ guildId: interaction.guildId, actorId: user.id, action: action, channelId: channelId });
  }

  #list(guildId) {
    const lines = [];
    for (const channel of this.database.getChannels(guildId)) {
      if (!channel.isArchived) {
        continue;
      }
      let status = '⏳ importing older messages...';
      if (channel.historyComplete) {
        status = '✅ full history saved';
      }
      lines.push(`• <#${channel.id}>: ${status}`);
    }
    if (lines.length === 0) {
      return 'No channels are archived yet. Use `/archive add #channel`.';
    }
    return `**Archived channels:**\n${lines.join('\n')}`;
  }

  #settings(interaction) {
    const current = this.database.getGuildSettings(interaction.guildId);
    if (current === null) {
      return 'I am still setting up this server. Try again in a few seconds.';
    }
    const options = interaction.options;
    const updated = {
      archiveText: pickBoolean(options.getBoolean('text'), current.archiveText),
      archiveAttachments: pickBoolean(options.getBoolean('attachments'), current.archiveAttachments),
      archiveStickers: pickBoolean(options.getBoolean('stickers'), current.archiveStickers),
      logDeleted: pickBoolean(options.getBoolean('deleted-log'), current.logDeleted),
    };

    let changed = false;
    if (updated.archiveText !== current.archiveText) {
      changed = true;
    }
    if (updated.archiveAttachments !== current.archiveAttachments) {
      changed = true;
    }
    if (updated.archiveStickers !== current.archiveStickers) {
      changed = true;
    }
    if (updated.logDeleted !== current.logDeleted) {
      changed = true;
    }
    if (changed) {
      this.database.updateGuildSettings(interaction.guildId, updated);
      this.#audit(interaction, AuditAction.ARCHIVE_SETTINGS_CHANGED, null);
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
