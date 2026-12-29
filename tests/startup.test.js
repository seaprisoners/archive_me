import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const FAKE_SETTINGS = {
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  DISCORD_TOKEN: 'fake-token-for-tests',
  DISCORD_CLIENT_ID: 'fake-client',
  DISCORD_CLIENT_SECRET: 'fake-secret',
  PUBLIC_URL: 'http://localhost:3000',
  WEB_HOST: '127.0.0.1',
  WEB_PORT: '3000',
};

function runNode(code, env) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: Object.assign({}, process.env, FAKE_SETTINGS, env),
    encoding: 'utf8',
  });
}

const loadConfig = 'const { loadAppConfig } = await import("./src/config.js"); console.log(JSON.stringify(loadAppConfig()));';

test('config: reads every setting', () => {
  const result = runNode(loadConfig, { WEB_PORT: '4567' });
  const config = JSON.parse(result.stdout);
  assert.equal(config.webPort, 4567);
  assert.equal(config.trustedProxy, 'loopback');
  assert.equal(config.publicUrl, 'http://localhost:3000');
  assert.ok(config.databasePath.endsWith(join('data', 'archive.db')));
  assert.ok(config.backupFolder.endsWith(join('data', 'backups')));
});

test('config: Docker can trust its own network as a proxy', () => {
  const result = runNode(loadConfig, { TRUSTED_PROXY: 'loopback, uniquelocal' });
  assert.equal(JSON.parse(result.stdout).trustedProxy, 'loopback, uniquelocal');
});

test('config: a missing setting stops the app and names the setting, never a value', () => {
  const result = runNode(loadConfig, { DISCORD_TOKEN: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing setting "DISCORD_TOKEN"/);
  assert.equal(result.stderr.includes('fake-secret'), false);
});

test('config: a bad port is refused', () => {
  const result = runNode(loadConfig, { WEB_PORT: '99999' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /WEB_PORT must be a number/);
});

test('config: the demo needs no secrets at all', () => {
  const code = 'const { loadDemoConfig } = await import("./src/config.js"); console.log(JSON.stringify(loadDemoConfig()));';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, DEMO_WEB_PORT: '4999' },
    encoding: 'utf8',
  });
  const config = JSON.parse(result.stdout);
  assert.equal(config.webPort, 4999);
  assert.equal(config.publicUrl, 'http://localhost:3001');
  assert.equal(config.encryptionKey, undefined);
});

test('generate-key: prints a fresh 32-byte key every time', () => {
  const first = spawnSync(process.execPath, ['scripts/generate-key.js'], { encoding: 'utf8' }).stdout.trim();
  const second = spawnSync(process.execPath, ['scripts/generate-key.js'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(Buffer.from(first, 'base64').length, 32);
  assert.notEqual(first, second);
});

test('startup: a second copy stops before its bot ever logs in, without printing secrets', async () => {
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address();
  const folder = mkdtempSync(join(tmpdir(), 'archive-startup-'));

  const child = spawn(process.execPath, ['src/index.js'], {
    env: Object.assign({}, process.env, FAKE_SETTINGS, {
      WEB_PORT: String(port),
      DATABASE_PATH: join(folder, 'archive.db'),
      BACKUP_FOLDER: join(folder, 'backups'),
    }),
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output = output + chunk;
  });
  child.stderr.on('data', (chunk) => {
    output = output + chunk;
  });
  const exitCode = await new Promise((resolve) => child.on('exit', resolve));
  blocker.close();
  rmSync(folder, { recursive: true, force: true });

  assert.equal(exitCode, 1);
  assert.match(output, /already in use/);
  assert.equal(output.includes('Logged in'), false);
  assert.equal(output.includes('fake-token-for-tests'), false);
});
