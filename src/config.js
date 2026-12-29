import { existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

const PROJECT_ROOT = join(import.meta.dirname, '..');
const ENV_FILE = join(PROJECT_ROOT, '.env');

function loadEnvFile() {
  if (existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
  }
}

function readSetting(name, defaultValue) {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    return defaultValue;
  }
  return value.trim();
}

function requireSetting(name) {
  const value = readSetting(name, null);
  if (value === null) {
    throw new Error(`Missing setting "${name}". Copy .env.example to .env and fill it in.`);
  }
  return value;
}

function readPath(name, defaultPath) {
  const path = readSetting(name, defaultPath);
  if (isAbsolute(path)) {
    return path;
  }
  return join(PROJECT_ROOT, path);
}

function readPort(name, defaultPort) {
  const port = Number(readSetting(name, String(defaultPort)));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a number between 1 and 65535.`);
  }
  return port;
}

function readPublicUrl(name, defaultUrl) {
  const url = new URL(readSetting(name, defaultUrl));
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must start with http:// or https://`);
  }
  return url.origin;
}

export function loadAppConfig() {
  loadEnvFile();
  return Object.freeze({
    encryptionKey: requireSetting('ENCRYPTION_KEY'),
    discordToken: requireSetting('DISCORD_TOKEN'),
    discordClientId: requireSetting('DISCORD_CLIENT_ID'),
    discordClientSecret: requireSetting('DISCORD_CLIENT_SECRET'),
    databasePath: readPath('DATABASE_PATH', 'data/archive.db'),
    backupFolder: readPath('BACKUP_FOLDER', 'data/backups'),
    publicUrl: readPublicUrl('PUBLIC_URL', 'http://localhost:3000'),
    webHost: readSetting('WEB_HOST', '127.0.0.1'),
    webPort: readPort('WEB_PORT', 3000),
    trustedProxy: readSetting('TRUSTED_PROXY', 'loopback'),
  });
}

export function loadDemoConfig() {
  return Object.freeze({
    publicUrl: readPublicUrl('DEMO_PUBLIC_URL', 'http://localhost:3001'),
    webHost: readSetting('DEMO_WEB_HOST', '127.0.0.1'),
    webPort: readPort('DEMO_WEB_PORT', 3001),
    trustedProxy: readSetting('TRUSTED_PROXY', 'loopback'),
  });
}
