import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';

let db;

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: '1', name: 'Test Server' });
  db.saveChannel({ id: '10', guildId: '1', name: 'general', type: 0 });
  db.saveUser({ id: '100', username: 'alice' });
});

afterEach(() => db.close());

const message = (overrides = {}) => ({
  id: '1000', channelId: '10', guildId: '1', authorId: '100', content: 'hi', createdAt: 1, ...overrides,
});

test('saves and reads back a message with its attachment and sticker', () => {
  db.saveMessage(message({
    attachments: [{ id: 'a1', filename: 'cat.png', url: 'https://cdn.discordapp.com/x/cat.png', contentType: 'image/png', size: 5 }],
    stickers: [{ id: 's1', name: 'wave', format: 1 }],
  }));
  const [saved] = db.getMessages('10');
  assert.equal(saved.content, 'hi');
  assert.equal(saved.author.username, 'alice');
  assert.equal(saved.attachments[0].filename, 'cat.png');
  assert.equal(saved.stickers[0].name, 'wave');
});

test('message content is encrypted on disk, not readable plain text', () => {
  const path = `${tmpdir()}/archive-test-${Date.now()}.db`;
  const encryptor = new Encryptor(randomBytes(32).toString('base64'));
  const fileDb = new ArchiveDatabase(path, encryptor);
  fileDb.saveGuild({ id: '1', name: 'S' });
  fileDb.saveChannel({ id: '10', guildId: '1', name: 'general', type: 0 });
  fileDb.saveMessage(message({ content: 'top secret' }));
  fileDb.close();

  const raw = new DatabaseSync(path);
  const row = raw.prepare('SELECT content FROM messages').get();
  raw.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(path + suffix, { force: true });
  }
  assert.ok(!row.content.includes('top secret'));
});

test('SQL injection in message content is stored as harmless text', () => {
  const evil = "'); DROP TABLE messages; --";
  db.saveMessage(message({ content: evil }));
  assert.equal(db.getMessages('10')[0].content, evil);
});

test('SQL injection in an ID does not leak other rows', () => {
  db.saveMessage(message());
  assert.equal(db.getMessages("10' OR '1'='1").length, 0);
  assert.equal(db.getMessages('10 OR 1=1').length, 0);
});

test('page size is clamped so nobody can dump the whole table at once', () => {
  for (let i = 0; i < 120; i++) {
    db.saveMessage(message({ id: String(2000 + i), createdAt: i }));
  }
  assert.equal(db.getMessages('10', { limit: 999999 }).length, 100);
  assert.equal(db.getMessages('10', { limit: -5 }).length, 1);
  assert.equal(db.getMessages('10', { limit: 'abc' }).length, 50);
});

test('a message deleted on Discord is no longer shown', () => {
  db.saveMessage(message({ attachments: [{ id: 'a1', filename: 'f', url: 'u' }] }));
  db.moveDeletedOnDiscord('1000');
  assert.equal(db.getMessages('10').length, 0);
});

test('editing a message updates the text and marks it edited', () => {
  db.saveMessage(message());
  db.editMessage('1000', 'hi (edited)', 5);
  const [edited] = db.getMessages('10');
  assert.equal(edited.content, 'hi (edited)');
  assert.equal(edited.editedAt, 5);
});

test('"forget me" deletes everything about one user only', () => {
  db.saveUser({ id: '200', username: 'bob' });
  db.saveMessage(message());
  db.saveMessage(message({ id: '1001', authorId: '200', content: 'bob here' }));
  db.recordMemberEvent('1', '100', 'join');

  db.forgetUser('100');
  const remaining = db.getMessages('10');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].author.username, 'bob');
  assert.equal(db.isOptedOut('100'), true);
  assert.equal(db.isOptedOut('200'), false);
});

test('editing re-counts emojis, and editing an unknown message does nothing', () => {
  db.saveMessage(message({ emojis: [{ key: '😀', count: 2 }] }));
  db.editMessage('1000', 'no emoji now', 5, []);
  db.editMessage('does-not-exist', 'x', 5, [{ key: '😀' }]);
  assert.equal(db.getMessages('10')[0].content, 'no emoji now');
});

