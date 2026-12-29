import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { PinArchiver } from '../src/bot/PinArchiver.js';

let db;
let pins;

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  for (const id of ['c1', 'c2']) {
    db.saveChannel({ id: id, guildId: 'g1', name: id, type: 0 });
    db.setChannelArchived(id, true);
  }
  db.saveUser({ id: 'u1', username: 'alice' });
  for (let i = 1; i <= 120; i++) {
    db.saveMessage({ id: `m${i}`, channelId: 'c1', guildId: 'g1', authorId: 'u1', content: `message ${i}`, createdAt: i });
  }
  db.saveMessage({ id: 'other', channelId: 'c2', guildId: 'g1', authorId: 'u1', content: 'other channel', createdAt: 1 });
  pins = new PinArchiver(db);
});

afterEach(() => {
  db.close();
});

function fakeChannel(pinnedIds) {
  const channel = { id: 'c1', pinnedIds: pinnedIds, calls: 0, messages: {} };
  channel.messages.fetchPins = async (options) => {
    channel.calls = channel.calls + 1;
    const items = [];
    for (let i = 0; i < channel.pinnedIds.length; i++) {
      const pinnedTimestamp = 100000 - i;
      if (options.before === undefined || pinnedTimestamp < options.before) {
        items.push({ pinnedTimestamp: pinnedTimestamp, message: { id: channel.pinnedIds[i] } });
      }
    }
    return { items: items.slice(0, options.limit), hasMore: items.length > options.limit };
  };
  return channel;
}

function summary() {
  const result = [];
  for (const pin of db.getPins('c1', 250)) {
    result.push([pin.id, pin.unpinnedAt === null]);
  }
  return result;
}

test('pins: saved newest first, and an unpinned message stays but is marked', async () => {
  const channel = fakeChannel(['m3', 'm1']);
  await pins.sync(channel);
  assert.deepEqual(summary(), [['m3', true], ['m1', true]]);

  channel.pinnedIds = ['m1'];
  await pins.sync(channel);
  assert.deepEqual(summary(), [['m1', true], ['m3', false]]);

  channel.pinnedIds = ['m3', 'm1'];
  await pins.sync(channel);
  assert.deepEqual(summary(), [['m3', true], ['m1', true]], 'pinned again, so the mark is gone');
});

test('pins: the first time something was unpinned is remembered', () => {
  db.savePins('c1', [{ messageId: 'm1', pinnedAt: 5 }]);
  db.savePins('c1', [], 10);
  db.savePins('c1', [], 20);
  assert.equal(db.getPins('c1', 10)[0].unpinnedAt, 10);
});

test('pins: more than one page of pins is loaded', async () => {
  const ids = [];
  for (let i = 1; i <= 120; i++) {
    ids.push(`m${i}`);
  }
  const channel = fakeChannel(ids);
  await pins.sync(channel);
  assert.equal(summary().length, 120);
  assert.equal(channel.calls, 3);
});

test('pins: when Discord cannot be reached, nothing is marked as unpinned', async () => {
  const channel = fakeChannel(['m1']);
  await pins.sync(channel);
  channel.messages.fetchPins = async () => {
    throw new Error('Unknown Channel');
  };
  await assert.rejects(pins.sync(channel));
  assert.deepEqual(summary(), [['m1', true]]);

  await pins.sync(fakeChannel(['m2', 'm1']));
  assert.equal(summary().length, 2, 'and it works again afterwards');
});

test('pins: a change that arrives while loading is not lost', async () => {
  const channel = fakeChannel(['m1']);
  const normalFetch = channel.messages.fetchPins;
  channel.messages.fetchPins = async (options) => {
    const page = await normalFetch(options);
    if (channel.calls === 1) {
      channel.pinnedIds = ['m2'];
      await pins.sync(channel);
    }
    return page;
  };
  await pins.sync(channel);
  assert.deepEqual(summary(), [['m2', true], ['m1', false]]);
});

test('pins: messages that are not in the archive or in another channel are ignored', async () => {
  await pins.sync(fakeChannel(['erased', 'other', 'm1']));
  assert.deepEqual(summary(), [['m1', true]]);
  assert.equal(db.getMessage('erased'), null, 'an erased message never comes back through its pin');
  assert.equal(db.getPins('c2', 10).length, 0);
});

test('pins: channels that are not archived are never asked for', async () => {
  db.setChannelArchived('c1', false);
  const channel = fakeChannel(['m1']);
  await pins.sync(channel);
  assert.equal(channel.calls, 0);
});

test('pins: deleted messages are hidden, erased and forgotten ones are gone, and a deleted channel keeps its pins', () => {
  db.savePins('c1', [{ messageId: 'm1', pinnedAt: 1 }, { messageId: 'm2', pinnedAt: 2 }, { messageId: 'm3', pinnedAt: 3 }]);
  db.moveToDeleted(['m1'], { guildId: 'g1', actorId: null, reason: null });
  db.moveToDeleted(['m2'], { guildId: 'g1', actorId: null, reason: null });
  db.eraseDeletedMessage('m2', 'g1');
  db.markChannelDeleted('c1');
  assert.deepEqual(summary(), [['m3', true]]);

  db.forgetUser('u1');
  assert.deepEqual(summary(), []);
});
