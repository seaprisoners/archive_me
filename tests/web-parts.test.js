import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { AccessControl } from '../src/web/AccessControl.js';
import { AttachmentLinks } from '../src/web/AttachmentLinks.js';
import { MessagePresenter } from '../src/web/MessagePresenter.js';
import { avatarUrl, guildIconUrl } from '../src/web/cdn.js';
import { parseCookies, isSnowflake } from '../src/web/security.js';

const GUILD = '200000000000000001';
const OPEN = '300000000000000001';
const PRIVATE = '300000000000000002';
const CATEGORY = '300000000000000003';
const MEMBER = '100000000000000001';

function newDatabase() {
  const db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: GUILD, name: 'Server' });
  db.saveChannel({ id: CATEGORY, guildId: GUILD, name: 'Text', type: ChannelType.GuildCategory });
  db.saveChannel({ id: OPEN, guildId: GUILD, name: 'general', type: ChannelType.GuildText, parentId: CATEGORY });
  db.saveChannel({ id: PRIVATE, guildId: GUILD, name: 'admins', type: ChannelType.GuildText });
  db.setChannelArchived(OPEN, true);
  db.setChannelArchived(PRIVATE, true);
  return db;
}

function fakeClient({ memberIds, allowed }) {
  const channel = (id) => ({
    id,
    permissionsFor: () => ({ has: (perms) => allowed.includes(id) && perms.includes(PermissionFlagsBits.ReadMessageHistory) }),
  });
  const guild = {
    id: GUILD,
    channels: { cache: new Map([OPEN, PRIVATE, CATEGORY].map((id) => [id, channel(id)])) },
    members: {
      fetch: async (userId) => {
        if (!memberIds.includes(userId)) {
          throw new Error('Unknown Member');
        }
        return { id: userId, guild };
      },
    },
  };
  return { isReady: () => true, guilds: { cache: new Map([[GUILD, guild]]) } };
}

test('AccessControl: non-members see no servers and no channels', async () => {
  const db = newDatabase();
  const access = new AccessControl(fakeClient({ memberIds: [], allowed: [OPEN] }), db);
  assert.deepEqual(await access.getGuildIds(MEMBER), []);
  assert.deepEqual(await access.getVisibleChannels(GUILD, MEMBER), []);
  assert.equal(await access.canReadChannel(OPEN, MEMBER), false);
});

test('AccessControl: members see only channels they have permission for, never categories', async () => {
  const db = newDatabase();
  const access = new AccessControl(fakeClient({ memberIds: [MEMBER], allowed: [OPEN, CATEGORY] }), db);
  assert.deepEqual(await access.getGuildIds(MEMBER), [GUILD]);
  assert.deepEqual((await access.getVisibleChannels(GUILD, MEMBER)).map((c) => c.id), [OPEN]);
  assert.equal(await access.canReadChannel(OPEN, MEMBER), true);
  assert.equal(await access.canReadChannel(PRIVATE, MEMBER), false);
});

test('AccessControl: channels that are not archived and have no messages stay hidden', async () => {
  const db = newDatabase();
  db.setChannelArchived(OPEN, false);
  const access = new AccessControl(fakeClient({ memberIds: [MEMBER], allowed: [OPEN] }), db);
  assert.equal(await access.canReadChannel(OPEN, MEMBER), false);
});

test('AttachmentLinks: only https links to Discord are allowed through', () => {
  assert.equal(AttachmentLinks.isSafe('https://cdn.discordapp.com/attachments/1/2/cat.png'), true);
  assert.equal(AttachmentLinks.isSafe('https://media.discordapp.net/attachments/1/2/cat.png'), true);
  assert.equal(AttachmentLinks.isSafe('http://cdn.discordapp.com/x.png'), false);
  assert.equal(AttachmentLinks.isSafe('https://evil.example/x.png'), false);
  assert.equal(AttachmentLinks.isSafe('https://cdn.discordapp.com.evil.example/x.png'), false);
  assert.equal(AttachmentLinks.isSafe('javascript:alert(1)'), false);
});

test('AttachmentLinks: expired links are refreshed through Discord and saved', async () => {
  const db = newDatabase();
  const expired = `https://cdn.discordapp.com/attachments/1/2/cat.png?ex=${Math.floor(Date.now() / 1000 - 60).toString(16)}`;
  const fresh = 'https://cdn.discordapp.com/attachments/1/2/cat.png?ex=ffffffff';
  db.saveMessage({
    id: '400000000000000001', channelId: OPEN, guildId: GUILD, authorId: MEMBER, content: 'x', createdAt: 1,
    attachments: [{ id: '500000000000000001', filename: 'cat.png', url: expired, contentType: 'image/png' }],
  });

  const client = { rest: { post: async () => ({ refreshed_urls: [{ original: expired, refreshed: fresh }] }) } };
  const messages = db.getMessages(OPEN);
  await new AttachmentLinks(client, db).prepare(messages);

  assert.equal(messages[0].attachments[0].url, fresh);
  assert.equal(db.getMessages(OPEN)[0].attachments[0].url, fresh);
});

test('AttachmentLinks: a refresh that returns a non-Discord link is ignored', async () => {
  const db = newDatabase();
  const expired = 'https://cdn.discordapp.com/attachments/1/2/a.png?ex=1';
  db.saveMessage({
    id: '400000000000000001', channelId: OPEN, guildId: GUILD, authorId: MEMBER, content: 'x', createdAt: 1,
    attachments: [{ id: '500000000000000001', filename: 'a.png', url: expired }],
  });
  const client = { rest: { post: async () => ({ refreshed_urls: [{ original: expired, refreshed: 'https://evil.example/a.png' }] }) } };
  const messages = db.getMessages(OPEN);
  await new AttachmentLinks(client, db).prepare(messages);
  assert.equal(messages[0].attachments[0].url, expired);
});

