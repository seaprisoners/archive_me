import { SlashCommandBuilder, InteractionContextType, MessageFlags } from 'discord.js';
import { Command } from './Command.js';

export class HelpCommand extends Command {
  #commands;

  constructor(commands) {
    super(null);
    this.#commands = commands;
  }

  get data() {
    return new SlashCommandBuilder()
      .setName('help')
      .setDescription('Explains every command of this bot')
      .setContexts(InteractionContextType.Guild);
  }

  get helpLines() {
    return [{ usage: '/help', description: 'Shows this list.' }];
  }

  async execute(interaction) {
    const sections = [];
    for (const command of this.#commands) {
      let title = '**Everyone**';
      if (command.adminOnly) {
        title = '**Admins only** (needs "Manage Server")';
      }
      const lines = [];
      for (const line of command.helpLines) {
        lines.push(`\`${line.usage}\`\n${line.description}`);
      }
      sections.push(`${title}\n${lines.join('\n\n')}`);
    }

    await interaction.reply({
      content: `## How this archive bot works\n\n${sections.join('\n\n')}`,
      flags: MessageFlags.Ephemeral,
    });
  }
}
