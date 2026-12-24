import {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from 'discord.js';
import { Command } from './Command.js';

const CONFIRM_ID = 'forget-me:confirm';
const CANCEL_ID = 'forget-me:cancel';
const TIME_TO_DECIDE_MS = 60 * 1000;

export class ForgetMeCommand extends Command {
  get data() {
    return new SlashCommandBuilder()
      .setName('forget-me')
      .setDescription('Delete everything this archive saved about you, and stop archiving you')
      .setContexts(InteractionContextType.Guild);
  }

  get helpLines() {
    return [
      {
        usage: '/forget-me',
        description: 'Deletes all your archived messages in every server, and the bot never archives you again.',
      },
    ];
  }

  async execute(interaction) {
    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(CONFIRM_ID).setLabel('Yes, delete everything').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(CANCEL_ID).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );

    const response = await interaction.reply({
      content: 'This deletes **all** your archived messages in **every** server, and you will not be archived again. This cannot be undone. Are you sure?',
      components: [buttons],
      flags: MessageFlags.Ephemeral,
      withResponse: true,
    });

    let click;
    try {
      click = await response.resource.message.awaitMessageComponent({
        filter: (button) => {
          return button.user.id === interaction.user.id;
        },
        time: TIME_TO_DECIDE_MS,
      });
    } catch {
      await interaction.editReply({ content: 'Timed out. Nothing was deleted.', components: [] });
      return;
    }

    if (click.customId !== CONFIRM_ID) {
      await click.update({ content: 'Cancelled. Nothing was deleted.', components: [] });
      return;
    }

    this.database.forgetUser(interaction.user.id);
    await click.update({ content: '🗑️ Done. Everything about you was deleted, and you won\'t be archived again.', components: [] });
  }
}
