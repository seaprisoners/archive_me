import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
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

test('a message deleted on Discord leaves the archive but is kept under deleted messages', () => {
  const db = setUp();
  assert.equal(db.moveDeletedOnDiscord('m1'), true);
  assert.equal(db.moveDeletedOnDiscord('unknown'), false);
  assert.equal(db.getMessage('m1'), null);
  const entry = db.getDeletedMessages('g1', 10)[0];
  assert.equal(entry.content, 'oops');
  assert.equal(entry.deletedBy, null);
  assert.equal(entry.deleterChecked, false);
});

test('who deleted a message is saved once and never replaced', () => {
  const db = setUp();
  db.moveDeletedOnDiscord('m1');
  db.setDeleter(['m1'], 'mod', true);
  db.moveDeletedOnDiscord('m1');
  db.setDeleter(['m1'], 'someone-else', true);
  const entry = db.getDeletedMessages('g1', 10)[0];
  assert.equal(entry.deletedBy, 'mod');
  assert.equal(entry.deleterChecked, true);
});

test('deleted messages can be read page by page, also when many messages were deleted at the same moment', () => {
  const db = setUp();
  const ids = [];
  for (let i = 10; i < 35; i++) {
    ids.push(`x${i}`);
    db.saveMessage({ id: `x${i}`, channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'x', createdAt: i });
  }
  db.moveToDeleted(['m1'], { guildId: 'g1', at: 5 });
  db.moveToDeleted(ids, { guildId: 'g1', at: 9 });

  const seen = [];
  let page = db.getDeletedMessages('g1', 10);
  while (page.length > 0) {
    for (const entry of page) {
      seen.push(entry.id);
    }
    page = db.getDeletedMessages('g1', 10, page[page.length - 1].id);
  }
  assert.equal(seen.length, 26);
  assert.equal(new Set(seen).size, 26);
  assert.equal(seen[25], 'm1', 'the oldest comes last');
});

test('an erased message is gone from the database files right away', () => {
  const path = `${tmpdir()}/archive-erase-${Date.now()}.db`;
  const db = new ArchiveDatabase(path, new Encryptor(newKey()));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'oops', createdAt: 1 });
  db.moveDeletedOnDiscord('m1');
  const reader = new DatabaseSync(path);
  const stored = reader.prepare('SELECT content FROM messages').get().content;
  reader.close();

  assert.equal(db.eraseDeletedMessage('m1', 'g1'), true);
  for (const suffix of ['', '-wal']) {
    if (existsSync(path + suffix)) {
      assert.equal(readFileSync(path + suffix).includes(stored), false, `still in the file "${suffix}"`);
    }
  }

  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(path + suffix, { force: true });
  }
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
  assert.equal(upgraded.schemaVersion, 13);
  assert.equal(upgraded.getGuild('g1').name, 'Old Server');
  assert.equal(upgraded.getGuildSettings('g1').archiveText, true);
  upgraded.close();

  const reopened = new ArchiveDatabase(path, new Encryptor(key));
  assert.equal(reopened.schemaVersion, 13);
  reopened.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(path + suffix, { force: true });
  }
});

test('a rogue Discord purge (bulk delete) goes to deleted messages instead of vanishing', () => {
  const db = setUp();
  db.moveToDeleted(['m1'], { guildId: 'g1', reason: 'Bulk deleted on Discord' });
  assert.equal(db.getMessages('c1').length, 0);
  assert.equal(db.getDeletedMessages('g1', 10).length, 1);
});

test('deleted messages only accepts messages from the same server', () => {
  const db = setUp();
  db.saveGuild({ id: 'g2', name: 'Other' });
  assert.equal(db.moveToDeleted(['m1'], { guildId: 'g2', actorId: 'u9' }), 0);
  assert.equal(db.getMessages('c1').length, 1);
});

test('/forget-me still removes your messages from deleted messages', () => {
  const db = setUp();
  db.moveToDeleted(['m1'], { guildId: 'g1', actorId: 'admin' });
  db.forgetUser('u1');
  assert.equal(db.getDeletedMessages('g1', 10).length, 0);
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
