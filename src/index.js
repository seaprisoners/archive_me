import { loadAppConfig } from './config.js';
import { Encryptor } from './security/Encryptor.js';
import { ArchiveDatabase } from './database/ArchiveDatabase.js';
import { LiveEvents } from './LiveEvents.js';
import { ArchiveBot } from './bot/ArchiveBot.js';
import { MessageArchiver } from './bot/MessageArchiver.js';
import { HistoryImporter } from './bot/HistoryImporter.js';
import { DeleterLookup } from './bot/DeleterLookup.js';
import { PinArchiver } from './bot/PinArchiver.js';
import { ProfilePictures } from './bot/ProfilePictures.js';
import { HelpCommand } from './bot/commands/HelpCommand.js';
import { ArchiveCommand } from './bot/commands/ArchiveCommand.js';
import { ForgetMeCommand } from './bot/commands/ForgetMeCommand.js';
import { buildWebServer } from './web/buildWebServer.js';
import { AccessControl } from './web/AccessControl.js';
import { AttachmentLinks } from './web/AttachmentLinks.js';
import { DiscordOAuth } from './web/DiscordOAuth.js';
import { BackupScheduler } from './BackupScheduler.js';

const ONE_HOUR_MS = 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * ONE_HOUR_MS;
const SEVEN_DAYS_MS = 7 * 24 * ONE_HOUR_MS;

process.umask(0o077);

const config = loadAppConfig();
const database = new ArchiveDatabase(config.databasePath, new Encryptor(config.encryptionKey));
const live = new LiveEvents();

const archiver = new MessageArchiver(database);
const pins = new PinArchiver(database);
const importer = new HistoryImporter(database, archiver, pins);

const commands = [new ArchiveCommand(database, importer), new ForgetMeCommand(database)];
const helpCommand = new HelpCommand(commands);
commands.unshift(helpCommand);

const bot = new ArchiveBot({ database, archiver, importer, pins, deleters: new DeleterLookup({}), live, commands });

const web = buildWebServer({
  config,
  database,
  live,
  access: new AccessControl(bot.client, database),
  attachments: new AttachmentLinks(bot.client, database),
  oauth: new DiscordOAuth({
    clientId: config.discordClientId,
    clientSecret: config.discordClientSecret,
    redirectUri: `${config.publicUrl}/auth/callback`,
  }),
  landingPage: 'index.html',
  appName: 'archive',
  sessionLengthMs: SEVEN_DAYS_MS,
});

function stopWith(lines) {
  for (const line of lines) {
    console.error(`[app] ${line}`);
  }
  database.close();
  process.exit(1);
}

if (!database.keyFits()) {
  stopWith([
    'The ENCRYPTION_KEY in .env does not fit this database, so the saved messages cannot be read.',
    'Put the original key back. Nothing was changed.',
  ]);
}

try {
  await web.start();
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    stopWith([
      `Port ${config.webPort} is already in use, so Archive Me is probably already running somewhere else.`,
      'Only run one copy at a time: stop the other one (Ctrl+C in its window), or set a different WEB_PORT in .env.',
    ]);
  }
  stopWith([`Could not start the website: ${error.message}`]);
}
console.log(`[web] Website running at ${config.publicUrl}`);

try {
  await bot.start(config.discordToken);
} catch (error) {
  await web.stop();
  stopWith([
    `Could not log in to Discord: ${error.message}`,
    'Check DISCORD_TOKEN in your .env file (Developer Portal > Bot > Reset Token).',
  ]);
}

const backups = new BackupScheduler(database, { folder: config.backupFolder, keep: 7 });
const pictures = new ProfilePictures(bot.client, database);

async function hourlyChores() {
  try {
    database.deleteExpiredSessions();
    database.deleteGuildsRemovedBefore(THIRTY_DAYS_MS);
    const saved = await backups.runIfDue();
    if (saved) {
      console.log('[app] Daily backup saved.');
    }
    await pictures.refreshIfDue();
  } catch (error) {
    console.error('[app] Hourly chores failed:', error.message);
  }
}

setInterval(hourlyChores, ONE_HOUR_MS);
hourlyChores();

let shuttingDown = false;

async function shutDown() {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log('[app] Shutting down...');
  await web.stop();
  await bot.stop();
  database.close();
  process.exit(0);
}

process.on('SIGINT', shutDown);
process.on('SIGTERM', shutDown);
