import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLogEvent } from 'discord.js';
import { DeleterLookup } from '../src/bot/DeleterLookup.js';

let lookup;
let entries;
let mayLook;
let fetches;
let guild;

beforeEach(() => {
  lookup = new DeleterLookup({ waitMs: 1 });
  entries = [];
  mayLook = true;
  fetches = 0;
  guild = {
    id: 'g1',
    members: { me: { permissions: { has: () => mayLook } } },
    fetchAuditLogs: async (options) => {
      fetches = fetches + 1;
      const found = new Map();
      for (const entry of entries) {
        if (entry.action === options.type) {
          found.set(entry.id, entry);
        }
      }
      return { entries: found };
    },
  };
});

function singleDelete(id, moderator, author, channelId, count) {
  return {
    id: id,
    action: AuditLogEvent.MessageDelete,
    executorId: moderator,
    executor: { id: moderator, username: moderator },
    targetId: author,
    extra: { channel: { id: channelId }, count: count },
    createdTimestamp: Date.now(),
  };
}

test('DeleterLookup: finds the moderator who deleted someone else\'s message', async () => {
  entries = [singleDelete('e1', 'mod', 'alice', 'c1', 1)];
  const answer = await lookup.findForMessage(guild, 'c1', 'alice');
  assert.equal(answer.checked, true);
  assert.equal(answer.userId, 'mod');
  assert.equal(answer.user.username, 'mod');
});

test('DeleterLookup: entries about another person or another channel do not count', async () => {
  entries = [singleDelete('e1', 'mod', 'bob', 'c1', 1), singleDelete('e2', 'mod', 'alice', 'c2', 1)];
  const answer = await lookup.findForMessage(guild, 'c1', 'alice');
  assert.deepEqual(answer, { checked: true, userId: null, user: null });
});

test('DeleterLookup: one entry is not used twice, but counts again when Discord raises its number', async () => {
  entries = [singleDelete('e1', 'mod', 'alice', 'c1', 1)];
  assert.equal((await lookup.findForMessage(guild, 'c1', 'alice')).userId, 'mod');
  assert.equal((await lookup.findForMessage(guild, 'c1', 'alice')).userId, null, 'alice deleted this one herself');
  entries[0].extra.count = 2;
  assert.equal((await lookup.findForMessage(guild, 'c1', 'alice')).userId, 'mod');
});

test('DeleterLookup: what happened before the bot started is not blamed on anyone', async () => {
  entries = [singleDelete('e1', 'mod', 'alice', 'c1', 3)];
  await lookup.remember(guild);
  assert.equal((await lookup.findForMessage(guild, 'c1', 'alice')).userId, null);
  entries[0].extra.count = 4;
  assert.equal((await lookup.findForMessage(guild, 'c1', 'alice')).userId, 'mod');
});

test('DeleterLookup: many deletes at once share a few requests to Discord', async () => {
  entries = [singleDelete('e1', 'mod', 'alice', 'c1', 20)];
  const questions = [];
  for (let i = 0; i < 20; i++) {
    questions.push(lookup.findForMessage(guild, 'c1', 'alice'));
  }
  for (const answer of await Promise.all(questions)) {
    assert.equal(answer.userId, 'mod');
  }
  assert.equal(fetches, 2);
});

test('DeleterLookup: finds who bulk deleted', async () => {
  const entry = singleDelete('e1', 'mod', 'c1', 'c1', 50);
  entry.action = AuditLogEvent.MessageBulkDelete;
  entry.extra = { count: 50 };
  entries = [entry];
  assert.equal((await lookup.findForBulkDelete(guild, 'c1')).userId, 'mod');
  assert.equal((await lookup.findForBulkDelete(guild, 'c1')).userId, null, 'the entry belongs to the first purge');
});

test('DeleterLookup: without the permission, or when Discord fails, it says that it could not check', async () => {
  mayLook = false;
  assert.equal((await lookup.findForMessage(guild, 'c1', 'alice')).checked, false);
  assert.equal(fetches, 0);
  assert.equal((await lookup.findForMessage(null, 'c1', 'alice')).checked, false);

  mayLook = true;
  guild.fetchAuditLogs = async () => {
    throw new Error('Discord is down');
  };
  const originalError = console.error;
  console.error = () => {};
  const answer = await lookup.findForMessage(guild, 'c1', 'alice');
  console.error = originalError;
  assert.equal(answer.checked, false);
});