test('MessagePresenter: mentions of channels you cannot see are not revealed', () => {
  const db = newDatabase();
  db.saveMessage({ id: '400000000000000001', channelId: OPEN, guildId: GUILD, authorId: MEMBER, content: `see <#${PRIVATE}> and <#${OPEN}>`, createdAt: 1 });
  const visible = [{ id: OPEN, name: 'general' }];
  const { mentions } = new MessagePresenter(db).present(db.getMessages(OPEN), visible);
  assert.deepEqual(mentions.channels, { [OPEN]: 'general', [PRIVATE]: null });
});

test('cdn: avatar and icon URLs only use validated IDs and hashes', () => {
  assert.equal(avatarUrl(MEMBER, 'abcdef0123456789abcdef0123456789', 80), `https://cdn.discordapp.com/avatars/${MEMBER}/abcdef0123456789abcdef0123456789.png?size=80`);
  for (const trick of ['cat-../../../.env', 'cat-maya.jpg', 'cat-', 'CAT-maya', 'cat-maya/../../x', 'cat-maya\n']) {
    assert.match(avatarUrl(MEMBER, trick, 80), /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/\d\.png$/, trick);
  }
  assert.match(avatarUrl(MEMBER, '../../evil', 80), /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/\d\.png$/);
  assert.equal(guildIconUrl(GUILD, '"><script>'), null);
});

test('security helpers: cookie parsing and ID validation', () => {
  assert.deepEqual(parseCookies('a=1; b=hello%20world; broken=%E0%A4%A'), new Map([['a', '1'], ['b', 'hello world']]));
  assert.equal(parseCookies('__proto__=evil').get('__proto__'), 'evil');
  assert.equal({}.polluted, undefined);
  assert.equal(isSnowflake('123456789012345678'), true);
  assert.equal(isSnowflake('1 OR 1=1'), false);
  assert.equal(isSnowflake(['123456789012345678']), false);
});

test('AccessControl: a channel deleted on Discord stays visible only to those who could see it before', async () => {
  const db = newDatabase();
  const MOD_ROLE = '600000000000000001';
  db.saveChannel({
    id: PRIVATE, guildId: GUILD, name: 'admins', type: ChannelType.GuildText,
    permissionOverwrites: [
      { id: GUILD, type: 0, allow: '0', deny: PermissionFlagsBits.ViewChannel.toString() },
      { id: MOD_ROLE, type: 0, allow: PermissionFlagsBits.ViewChannel.toString(), deny: '0' },
    ],
  });
  db.saveMessage({ id: '400000000000000009', channelId: PRIVATE, guildId: GUILD, authorId: MEMBER, content: 'x', createdAt: 1 });
  db.markChannelDeleted(PRIVATE);

  const everyday = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
  const clientWith = (roleIds) => {
    const guild = {
      id: GUILD,
      ownerId: 'someone-else',
      channels: { cache: new Map() },
      members: {
        fetch: async (userId) => ({
          id: userId,
          guild,
          roles: { cache: new Map(roleIds.map((id) => [id, {}])) },
          permissions: { bitfield: everyday, has: () => false },
        }),
      },
    };
    return { isReady: () => true, guilds: { cache: new Map([[GUILD, guild]]) } };
  };

  assert.equal(await new AccessControl(clientWith([]), db).canReadChannel(PRIVATE, MEMBER), false);
  assert.equal(await new AccessControl(clientWith([MOD_ROLE]), db).canReadChannel(PRIVATE, MEMBER), true);
});

test('AttachmentLinks: expired GIF embed links are refreshed and saved too', async () => {
  const db = newDatabase();
  const expired = `https://media.discordapp.net/attachments/1/2/dance.gif?ex=${Math.floor(Date.now() / 1000 - 60).toString(16)}`;
  const fresh = 'https://media.discordapp.net/attachments/1/2/dance.gif?ex=ffffffff';
  db.saveMessage({
    id: '400000000000000001', channelId: OPEN, guildId: GUILD, authorId: MEMBER, content: 'gif', createdAt: 1,
    embeds: [{ kind: 'image', url: expired, sourceUrl: 'https://cdn.discordapp.com/attachments/1/2/dance.gif' }],
  });

  const client = { rest: { post: async () => ({ refreshed_urls: [{ original: expired, refreshed: fresh }] }) } };
  const messages = db.getMessages(OPEN);
  await new AttachmentLinks(client, db).prepare(messages);

  assert.equal(messages[0].embeds[0].url, fresh);
  assert.equal(db.getMessages(OPEN)[0].embeds[0].url, fresh, 'saved, so the next visit does not need to refresh');
});

test('AttachmentLinks: non-expiring embed links (like Tenor videos) are left alone', async () => {
  const db = newDatabase();
  db.saveMessage({
    id: '400000000000000001', channelId: OPEN, guildId: GUILD, authorId: MEMBER, content: 'gif', createdAt: 1,
    embeds: [{ kind: 'gifv', url: 'https://images-ext-1.discordapp.net/external/abc/video.mp4' }],
  });
  let called = false;
  const client = { rest: { post: async () => { called = true; return { refreshed_urls: [] }; } } };
  await new AttachmentLinks(client, db).prepare(db.getMessages(OPEN));
  assert.equal(called, false);
});
