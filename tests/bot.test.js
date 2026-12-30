import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Collection, ContainerBuilder, TextDisplayBuilder } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { EmojiParser } from '../src/bot/EmojiParser.js';
import { MessageArchiver } from '../src/bot/MessageArchiver.js';
import { HelpCommand } from '../src/bot/commands/HelpCommand.js';
import { ArchiveCommand } from '../src/bot/commands/ArchiveCommand.js';
import { ForgetMeCommand } from '../src/bot/commands/ForgetMeCommand.js';

test('EmojiParser counts custom, animated and normal emoji', () => {
  const emojis = EmojiParser.parse('hi <:pepe:123456789012345678> <a:dance:223456789012345678> 😀😀 👍🏽 text');
  const byKey = Object.fromEntries(emojis.map((e) => [e.key, e]));

  assert.equal(byKey['123456789012345678'].name, 'pepe');
  assert.equal(byKey['223456789012345678'].animated, true);
  assert.equal(byKey['😀'].count, 2);
  assert.ok(byKey['👍🏽'], 'skin-tone emoji stays one emoji');
  assert.equal(emojis.length, 4);
});

test('EmojiParser ignores plain text, numbers and empty input', () => {
  assert.deepEqual(EmojiParser.parse('hello 123 #tag'), []);
  assert.deepEqual(EmojiParser.parse(null), []);
});

let db;
let archiver;

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  archiver = new MessageArchiver(db);
});

afterEach(() => db.close());

function fakeMessage(overrides) {
  const message = {
    id: 'm1',
    guildId: 'g1',
    channelId: 'c1',
    content: 'hello 😀',
    createdTimestamp: 1000,
    author: { id: 'u1', username: 'alice', globalName: 'Alice', avatar: 'abc' },
    attachments: new Collection([['a1', { id: 'a1', name: 'cat.png', url: 'https://cdn/cat.png', contentType: 'image/png', size: 10 }]]),
    embeds: [],
    stickers: new Collection([['s1', { id: 's1', name: 'wave', format: 1 }]]),
    inGuild: () => true,
  };
  return Object.assign(message, overrides);
}

test('messages in channels that are NOT archived are ignored', () => {
  archiver.save(fakeMessage());
  assert.equal(db.getMessages('c1').length, 0);
});

test('messages in archived channels are saved', () => {
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage());
  const [saved] = db.getMessages('c1');
  assert.equal(saved.content, 'hello 😀');
  assert.equal(saved.author.displayName, 'Alice');
  assert.equal(saved.attachments.length, 1);
  assert.equal(saved.stickers.length, 1);
});

test('server settings decide what is kept', () => {
  db.setChannelArchived('c1', true);
  db.updateGuildSettings('g1', { archiveText: false, archiveAttachments: false, archiveStickers: false });
  archiver.save(fakeMessage());
  const [saved] = db.getMessages('c1');
  assert.equal(saved.content, null);
  assert.equal(saved.attachments.length, 0);
  assert.equal(saved.stickers.length, 0);
});

test('people who used /forget-me are never archived again', () => {
  db.setChannelArchived('c1', true);
  db.forgetUser('u1');
  archiver.save(fakeMessage());
  assert.equal(db.getMessages('c1').length, 0);
});

test('DMs are ignored', () => {
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage({ inGuild: () => false }));
  assert.equal(db.getMessages('c1').length, 0);
});

test('edits are mirrored', async () => {
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage());
  await archiver.update(fakeMessage({ content: 'edited', editedTimestamp: 2000, partial: false }));
  assert.equal(db.getMessages('c1')[0].content, 'edited');
});

