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
    const sections = this.#commands.map((command) => {
      const lines = command.helpLines.map((line) => `\`${line.usage}\`\n${line.description}`);
      const title = command.adminOnly ? '**Admins only** (needs "Manage Server")' : '**Everyone**';
      return `${title}\n${lines.join('\n\n')}`;
    });

    await interaction.reply({
      content: `## How this archive bot works\n\n${sections.join('\n\n')}`,
      flags: MessageFlags.Ephemeral,
    });
  }
}