test('a channel deleted on Discord (a nuke) KEEPS its archive, marked as deleted', () => {
  db.saveMessage(message());
  assert.equal(db.markChannelDeleted('10'), true);
  assert.equal(db.markChannelDeleted('10'), false, 'only counts the first time');
  assert.equal(db.getMessages('10').length, 1);
  assert.ok(db.getChannels('1')[0].deletedAt > 0);
});

test('a deleted channel can be kept or erased, a channel that still exists cannot', () => {
  db.saveMessage(message());
  db.keepDeletedChannel('10');
  assert.equal(db.getChannels('1')[0].keptAt, null);
  assert.equal(db.eraseDeletedChannel('10'), false);
  assert.equal(db.getMessages('10').length, 1);

  db.markChannelDeleted('10');
  db.keepDeletedChannel('10');
  assert.ok(db.getChannels('1')[0].keptAt > 0);
  assert.equal(db.eraseDeletedChannel('10'), true);
  assert.equal(db.getChannel('10'), null);
  assert.equal(db.getMessages('10').length, 0);
});

test('a nuke that starts with the category does not mess up the layout, whatever comes first', () => {
  const channel = (id, parentId) => ({ id: id, guildId: '1', name: id, type: 0, parentId: parentId });
  const parentOf = (id) => {
    for (const stored of db.getChannels('1')) {
      if (stored.id === id) {
        return stored.parentId;
      }
    }
    return undefined;
  };
  db.saveChannel({ id: '90', guildId: '1', name: 'Hangout', type: 4 });
  for (const id of ['91', '92', '93']) {
    db.saveChannel(channel(id, '90'));
  }

  db.saveChannel(channel('91', null));
  db.markChannelDeleted('90');
  db.saveChannel(channel('92', null));
  db.saveChannel(channel('93', null));
  db.saveChannel(channel('93', null));
  assert.equal(parentOf('91'), null, 'still exists on Discord, so it looks like on Discord');

  for (const id of ['91', '92', '93']) {
    db.markChannelDeleted(id);
    assert.equal(parentOf(id), '90');
  }
});

test('a channel that was moved out of a category that still exists stays outside', () => {
  db.saveChannel({ id: '90', guildId: '1', name: 'Hangout', type: 4 });
  db.saveChannel({ id: '91', guildId: '1', name: 'a', type: 0, parentId: '90' });
  db.saveChannel({ id: '91', guildId: '1', name: 'a', type: 0, parentId: null });
  db.markChannelDeleted('91');
  for (const stored of db.getChannels('1')) {
    assert.equal(stored.parentId, null);
  }
});

test('a kicked bot keeps the archive during the grace period, then it is purged', () => {
  db.saveMessage(message());
  assert.equal(db.markGuildRemoved('1'), true);
  db.deleteGuildsRemovedBefore(60 * 1000);
  assert.equal(db.getMessages('10').length, 1, 'still there during the grace period');

  db.deleteGuildsRemovedBefore(-1);
  assert.equal(db.getMessages('10').length, 0);
  assert.equal(db.getChannels('1').length, 0);
});

test('a kept archive survives the grace period, and a new invite starts from the beginning', () => {
  assert.equal(db.keepRemovedGuild('1'), false, 'only servers that are gone can be kept');
  db.markGuildRemoved('1');
  assert.equal(db.keepRemovedGuild('1'), true);
  db.deleteGuildsRemovedBefore(-1);
  assert.ok(db.getGuild('1').keptAt);

  db.saveGuild({ id: '1', name: 'Test Server' });
  assert.equal(db.getGuild('1').keptAt, null);
  db.markGuildRemoved('1');
  db.deleteGuildsRemovedBefore(-1);
  assert.equal(db.getGuild('1'), null);
});

test('re-inviting the bot cancels the purge', () => {
  db.markGuildRemoved('1');
  db.saveGuild({ id: '1', name: 'Test Server' });
  db.deleteGuildsRemovedBefore(-1);
  assert.equal(db.getGuild('1').removedAt, null);
});

test('guild settings round-trip and unknown member event kinds are refused', () => {
  db.updateGuildSettings('1', { archiveText: true, archiveAttachments: false, archiveStickers: true });
  assert.deepEqual(db.getGuildSettings('1'), { archiveText: true, archiveAttachments: false, archiveStickers: true });
  assert.throws(() => db.recordMemberEvent('1', '100', "join'); DROP TABLE guilds; --"));
});
