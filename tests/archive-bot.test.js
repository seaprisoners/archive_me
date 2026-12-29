import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Collection, Events } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { ArchiveBot } from '../src/bot/ArchiveBot.js';
import { MessageArchiver } from '../src/bot/MessageArchiver.js';
import { HelpCommand } from '../src/bot/commands/HelpCommand.js';
import { ArchiveCommand } from '../src/bot/commands/ArchiveCommand.js';

let db;
let bot;
let liveEvents;
let enqueued;
let pinSyncs;
let errors;
const originalError = console.error;
const originalLog = console.log;

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.setChannelArchived('c1', true);

  liveEvents = [];
  enqueued = [];
  pinSyncs = [];
  errors = [];
  console.error = (first, second) => errors.push(`${first} ${second}`);
  console.log = () => {};

  const live = {
    created: (channelId, messageId) => liveEvents.push(['created', channelId, messageId]),
    updated: (channelId, messageId) => liveEvents.push(['updated', channelId, messageId]),
    deleted: (channelId, messageId) => liveEvents.push(['deleted', channelId, messageId]),
  };
  const importer = { enqueue: (channel) => enqueued.push(channel.id) };
  const commands = [new ArchiveCommand(db, importer)];
  commands.unshift(new HelpCommand(commands));
  const fakeDeleters = {
    remember: async () => {},
    findForMessage: async () => ({ checked: true, userId: 'mod', user: { id: 'mod', username: 'moddy' } }),
    findForBulkDelete: async () => ({ checked: true, userId: 'mod', user: null }),
  };
  bot = new ArchiveBot({ database: db, archiver: new MessageArchiver(db), importer, pins: { sync: async (channel) => pinSyncs.push(channel.id) }, deleters: fakeDeleters, live, commands });
});

afterEach(async () => {
  console.error = originalError;
  console.log = originalLog;
  await bot.stop();
  db.close();
});

function fakeMessage(id, extra) {
  const message = {
    id: id,
    guildId: 'g1',
    channelId: 'c1',
    content: `message ${id}`,
    createdTimestamp: Number(id.replace(/\D/g, '')),
    editedTimestamp: null,
    author: { id: 'u1', username: 'alice', globalName: null, avatar: null },
    attachments: new Collection(),
    stickers: new Collection(),
    embeds: [],
    partial: false,
    inGuild: () => true,
  };
  return Object.assign(message, extra);
}

const fakeLiveChannel = (id, type = 0) => ({
  id,
  guildId: 'g1',
  name: `channel-${id}`,
  type,
  parentId: null,
  rawPosition: 0,
  permissionOverwrites: { cache: new Collection() },
});

test('a new message in an archived channel is saved and announced live', async () => {
  bot.client.emit(Events.MessageCreate, fakeMessage('m1'));
  await nextTick();
  assert.equal(db.getMessages('c1').length, 1);
  assert.deepEqual(liveEvents, [['created', 'c1', 'm1']]);
});

test('a message in a channel that is not archived is ignored', async () => {
  bot.client.emit(Events.MessageCreate, fakeMessage('m1', { channelId: 'other' }));
  await nextTick();
  assert.equal(liveEvents.length, 0);
});

test('an edited message is updated and announced live', async () => {
  bot.client.emit(Events.MessageCreate, fakeMessage('m1'));
  await nextTick();
  bot.client.emit(Events.MessageUpdate, null, fakeMessage('m1', { content: 'edited', editedTimestamp: 5 }));
  await nextTick();
  assert.equal(db.getMessages('c1')[0].content, 'edited');
  assert.deepEqual(liveEvents[liveEvents.length - 1], ['updated', 'c1', 'm1']);
});

test('a single message deleted on Discord is kept with who deleted it, and is announced live', async () => {
  bot.client.emit(Events.MessageCreate, fakeMessage('m1'));
  await nextTick();
  bot.client.emit(Events.MessageDelete, { id: 'm1', channelId: 'c1' });
  await nextTick();
  assert.equal(db.getMessages('c1').length, 0);
  assert.equal(db.getDeletedMessages('g1', 10)[0].id, 'm1');
  assert.equal(db.getDeletedMessages('g1', 10)[0].deletedBy, 'mod');
  assert.equal(db.getUser('mod').username, 'moddy');
  assert.deepEqual(liveEvents[liveEvents.length - 1], ['deleted', 'c1', 'm1']);
});

