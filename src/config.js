import { existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

const PROJECT_ROOT = join(import.meta.dirname, '..');
const ENV_FILE = join(PROJECT_ROOT, '.env');

if (existsSync(ENV_FILE)) {
  process.loadEnvFile(ENV_FILE);
}

function requireSetting(name) {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing setting "${name}". Copy .env.example to .env and fill it in.`);
  }
  return value.trim();
}

function resolvePath(path) {
  return isAbsolute(path) ? path : join(PROJECT_ROOT, path);
}

function readPort(value) {
  const port = Number.parseInt(value ?? '3000', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WEB_PORT must be a number between 1 and 65535.');
  return port;
}

const publicUrl = new URL(process.env.PUBLIC_URL ?? 'http://localhost:3000');

export const config = Object.freeze({
  encryptionKey: requireSetting('ENCRYPTION_KEY'),
  discordToken: requireSetting('DISCORD_TOKEN'),
  discordClientId: requireSetting('DISCORD_CLIENT_ID'),
  discordClientSecret: requireSetting('DISCORD_CLIENT_SECRET'),
  databasePath: resolvePath(process.env.DATABASE_PATH ?? 'data/archive.db'),
  backupFolder: resolvePath(process.env.BACKUP_FOLDER ?? 'data/backups'),
  publicUrl: publicUrl.origin,
  webHost: process.env.WEB_HOST ?? '127.0.0.1',
  webPort: readPort(process.env.WEB_PORT),
});
