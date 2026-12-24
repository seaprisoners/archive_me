import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';

const newKey = () => randomBytes(32).toString('base64');

function setUp() {
  const db = new ArchiveDatabase(':memory:', new Encryptor(newKey()));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({
    id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'oops', createdAt: 1,
    attachments: [{ id: 'a1', filename: 'f', url: 'u' }],
  });
  return db;
}

const enableLog = (db) =>
  db.updateGuildSettings('g1', { archiveText: true, archiveAttachments: true, archiveStickers: true, logDeleted: true });

test('the deleted-message log is off by default', () => {
  const db = setUp();
  db.deleteMessage('m1', { keepForModerators: true });
  assert.equal(db.getDeletedMessages('g1', 10).length, 0);
});

test('when on, messages deleted on Discord are kept (encrypted) for moderators', () => {
  const db = setUp();
  enableLog(db);
  db.deleteMessage('m1', { keepForModerators: true });
  const [entry] = db.getDeletedMessages('g1', 10);
  assert.equal(entry.content, 'oops');
  assert.equal(entry.attachmentCount, 1);
  assert.equal(db.getMessages('c1').length, 0);
});

test('messages people delete themselves on the website are never logged', () => {
  const db = setUp();
  enableLog(db);
  db.deleteMessage('m1');
  assert.equal(db.getDeletedMessages('g1', 10).length, 0);
});

test('/forget-me also removes the person from the deleted-message log', () => {
  const db = setUp();
  enableLog(db);
  db.deleteMessage('m1', { keepForModerators: true });
  db.forgetUser('u1');
  assert.equal(db.getDeletedMessages('g1', 10).length, 0);
});

test('log entries older than the retention period are purged', () => {
  const db = setUp();
  enableLog(db);
  db.deleteMessage('m1', { keepForModerators: true });
  db.deleteOldDeletedMessages(-1);
  assert.equal(db.getDeletedMessages('g1', 10).length, 0);
});

test('migrations upgrade an old database exactly once and keep its data', () => {
  const path = `${tmpdir()}/archive-migration-${Date.now()}.db`;
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE guilds (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon_hash TEXT,
    archive_text INTEGER NOT NULL DEFAULT 1, archive_attachments INTEGER NOT NULL DEFAULT 1,
    archive_stickers INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL)`);
  old.exec("INSERT INTO guilds (id, name, added_at) VALUES ('g1', 'Old Server', 1)");
  old.close();

  const key = newKey();
  const upgraded = new ArchiveDatabase(path, new Encryptor(key));
  assert.equal(upgraded.schemaVersion, 7);
  assert.equal(upgraded.getGuild('g1').name, 'Old Server');
  assert.equal(upgraded.getGuildSettings('g1').logDeleted, false);
  upgraded.close();

  const reopened = new ArchiveDatabase(path, new Encryptor(key));
  assert.equal(reopened.schemaVersion, 7);
  reopened.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(path + suffix, { force: true });
  }
});

test('the audit log refuses edits and deletes, even with direct database access', () => {
  const path = `${tmpdir()}/archive-audit-${Date.now()}.db`;
  const db = new ArchiveDatabase(path, new Encryptor(newKey()));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.addAuditEntry({ guildId: 'g1', actorId: 'u1', action: 'message_deleted', reason: 'test' });
  db.close();

  const raw = new DatabaseSync(path);
  assert.throws(() => raw.exec("UPDATE audit_log SET actor_id = 'someone-else'"), /append-only/);
  assert.throws(() => raw.exec('DELETE FROM audit_log'), /append-only/);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n, 1);
  raw.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(path + suffix, { force: true });
  }
});

test('a rogue Discord purge (bulk delete) goes to the recycle bin instead of vanishing', () => {
  const db = setUp();
  db.moveToRecycleBin(['m1'], { guildId: 'g1', reason: 'Bulk deleted on Discord', action: 'discord_bulk_delete' });
  assert.equal(db.getMessages('c1').length, 0);
  assert.equal(db.getRecycleBin('g1', 10).length, 1);
  assert.equal(db.getAuditLog('g1', 10)[0].itemCount, 1);
});

test('the recycle bin only accepts messages from the same server', () => {
  const db = setUp();
  db.saveGuild({ id: 'g2', name: 'Other' });
  assert.equal(db.moveToRecycleBin(['m1'], { guildId: 'g2', actorId: 'u9', action: 'message_deleted' }), 0);
  assert.equal(db.getMessages('c1').length, 1);
});

test('/forget-me still removes your messages from the recycle bin', () => {
  const db = setUp();
  db.moveToRecycleBin(['m1'], { guildId: 'g1', actorId: 'admin', action: 'message_deleted' });
  db.forgetUser('u1');
  assert.equal(db.getRecycleBin('g1', 10).length, 0);
});

test('GIF embeds are saved encrypted and replaced when the message is edited', () => {
  const db = setUp();
  db.saveMessage({
    id: 'm2', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'https://tenor.com/view/cat-123', createdAt: 2,
    embeds: [{ kind: 'gifv', url: 'https://images-ext-1.discordapp.net/cat.mp4', sourceUrl: 'https://tenor.com/view/cat-123' }],
  });
  assert.equal(db.getMessage('m2').embeds[0].kind, 'gifv');
  db.editMessage('m2', 'https://tenor.com/view/cat-123', null, [], []);
  assert.equal(db.getMessage('m2').embeds.length, 0);
});
