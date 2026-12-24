import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Collection } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { ArchiveCommand } from '../src/bot/commands/ArchiveCommand.js';
import { ForgetMeCommand } from '../src/bot/commands/ForgetMeCommand.js';
import { Command } from '../src/bot/commands/Command.js';
import { channelRecord } from '../src/bot/channelRecord.js';

let db;
let enqueued;
let command;

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  enqueued = [];
  command = new ArchiveCommand(db, { enqueue: (channel) => enqueued.push(channel.id) });
});

afterEach(() => db.close());

function fakeChannel({ id = 'c1', guildId = 'g1', userCanView = true, botCanRead = true } = {}) {
  return {
    id,
    guildId,
    name: 'general',
    type: 0,
    parentId: null,
    rawPosition: 3,
    permissionOverwrites: { cache: new Collection() },
    permissionsFor: (who) => {
      if (who === 'the-bot') {
        return { has: () => botCanRead };
      }
      return { has: () => userCanView };
    },
  };
}

function fakeInteraction({ subcommand, channel = fakeChannel(), booleans = {} }) {
  const replies = [];
  return {
    replies,
    guildId: 'g1',
    user: { id: 'admin1', username: 'admin', globalName: 'Admin', avatar: null },
    member: 'the-user',
    guild: { members: { me: 'the-bot' } },
    options: {
      getSubcommand: () => subcommand,
      getChannel: () => channel,
      getBoolean: (name) => {
        if (booleans[name] === undefined) {
          return null;
        }
        return booleans[name];
      },
    },
    reply: async (options) => replies.push(options.content),
  };
}

const lastReply = (interaction) => interaction.replies[interaction.replies.length - 1];

test('/archive add: archives the channel, starts the history import and writes the audit log', async () => {
  const interaction = fakeInteraction({ subcommand: 'add' });
  await command.execute(interaction);

  assert.equal(db.isChannelArchived('c1'), true);
  assert.deepEqual(enqueued, ['c1']);
  assert.match(lastReply(interaction), /Now archiving/);
  const [entry] = db.getAuditLog('g1', 10);
  assert.equal(entry.action, 'archive_channel_added');
  assert.equal(entry.actor.username, 'admin');
});

test('/archive add: refuses channels from another server', async () => {
  const interaction = fakeInteraction({ subcommand: 'add', channel: fakeChannel({ guildId: 'other' }) });
  await command.execute(interaction);
  assert.match(lastReply(interaction), /not in this server/);
  assert.equal(db.isChannelArchived('c1'), false);
});

test('/archive add: you can only archive channels you can see yourself', async () => {
  const interaction = fakeInteraction({ subcommand: 'add', channel: fakeChannel({ userCanView: false }) });
  await command.execute(interaction);
  assert.match(lastReply(interaction), /can see yourself/);
  assert.equal(enqueued.length, 0);
});

