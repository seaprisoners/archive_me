import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Collection } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { AnalyticsReport, accountCreatedYear } from '../src/web/AnalyticsReport.js';
import { MessageArchiver } from '../src/bot/MessageArchiver.js';

const GENERAL = 'c1';
const SECRET = 'c2';
let db;

const at = (iso) => Date.parse(iso);

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: GENERAL, guildId: 'g1', name: 'general', type: 0 });
  db.saveChannel({ id: SECRET, guildId: 'g1', name: 'admins', type: 0 });
  db.saveUser({ id: '100000000000000001', username: 'alice', displayName: 'Alice' });

  const save = (id, channelId, authorId, createdAt, extra = {}) =>
    db.saveMessage({ id, channelId, guildId: 'g1', authorId, content: 'x', createdAt: at(createdAt), ...extra });
  save('m1', GENERAL, '100000000000000001', '2026-01-05T10:15:00Z', { emojis: [{ key: '😀', count: 2 }] });
  save('m2', GENERAL, '100000000000000001', '2026-01-05T10:45:00Z', { attachments: [{ id: 'a1', filename: 'f', url: 'u' }] });
  save('m3', GENERAL, '400000000000000002', '2026-03-07T22:00:00Z', {
    stickers: [{ id: 's1', name: 'wave', format: 1 }],
    reactions: [{ key: '👍', name: '👍', count: 3 }],
  });
  save('m4', SECRET, '400000000000000002', '2026-03-07T23:00:00Z', { emojis: [{ key: '🔒', count: 9 }] });
  save('m5', GENERAL, '100000000000000001', '2026-03-08T09:00:00Z');
  db.moveToRecycleBin(['m5'], { guildId: 'g1', actorId: 'admin', action: 'message_deleted' });
});

afterEach(() => db.close());

function channelName(id) {
  if (id === GENERAL) {
    return 'general';
  }
  return 'admins';
}

function report(channels, offset) {
  let shift = 0;
  if (offset !== undefined) {
    shift = offset;
  }
  const list = [];
  for (const id of channels) {
    list.push({ id: id, name: channelName(id) });
  }
  return new AnalyticsReport(db).build('g1', list, shift);
}

test('counts only the channels you can see, and never recycle-bin messages', () => {
  const visibleToMember = report([GENERAL]);
  assert.equal(visibleToMember.totalMessages, 3, 'm4 is in a hidden channel, m5 is in the recycle bin');
  assert.equal(visibleToMember.topEmojis.some((emoji) => emoji.key === '🔒'), false, 'no emoji from the hidden channel leaks');
  assert.equal(report([GENERAL, SECRET]).totalMessages, 4);
  assert.equal(report([]).totalMessages, 0);
});

test('message leaderboard, emoji, sticker and reaction leaderboards', () => {
  const data = report([GENERAL]);
  assert.equal(data.topAuthors[0].name, 'Alice');
  assert.equal(data.topAuthors[0].count, 2);
  assert.equal(data.topAuthors[1].name, 'Deleted User');
  assert.deepEqual(data.topEmojis.map((emoji) => [emoji.key, emoji.count]), [['😀', 2]]);
  assert.deepEqual(data.topStickers.map((sticker) => [sticker.name, sticker.count]), [['wave', 1]]);
  assert.deepEqual(data.topReactions.map((reaction) => [reaction.key, reaction.count]), [['👍', 3]]);
});

test('message types: media wins over emoji, emoji over plain text', () => {
  assert.deepEqual(report([GENERAL]).messageTypes, { text: 0, media: 1, emoji: 2 });
});

test('hours and weekdays follow the viewer\'s time zone', () => {
  const utc = report([GENERAL]);
  assert.equal(utc.byHour[10], 2);
  assert.equal(utc.byHour.length, 24);
  assert.equal(utc.byWeekday[6], 1, '2026-03-07 is a Saturday');

  const berlin = report([GENERAL], -60);
  assert.equal(berlin.byHour[11], 2, 'UTC+1 shifts 10:xx to 11:xx');
  assert.equal(berlin.byHour[23], 1);

  const tokyo = report([GENERAL], -540);
  assert.equal(tokyo.byWeekday[0], 1, 'in Tokyo, Saturday 22:00 UTC is already Sunday');
});

test('messages over time fills in empty months', () => {
  assert.deepEqual(report([GENERAL]).byMonth, [
    { month: '2026-01', count: 2 },
    { month: '2026-02', count: 0 },
    { month: '2026-03', count: 1 },
  ]);
  assert.deepEqual(report([]).byMonth, []);
});

