import { config } from './config.js';
import { Encryptor } from './security/Encryptor.js';
import { ArchiveDatabase } from './database/ArchiveDatabase.js';
import { ArchiveBot } from './bot/ArchiveBot.js';
import { MessageArchiver } from './bot/MessageArchiver.js';
import { HistoryImporter } from './bot/HistoryImporter.js';
import { HelpCommand } from './bot/commands/HelpCommand.js';
import { ArchiveCommand } from './bot/commands/ArchiveCommand.js';
import { ForgetMeCommand } from './bot/commands/ForgetMeCommand.js';

const database = new ArchiveDatabase(config.databasePath, new Encryptor(config.encryptionKey));

const archiver = new MessageArchiver(database);
const importer = new HistoryImporter(database, archiver);

const commands = [new ArchiveCommand(database, importer), new ForgetMeCommand(database)];
commands.unshift(new HelpCommand(commands));

const bot = new ArchiveBot({ database, archiver, importer, commands });
try {
  await bot.start(config.discordToken);
} catch (error) {
  console.error(`[app] Could not log in to Discord: ${error.message}`);
  console.error('[app] Check DISCORD_TOKEN in your .env file (Developer Portal > Bot > Reset Token).');
  database.close();
  process.exit(1);
}

process.on('SIGINT', async () => {
  console.log('\n[app] Shutting down...');
  await bot.stop();
  database.close();
  process.exit(0);
});