test('/archive add: explains when the bot cannot read the channel', async () => {
  const interaction = fakeInteraction({ subcommand: 'add', channel: fakeChannel({ botCanRead: false }) });
  await command.execute(interaction);
  assert.match(lastReply(interaction), /I can't read/);
  assert.equal(db.isChannelArchived('c1'), false);
});

test('/archive remove: stops archiving, keeps what was saved, writes the audit log', async () => {
  await command.execute(fakeInteraction({ subcommand: 'add' }));
  const interaction = fakeInteraction({ subcommand: 'remove' });
  await command.execute(interaction);

  assert.equal(db.isChannelArchived('c1'), false);
  assert.equal(db.getChannels('g1').length, 1);
  assert.equal(db.getAuditLog('g1', 10)[0].action, 'archive_channel_removed');
});

test('/archive remove: refuses channels from another server', async () => {
  const interaction = fakeInteraction({ subcommand: 'remove', channel: fakeChannel({ guildId: 'other' }) });
  await command.execute(interaction);
  assert.match(lastReply(interaction), /not in this server/);
});

test('/archive remove: you can only change channels you can see yourself', async () => {
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.setChannelArchived('c1', true);
  const interaction = fakeInteraction({ subcommand: 'remove', channel: fakeChannel({ userCanView: false }) });
  await command.execute(interaction);
  assert.match(interaction.replies[0], /only change channels you can see/);
  assert.equal(db.isChannelArchived('c1'), true);
});

test('/archive list: shows each archived channel and its import status', async () => {
  const empty = fakeInteraction({ subcommand: 'list' });
  await command.execute(empty);
  assert.match(lastReply(empty), /No channels are archived yet/);

  await command.execute(fakeInteraction({ subcommand: 'add' }));
  const listed = fakeInteraction({ subcommand: 'list' });
  await command.execute(listed);
  assert.match(lastReply(listed), /<#c1>: ⏳ importing/);

  db.markHistoryComplete('c1');
  const done = fakeInteraction({ subcommand: 'list' });
  await command.execute(done);
  assert.match(lastReply(done), /full history saved/);
});

test('/archive settings: shows settings, saves changes, and only logs real changes', async () => {
  const look = fakeInteraction({ subcommand: 'settings' });
  await command.execute(look);
  assert.match(lastReply(look), /Text: ✅ yes/);
  assert.equal(db.getAuditLog('g1', 10).length, 0, 'just looking is not a change');

  const change = fakeInteraction({ subcommand: 'settings', booleans: { stickers: false, 'deleted-log': true } });
  await command.execute(change);
  assert.equal(db.getGuildSettings('g1').archiveStickers, false);
  assert.equal(db.getGuildSettings('g1').logDeleted, true);
  assert.match(lastReply(change), /Stickers: ❌ no/);
  assert.equal(db.getAuditLog('g1', 10)[0].action, 'archive_settings_changed');
});

test('/archive settings: waits politely when the server is not set up yet', async () => {
  const interaction = fakeInteraction({ subcommand: 'settings' });
  interaction.guildId = 'unknown-guild';
  await command.execute(interaction);
  assert.match(lastReply(interaction), /still setting up/);
});

function fakeForgetMeInteraction(click) {
  const log = { replies: [], edits: [], updates: [] };
  const interaction = {
    log,
    user: { id: 'u1' },
    reply: async (options) => {
      log.replies.push(options.content);
      return {
        resource: {
          message: {
            awaitMessageComponent: async ({ filter }) => {
              assert.equal(filter({ user: { id: 'someone-else' } }), false, 'other people cannot click');
              if (!click) {
                throw new Error('time is up');
              }
              assert.equal(filter(click), true);
              return click;
            },
          },
        },
      };
    },
    editReply: async (options) => log.edits.push(options.content),
  };
  return interaction;
}

const clickOf = (customId, log) => ({ customId, user: { id: 'u1' }, update: async (options) => log.push(options.content) });

function addUserMessage() {
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'mine', createdAt: 1 });
}

test('/forget-me: confirming deletes everything about you', async () => {
  addUserMessage();
  const updates = [];
  const interaction = fakeForgetMeInteraction(clickOf('forget-me:confirm', updates));
  await new ForgetMeCommand(db).execute(interaction);

  assert.equal(db.getMessages('c1').length, 0);
  assert.equal(db.isOptedOut('u1'), true);
  assert.match(updates[0], /Done/);
});

test('/forget-me: cancelling deletes nothing', async () => {
  addUserMessage();
  const updates = [];
  await new ForgetMeCommand(db).execute(fakeForgetMeInteraction(clickOf('forget-me:cancel', updates)));
  assert.equal(db.getMessages('c1').length, 1);
  assert.match(updates[0], /Cancelled/);
});

test('/forget-me: not clicking in time deletes nothing', async () => {
  addUserMessage();
  const interaction = fakeForgetMeInteraction(null);
  await new ForgetMeCommand(db).execute(interaction);
  assert.equal(db.getMessages('c1').length, 1);
  assert.match(interaction.log.edits[0], /Timed out/);
});

test('Command: a command that forgets to fill in its parts fails loudly', async () => {
  const unfinished = new Command(db);
  assert.equal(unfinished.adminOnly, false);
  assert.throws(() => unfinished.data, /must define "data"/);
  assert.throws(() => unfinished.helpLines, /must define "helpLines"/);
  await assert.rejects(() => unfinished.execute({}), /must define "execute"/);
});

test('channelRecord: saves the channel with its permission settings as text', () => {
  const channel = fakeChannel();
  channel.permissionOverwrites.cache.set('role1', { id: 'role1', type: 0, allow: { bitfield: 1024n }, deny: { bitfield: 0n } });
  const record = channelRecord(channel);
  assert.equal(record.position, 3);
  assert.deepEqual(record.permissionOverwrites, [{ id: 'role1', type: 0, allow: '1024', deny: '0' }]);
});