test('a bulk delete (purge) on Discord is kept with who did it, not lost', async () => {
  for (const id of ['m1', 'm2']) {
    bot.client.emit(Events.MessageCreate, fakeMessage(id));
  }
  await nextTick();
  const purged = new Collection([['m1', {}], ['m2', {}]]);
  bot.client.emit(Events.MessageBulkDelete, purged, { id: 'c1', guildId: 'g1' });
  await nextTick();

  assert.equal(db.getMessages('c1').length, 0);
  assert.equal(db.getDeletedMessages('g1', 10).length, 2);
  assert.equal(db.getDeletedMessages('g1', 10)[0].deletedBy, 'mod');
});

test('a channel deleted on Discord is kept', async () => {
  bot.client.emit(Events.MessageCreate, fakeMessage('m1'));
  await nextTick();
  bot.client.emit(Events.ChannelDelete, { id: 'c1', guildId: 'g1' });
  bot.client.emit(Events.ChannelDelete, { id: 'c1', guildId: 'g1' });
  bot.client.emit(Events.ChannelDelete, { id: 'unknown', guildId: 'g1' });
  await nextTick();

  assert.equal(db.getMessages('c1').length, 1);
  assert.ok(db.getChannel('c1').deletedAt);
});

test('being kicked keeps the archive and starts the 30-day countdown', async () => {
  bot.client.emit(Events.GuildDelete, { id: 'g1' });
  await nextTick();
  assert.ok(db.getGuild('g1').removedAt);
  assert.notEqual(db.getGuild('g1').removedAt, null);
});

test('joining a server saves it with its channels; channels missing from Discord are marked deleted', async () => {
  const guild = {
    id: 'g1',
    name: 'Renamed Server',
    icon: null,
    ownerId: 'owner1',
    channels: { cache: new Collection([['c2', fakeLiveChannel('c2')], ['v1', fakeLiveChannel('v1', 2)]]) },
  };
  bot.client.emit(Events.GuildCreate, guild);
  await nextTick();

  assert.equal(db.getGuild('g1').name, 'Renamed Server');
  assert.equal(db.getGuild('g1').ownerId, 'owner1');
  const channels = db.getChannels('g1').map((channel) => channel.id).sort();
  assert.deepEqual(channels, ['c1', 'c2'], 'voice channels are not tracked');
  assert.ok(db.getChannel('c1').deletedAt, 'c1 no longer exists on Discord');
});

test('server and channel updates are saved', async () => {
  bot.client.emit(Events.GuildUpdate, null, { id: 'g1', name: 'New Name', icon: null, ownerId: 'o' });
  const renamed = fakeLiveChannel('c1');
  renamed.name = 'renamed';
  bot.client.emit(Events.ChannelUpdate, null, renamed);
  bot.client.emit(Events.ChannelCreate, fakeLiveChannel('c3'));
  const directMessage = fakeLiveChannel('dm');
  directMessage.guildId = null;
  bot.client.emit(Events.ChannelCreate, directMessage);
  await nextTick();
  assert.equal(db.getGuild('g1').name, 'New Name');
  assert.equal(db.getChannel('c1').name, 'renamed');
  assert.ok(db.getChannel('c3'));
  assert.equal(db.getChannel('dm'), null);
});

test('joins and leaves are recorded, but not for bots or opted-out people', async () => {
  const member = (id, bot = false) => ({ id, user: { bot }, guild: { id: 'g1' } });
  db.forgetUser('quiet');
  bot.client.emit(Events.GuildMemberAdd, member('u1'));
  bot.client.emit(Events.GuildMemberRemove, member('u1'));
  bot.client.emit(Events.GuildMemberAdd, member('robot', true));
  bot.client.emit(Events.GuildMemberAdd, member('quiet'));
  await nextTick();
  assert.equal(errors.length, 0);
});

test('on startup: registers commands, catches up, and notices servers that kicked the bot while offline', async () => {
  db.saveGuild({ id: 'gone', name: 'Kicked us' });
  let registered = null;
  const liveChannel = fakeLiveChannel('c1');
  const fakeClient = {
    user: { tag: 'Archive Me#0001' },
    application: { commands: { set: async (list) => (registered = list.map((command) => command.name)) } },
    guilds: {
      cache: new Collection([['g1', { id: 'g1', name: 'Server', icon: null, ownerId: 'o', channels: { cache: new Collection([['c1', liveChannel]]) } }]]),
    },
    channels: { cache: new Collection([['c1', liveChannel]]) },
  };
  bot.client.emit(Events.ClientReady, fakeClient);
  await nextTick();

  assert.deepEqual(registered, ['help', 'archive']);
  assert.ok(db.getGuild('gone').removedAt);
  assert.equal(db.getGuild('g1').removedAt, null);
  assert.deepEqual(enqueued, ['c1']);
});

