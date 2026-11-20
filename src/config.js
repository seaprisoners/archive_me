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

export const config = Object.freeze({
  encryptionKey: requireSetting('ENCRYPTION_KEY'),
  discordToken: requireSetting('DISCORD_TOKEN'),
  databasePath: resolvePath(process.env.DATABASE_PATH ?? 'data/archive.db'),
});
