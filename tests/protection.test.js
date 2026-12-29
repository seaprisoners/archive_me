import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PermissionFlagsBits } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { BackupScheduler } from '../src/BackupScheduler.js';
import { permissionsFromSnapshot, hasAll } from '../src/web/snapshotPermissions.js';
import { MessageArchiver } from '../src/bot/MessageArchiver.js';

const VIEW = PermissionFlagsBits.ViewChannel;
const READ = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const GUILD = 'g';
const base = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
const snapshot = (overwrites, { roleIds = [], isAdministrator = false, memberId = 'me' } = {}) =>
  permissionsFromSnapshot({ basePermissions: base, isAdministrator, guildId: GUILD, memberId, roleIds: new Set(roleIds), overwrites });

test('snapshot permissions: a private channel stays private after it is deleted', () => {
  const overwrites = [
    { id: GUILD, type: 0, allow: '0', deny: VIEW.toString() },
    { id: 'mods', type: 0, allow: VIEW.toString(), deny: '0' },
  ];
  assert.equal(hasAll(snapshot(overwrites), READ), false, 'everyone else is still locked out');
  assert.equal(hasAll(snapshot(overwrites, { roleIds: ['mods'] }), READ), true, 'the mod role still gets in');
});

test('snapshot permissions: a person-specific deny beats a role allow', () => {
  const overwrites = [
    { id: 'mods', type: 0, allow: VIEW.toString(), deny: '0' },
    { id: 'me', type: 1, allow: '0', deny: VIEW.toString() },
  ];
  assert.equal(hasAll(snapshot(overwrites, { roleIds: ['mods'] }), READ), false);
});

test('snapshot permissions: admins see everything, missing or broken snapshots show nothing', () => {
  assert.equal(hasAll(snapshot(null, { isAdministrator: true }), READ), true);
  assert.equal(hasAll(snapshot(null), READ), false);
  assert.equal(hasAll(snapshot([{ id: GUILD, type: 0, allow: 'not-a-number', deny: '0' }]), READ), false);
});

test('backups: one per day, and only the last 7 days are kept', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'archive-backups-'));
  const db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  for (let day = 24; day <= 31; day++) {
    writeFileSync(join(folder, `archive-2026-01-${day}.db`), 'old');
  }
  writeFileSync(join(folder, 'notes.txt'), 'not a backup, leave me alone');

  const scheduler = new BackupScheduler(db, { folder, days: 7 });
  assert.equal(await scheduler.runIfDue(new Date('2026-02-01T10:00:00Z')), true);
  assert.equal(await scheduler.runIfDue(new Date('2026-02-01T18:00:00Z')), false, 'only once per day');

  const files = readdirSync(folder).sort();
  assert.equal(files.filter((name) => name.endsWith('.db')).length, 7);
  assert.ok(files.includes('archive-2026-02-01.db'));
  assert.ok(files.includes('notes.txt'));
  assert.ok(!files.includes('archive-2026-01-25.db'), 'the ones older than a week were removed');
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

test('backups: old ones are deleted by age, even after the bot was off for a while', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'archive-age-'));
  const db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  const scheduler = new BackupScheduler(db, { folder, days: 7 });
  for (const name of ['archive-2026-01-01.db', 'archive-2026-01-24.db.unfinished', 'archive-2026-01-25.db', 'archive-2026-01-26.db', 'notes.txt']) {
    writeFileSync(join(folder, name), 'x');
  }

  await scheduler.runIfDue(new Date('2026-02-01T10:00:00Z'));
  assert.deepEqual(readdirSync(folder).sort(), ['archive-2026-01-26.db', 'archive-2026-02-01.db', 'notes.txt']);

  writeFileSync(join(folder, 'archive-2026-01-20.db'), 'x');
  assert.equal(await scheduler.runIfDue(new Date('2026-02-01T11:00:00Z')), false);
  assert.ok(!readdirSync(folder).includes('archive-2026-01-20.db'), 'also deleted when today already has a backup');
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

test('GIF embeds: Tenor/Klipy GIFs are read from the message like Discord shows them', () => {
  const message = {
    embeds: [
      { data: { type: 'gifv' }, url: 'https://tenor.com/view/x', video: { proxyURL: 'https://images-ext-1.discordapp.net/x.mp4', width: 200, height: 100 } },
      { data: { type: 'image' }, url: 'https://example.com/a.png', thumbnail: { proxyURL: 'https://images-ext-2.discordapp.net/a.png' } },
      { data: { type: 'rich' }, url: 'https://example.com' },
    ],
  };
  assert.deepEqual(MessageArchiver.mediaEmbeds(message).map((embed) => embed.kind), ['gifv', 'image']);
});