test('most active channels and account years', () => {
  const data = report([GENERAL, SECRET]);
  assert.deepEqual(data.topChannels.map((channel) => [channel.name, channel.count]), [['general', 3], ['admins', 1]]);
  assert.equal(data.accountYears.byYear.length > 0, true);
  assert.equal(report([]).accountYears.average, null);
});

test('account year comes from the Discord ID itself', () => {
  assert.equal(accountCreatedYear('80351110224678912'), 2015);
  assert.equal(accountCreatedYear('1180000000000000000'), 2023);
  assert.equal(accountCreatedYear('not-an-id'), null);
});

test('joins and leaves this week, month and year', () => {
  const day = 24 * 60 * 60 * 1000;
  db.recordMemberEvent('g1', 'u1', 'join', Date.now() - day);
  db.recordMemberEvent('g1', 'u2', 'join', Date.now() - 20 * day);
  db.recordMemberEvent('g1', 'u3', 'leave', Date.now() - 200 * day);
  db.recordMemberEvent('g1', 'u4', 'join', Date.now() - 400 * day);
  const { members } = report([GENERAL]);
  assert.deepEqual(members.week, { joined: 1, left: 0 });
  assert.deepEqual(members.month, { joined: 2, left: 0 });
  assert.deepEqual(members.year, { joined: 2, left: 1 });
});

test('reactions: counts are updated, removed at zero, cleared, and ignored for unknown messages', () => {
  db.setReactionCount('m1', { key: '🔥', count: 2 });
  db.setReactionCount('m1', { key: '🔥', count: 5 });
  db.setReactionCount('unknown-message', { key: '🔥', count: 1 });
  assert.deepEqual(report([GENERAL]).topReactions.map((r) => [r.key, r.count]), [['🔥', 5], ['👍', 3]]);

  db.setReactionCount('m1', { key: '🔥', count: 0 });
  db.clearReactions('m3');
  assert.deepEqual(report([GENERAL]).topReactions, []);
});

test('reactions: the bot reads emoji details, and a vanished partial reaction counts as zero', async () => {
  assert.deepEqual(
    MessageArchiver.reactionInfo({ emoji: { id: '123456789012345678', name: 'pepe', animated: true }, count: 4 }),
    { key: '123456789012345678', name: 'pepe', isCustom: true, animated: true, count: 4 },
  );
  assert.deepEqual(MessageArchiver.reactionInfo({ emoji: { id: null, name: '😀' }, count: null }).count, 0);

  const archiver = new MessageArchiver(db);
  db.setReactionCount('m1', { key: '🔥', count: 2 });
  await archiver.updateReaction({ partial: true, emoji: { id: null, name: '🔥' }, message: { id: 'm1' }, fetch: async () => { throw new Error('gone'); } });
  await archiver.updateReaction({ partial: true, emoji: { id: null, name: '😎' }, message: { id: 'm1' }, fetch: async () => ({ emoji: { id: null, name: '😎' }, count: 7, message: { id: 'm1' } }) });
  assert.deepEqual(report([GENERAL]).topReactions.map((r) => [r.key, r.count]), [['😎', 7], ['👍', 3]]);
});

test('reactions: saved together with a new message', () => {
  db.setChannelArchived(GENERAL, true);
  const archiver = new MessageArchiver(db);
  archiver.save({
    id: 'm9', guildId: 'g1', channelId: GENERAL, content: 'hi', createdTimestamp: at('2026-03-09T10:00:00Z'), editedTimestamp: null,
    author: { id: 'u9', username: 'u', globalName: null, avatar: null },
    attachments: new Collection(), stickers: new Collection(), embeds: [],
    reactions: { cache: new Collection([['❤️', { emoji: { id: null, name: '❤️' }, count: 2 }]]) },
    inGuild: () => true,
  });
  assert.ok(report([GENERAL]).topReactions.some((r) => r.key === '❤️' && r.count === 2));
});

test('busiest day ever: the day with the most messages, in the viewer\'s time zone', () => {
  assert.deepEqual(report([GENERAL]).busiestDay, { date: '2026-01-05', count: 2 });
  assert.deepEqual(report([GENERAL, SECRET]).busiestDay, { date: '2026-03-07', count: 2 }, 'a tie goes to the most recent day');
  assert.deepEqual(report([GENERAL, SECRET], -540).busiestDay, { date: '2026-03-08', count: 2 }, 'in Tokyo those evening messages fall on the next day');
  assert.equal(report([]).busiestDay, null);
});