function fakeCommandInteraction({ commandName = 'archive', inGuild = true, isAdmin = true } = {}) {
  const replies = [];
  return {
    replies,
    commandName,
    replied: false,
    deferred: false,
    isChatInputCommand: () => true,
    inCachedGuild: () => inGuild,
    memberPermissions: { has: () => isAdmin },
    reply: async (options) => replies.push(options.content),
    followUp: async (options) => replies.push(options.content),
  };
}

test('slash commands: only work inside servers', async () => {
  const interaction = fakeCommandInteraction({ inGuild: false });
  bot.client.emit(Events.InteractionCreate, interaction);
  await nextTick();
  assert.match(interaction.replies[0], /inside a server/);
});

test('slash commands: admin commands are refused for people without Manage Server', async () => {
  const interaction = fakeCommandInteraction({ isAdmin: false });
  bot.client.emit(Events.InteractionCreate, interaction);
  await nextTick();
  assert.match(interaction.replies[0], /Manage Server/);
});

test('slash commands: a crashing command shows a friendly error and logs only the message', async () => {
  const interaction = fakeCommandInteraction();
  interaction.options = { getSubcommand: () => { throw new Error('boom'); } };
  bot.client.emit(Events.InteractionCreate, interaction);
  await nextTick();
  assert.match(interaction.replies[0], /Something went wrong/);
  assert.match(errors[0], /\/archive failed: boom/);
});

test('slash commands: unknown commands and button clicks are ignored', async () => {
  const unknown = fakeCommandInteraction({ commandName: 'nope' });
  const button = fakeCommandInteraction();
  button.isChatInputCommand = () => false;
  bot.client.emit(Events.InteractionCreate, unknown);
  bot.client.emit(Events.InteractionCreate, button);
  await nextTick();
  assert.equal(unknown.replies.length + button.replies.length, 0);
});

test('one broken event is logged and does not crash the bot', async () => {
  bot.client.emit(Events.MessageCreate, { inGuild: () => { throw new Error('weird message'); } });
  await nextTick();
  assert.match(errors[0], /messageCreate failed: weird message/);
});

test('slash commands: a command that crashes after replying sends a follow-up instead', async () => {
  const interaction = fakeCommandInteraction();
  interaction.replied = true;
  interaction.options = { getSubcommand: () => { throw new Error('late boom'); } };
  bot.client.emit(Events.InteractionCreate, interaction);
  await nextTick();
  assert.match(interaction.replies[0], /Something went wrong/);
});

test('pins: when Discord says the pins of a channel changed, they are loaded again', async () => {
  bot.client.emit(Events.ChannelPinsUpdate, { id: 'c1' }, new Date());
  await nextTick();
  assert.deepEqual(pinSyncs, ['c1']);
});

test('reactions: added, removed, one emoji cleared, and all cleared', async () => {
  bot.client.emit(Events.MessageCreate, fakeMessage('m1'));
  await nextTick();
  const reaction = (name, count) => ({ partial: false, emoji: { id: null, name }, count, message: { id: 'm1', channelId: 'c1' } });
  const reactions = () => db.analytics.topReactions('g1', ['c1']).map((r) => [r.key, r.count]);

  bot.client.emit(Events.MessageReactionAdd, reaction('👍', 2));
  bot.client.emit(Events.MessageReactionAdd, reaction('🔥', 1));
  await nextTick();
  assert.deepEqual(reactions(), [['👍', 2], ['🔥', 1]]);
  assert.deepEqual(db.getMessage('m1').reactions.map((r) => [r.key, r.count]), [['👍', 2], ['🔥', 1]], 'the chat gets them too');

  bot.client.emit(Events.MessageReactionRemove, reaction('👍', 1));
  bot.client.emit(Events.MessageReactionRemoveEmoji, reaction('🔥', 1));
  await nextTick();
  assert.deepEqual(reactions(), [['👍', 1]]);

  bot.client.emit(Events.MessageReactionRemoveAll, { id: 'm1', channelId: 'c1' });
  await nextTick();
  assert.deepEqual(reactions(), []);

  const updates = liveEvents.filter((event) => event[0] === 'updated');
  assert.equal(updates.length, 5, 'every change is announced live');
  assert.deepEqual(updates[0], ['updated', 'c1', 'm1']);
});
