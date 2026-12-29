import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Collection } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { MessageArchiver } from '../src/bot/MessageArchiver.js';
import { HistoryImporter } from '../src/bot/HistoryImporter.js';

let db;
let importer;
let pinSyncs;

beforeEach(() => {
  pinSyncs = [];
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.setChannelArchived('c1', true);
  importer = new HistoryImporter(db, new MessageArchiver(db), { sync: async (channel) => pinSyncs.push(channel.id) });
});

afterEach(() => db.close());

const fakeMessage = (n, authorId = 'u1') => ({
  id: String(1000 + n),
  guildId: 'g1',
  channelId: 'c1',
  content: `message ${n}`,
  createdTimestamp: n,
  editedTimestamp: null,
  author: { id: authorId, username: `user-${authorId}`, globalName: null, avatar: null },
  attachments: new Collection(),
  stickers: new Collection(),
  embeds: [],
  inGuild: () => true,
});

function fakeChannel(messages) {
  const channel = {
    id: 'c1',
    messages: messages.map((m) => m),
    fetchCalls: 0,
    onFetch: null,
  };
  channel.messages.fetch = async ({ limit, before, after }) => {
    channel.fetchCalls = channel.fetchCalls + 1;
    if (channel.onFetch) {
      channel.onFetch(channel.fetchCalls);
    }
    const sorted = channel.messages.slice();
    sorted.sort((a, b) => Number(a.id) - Number(b.id));
    let page;
    if (after) {
      page = sorted.filter((m) => BigInt(m.id) > BigInt(after)).slice(0, limit);
    } else if (before) {
      page = sorted.filter((m) => BigInt(m.id) < BigInt(before)).slice(-limit);
    } else {
      page = sorted.slice(-limit);
    }
    return new Collection(page.reverse().map((m) => [m.id, m]));
  };
  return channel;
}

function savedCount() {
  let total = 0;
  let before = Number.MAX_SAFE_INTEGER;
  for (;;) {
    const page = db.getMessages('c1', { before, limit: 100 });
    if (page.length === 0) {
      return total;
    }
    total = total + page.length;
    before = page[page.length - 1].createdAt;
  }
}

test('imports the entire history across many pages', async () => {
  const channel = fakeChannel(Array.from({ length: 250 }, (_, i) => fakeMessage(i)));
  await importer.enqueue(channel);

  assert.equal(savedCount(), 250);
  assert.equal(db.getHistoryState('c1').complete, true);
  assert.equal(channel.fetchCalls, 3);
  assert.deepEqual(pinSyncs, ['c1'], 'the pins are loaded after the messages');
});

test('an interrupted import resumes where it stopped instead of starting over', async () => {
  const channel = fakeChannel(Array.from({ length: 250 }, (_, i) => fakeMessage(i)));
  channel.onFetch = (call) => {
    if (call === 2) {
      throw new Error('network down');
    }
  };
  await importer.enqueue(channel);
  assert.equal(db.getHistoryState('c1').complete, false);
  assert.equal(savedCount(), 100);

  channel.onFetch = null;
  channel.fetchCalls = 0;
  await importer.enqueue(channel);
  assert.equal(savedCount(), 250);
  assert.equal(db.getHistoryState('c1').complete, true);
});

test('stops importing when an admin removes the channel from the archive', async () => {
  const channel = fakeChannel(Array.from({ length: 250 }, (_, i) => fakeMessage(i)));
  channel.onFetch = (call) => {
    if (call === 1) {
      db.setChannelArchived('c1', false);
    }
  };
  await importer.enqueue(channel);
  assert.equal(channel.fetchCalls, 1);
  assert.equal(db.getHistoryState('c1').complete, false);
});

test('after a finished import, messages sent while the bot was offline are caught up', async () => {
  const channel = fakeChannel(Array.from({ length: 50 }, (_, i) => fakeMessage(i)));
  await importer.enqueue(channel);
  assert.equal(savedCount(), 50);

  for (let i = 0; i < 130; i++) {
    channel.messages.push(fakeMessage(50 + i));
  }
  await importer.enqueue(channel);
  assert.equal(savedCount(), 180);
});

test('people who used /forget-me are skipped during import too', async () => {
  db.forgetUser('u2');
  const channel = fakeChannel([fakeMessage(1, 'u1'), fakeMessage(2, 'u2'), fakeMessage(3, 'u1')]);
  await importer.enqueue(channel);
  assert.equal(savedCount(), 2);
});

test('the same channel queued twice is only imported once', async () => {
  const channel = fakeChannel(Array.from({ length: 10 }, (_, i) => fakeMessage(i)));
  const first = importer.enqueue(channel);
  const second = importer.enqueue(channel);
  await Promise.all([first, second]);
  assert.equal(channel.fetchCalls, 1);
});
