import { config } from './config.js';
import { Encryptor } from './security/Encryptor.js';
import { ArchiveDatabase } from './database/ArchiveDatabase.js';
import { LiveEvents } from './LiveEvents.js';
import { ArchiveBot } from './bot/ArchiveBot.js';
import { MessageArchiver } from './bot/MessageArchiver.js';
import { HistoryImporter } from './bot/HistoryImporter.js';
import { HelpCommand } from './bot/commands/HelpCommand.js';
import { ArchiveCommand } from './bot/commands/ArchiveCommand.js';
import { ForgetMeCommand } from './bot/commands/ForgetMeCommand.js';
import { buildWebServer } from './web/buildWebServer.js';
import { BackupScheduler } from './BackupScheduler.js';

const ONE_HOUR_MS = 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * ONE_HOUR_MS;

const database = new ArchiveDatabase(config.databasePath, new Encryptor(config.encryptionKey));
const live = new LiveEvents();

const archiver = new MessageArchiver(database);
const importer = new HistoryImporter(database, archiver);

const commands = [new ArchiveCommand(database, importer), new ForgetMeCommand(database)];
commands.unshift(new HelpCommand(commands));

const bot = new ArchiveBot({ database, archiver, importer, live, commands });
const web = buildWebServer({ config, database, client: bot.client, live });

function stopWith(...lines) {
  for (const line of lines) console.error(`[app] ${line}`);
  database.close();
  process.exit(1);
}

try {
  await web.start();
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    stopWith(
      `Port ${config.webPort} is already in use, so Archive Me is probably already running somewhere else.`,
      'Only run one copy at a time: stop the other one (Ctrl+C in its window), or set a different WEB_PORT in .env.',
    );
  }
  stopWith(`Could not start the website: ${error.message}`);
}
console.log(`[web] Website running at ${config.publicUrl}`);

try {
  await bot.start(config.discordToken);
} catch (error) {
  await web.stop();
  stopWith(
    `Could not log in to Discord: ${error.message}`,
    'Check DISCORD_TOKEN in your .env file (Developer Portal > Bot > Reset Token).',
  );
}

const backups = new BackupScheduler(database, { folder: config.backupFolder, keep: 7 });

async function hourlyChores() {
  database.deleteExpiredSessions();
  database.deleteOldDeletedMessages(THIRTY_DAYS_MS);
  database.deleteGuildsRemovedBefore(THIRTY_DAYS_MS);
  try {
    if (await backups.runIfDue()) console.log('[app] Daily backup saved.');
  } catch (error) {
    console.error('[app] Backup failed:', error.message);
  }
}
await hourlyChores();
setInterval(hourlyChores, ONE_HOUR_MS).unref();

process.on('SIGINT', async () => {
  console.log('\n[app] Shutting down...');
  await web.stop();
  await bot.stop();
  database.close();
  process.exit(0);
});