test('turning settings off never wipes what was saved before', async () => {
  const picture = { url: 'https://example.com/cat', data: { type: 'image' }, thumbnail: { url: 'https://cdn.discordapp.com/cat.png' } };
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage({ embeds: [picture] }));

  db.updateGuildSettings('g1', { archiveText: false, archiveAttachments: false, archiveStickers: false });
  assert.equal(await archiver.update(fakeMessage({ content: 'new text', embeds: [] })), false);
  let saved = db.getMessage('m1');
  assert.equal(saved.content, 'hello 😀', 'the old text stays and the new text is not saved');
  assert.equal(saved.embeds.length, 1);

  db.updateGuildSettings('g1', { archiveText: false, archiveAttachments: true, archiveStickers: false });
  assert.equal(await archiver.update(fakeMessage({ content: 'new text', embeds: [picture, picture] })), true);
  saved = db.getMessage('m1');
  assert.equal(saved.content, 'hello 😀');
  assert.equal(saved.embeds.length, 2);
  await archiver.update(fakeMessage({ id: 'never-saved', embeds: [picture] }));
  assert.equal(db.getMessage('never-saved'), null);
});

test('every command builds valid Discord command data', () => {
  const commands = [new ArchiveCommand(db), new ForgetMeCommand(db)];
  commands.unshift(new HelpCommand(commands));
  const names = commands.map((command) => command.data.toJSON().name);
  assert.deepEqual(names, ['help', 'archive', 'forget-me']);
});

test('/archive is admin-only and hidden from non-admins by default', () => {
  const command = new ArchiveCommand(db);
  assert.equal(command.adminOnly, true);
  assert.equal(command.data.toJSON().default_member_permissions, '32');
});

test('/help lists every command and replies privately', async () => {
  const commands = [new ArchiveCommand(db), new ForgetMeCommand(db)];
  commands.unshift(new HelpCommand(commands));

  let reply;
  await commands[0].execute({ reply: async (options) => (reply = options) });

  for (const usage of ['/help', '/archive add', '/archive settings', '/forget-me']) {
    assert.ok(reply.content.includes(usage), `help mentions ${usage}`);
  }
  assert.ok(reply.flags, 'reply is ephemeral (only visible to the asker)');
});

const DYNO_BOX = {
  data: {
    type: 'rich', color: 0x43b581, title: 'Done', url: 'https://dyno.gg', description: '✅ Removed role `Janitor` from anna',
    author: { name: 'Dyno' }, footer: { text: 'dyno.gg' }, fields: [{ name: 'Role', value: 'Janitor' }],
  },
};
const LINK_PREVIEW = { data: { type: 'link', title: 'A website', description: 'not a box of a bot' } };

test('boxes of other bots: the text is saved, link previews are not', () => {
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage({ content: '', embeds: [DYNO_BOX, LINK_PREVIEW] }));
  assert.deepEqual(db.getMessage('m1').cards, [{
    color: 0x43b581, author: 'Dyno', title: 'Done', url: 'https://dyno.gg', text: '✅ Removed role `Janitor` from anna',
    fields: [{ name: 'Role', value: 'Janitor' }], footer: 'dyno.gg',
  }]);
});

test('boxes of other bots: the newer kind made of components is saved too, buttons are ignored', () => {
  const container = new ContainerBuilder().setAccentColor(0xff0000)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('first'), new TextDisplayBuilder().setContent('second'));
  const buttons = { toJSON: () => ({ type: 1, components: [{ type: 2, label: 'Click me' }] }) };
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage({ content: '', components: [container, buttons] }));
  const cards = db.getMessage('m1').cards;
  assert.equal(cards.length, 1);
  assert.equal(cards[0].text, 'first\nsecond');
  assert.equal(cards[0].color, 0xff0000);
});

test('boxes of other bots: a bot that answers first and adds the box later is saved', async () => {
  db.setChannelArchived('c1', true);
  archiver.save(fakeMessage({ content: '' }));
  assert.deepEqual(db.getMessage('m1').cards, []);
  await archiver.update(fakeMessage({ content: '', embeds: [DYNO_BOX] }));
  assert.equal(db.getMessage('m1').cards[0].title, 'Done');
});

test('boxes of other bots: nothing is saved when saving text is turned off', async () => {
  db.setChannelArchived('c1', true);
  db.updateGuildSettings('g1', { archiveText: false, archiveAttachments: true, archiveStickers: true });
  archiver.save(fakeMessage({ content: '', embeds: [DYNO_BOX] }));
  await archiver.update(fakeMessage({ content: '', embeds: [DYNO_BOX] }));
  assert.deepEqual(db.getMessage('m1').cards, []);
});
