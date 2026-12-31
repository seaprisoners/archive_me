import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { LiveEvents } from '../src/LiveEvents.js';
import { AccessControl } from '../src/web/AccessControl.js';
import { AttachmentLinks } from '../src/web/AttachmentLinks.js';
import { buildWebServer } from '../src/web/buildWebServer.js';

const PUBLIC_URL = 'http://localhost:3000';
const SERVER = '200000000000000001';
const OTHER_SERVER = '200000000000000002';
const GENERAL = '300000000000000001';
const SECRET = '300000000000000002';
const OTHER_CHANNEL = '300000000000000003';

const PEOPLE = {
  stranger: '100000000000000001',
  member: '100000000000000002',
  moderator: '100000000000000003',
  admin: '100000000000000004',
  owner: '100000000000000005',
  otherOwner: '100000000000000006',
};

const READ = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const MODERATE = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages];

let db;
let discord;
let server;
let baseUrl;
let addressNumber = 0;
const originalFetch = globalThis.fetch;

function fakeChannel(id, permissionsByPerson) {
  return {
    id: id,
    permissionsFor: (member) => {
      if (member.permissions.has(PermissionFlagsBits.Administrator)) {
        return new PermissionsBitField(PermissionsBitField.All);
      }
      if (permissionsByPerson[member.id] === undefined) {
        return new PermissionsBitField(0n);
      }
      return new PermissionsBitField(permissionsByPerson[member.id]);
    },
  };
}

function fakeServer(id, ownerId, memberPermissions, channels) {
  const guild = { id: id, ownerId: ownerId, channels: { cache: new Map() } };
  for (const channel of channels) {
    guild.channels.cache.set(channel.id, channel);
  }
  guild.members = {
    fetch: async (userId) => {
      if (memberPermissions[userId] === undefined) {
        throw new Error('Unknown Member');
      }
      return {
        id: userId,
        guild: guild,
        permissions: new PermissionsBitField(memberPermissions[userId]),
        roles: { cache: new Map() },
      };
    },
  };
  return guild;
}

function buildFakeDiscord() {
  const everything = PermissionsBitField.All;
  const general = fakeChannel(GENERAL, { [PEOPLE.member]: READ, [PEOPLE.moderator]: MODERATE });
  const secret = fakeChannel(SECRET, {});
  const other = fakeChannel(OTHER_CHANNEL, {});

  const guilds = new Map();
  guilds.set(SERVER, fakeServer(SERVER, PEOPLE.owner, {
    [PEOPLE.member]: 0n,
    [PEOPLE.moderator]: 0n,
    [PEOPLE.admin]: PermissionFlagsBits.Administrator,
    [PEOPLE.owner]: everything,
  }, [general, secret]));
  guilds.set(OTHER_SERVER, fakeServer(OTHER_SERVER, PEOPLE.otherOwner, { [PEOPLE.otherOwner]: everything }, [other]));
  return { isReady: () => true, guilds: { cache: guilds }, rest: { post: async () => ({ refreshed_urls: [] }) } };
}

function cookieFor(person) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  db.createSession(tokenHash, { id: PEOPLE[person], username: person }, Date.now() + 60000);
  return `archive_session=${token}`;
}

async function send(method, path, cookie, body) {
  addressNumber = addressNumber + 1;
  const headers = { origin: PUBLIC_URL, 'x-forwarded-for': `10.${Math.floor(addressNumber / 250)}.0.${addressNumber % 250}` };
  if (cookie !== null) {
    headers.cookie = cookie;
  }
  const options = { method: method, headers: headers, redirect: 'manual' };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    options.body = body;
  }
  const controller = new AbortController();
  options.signal = controller.signal;
  const response = await fetch(baseUrl + path, options);
  const contentType = String(response.headers.get('content-type'));
  let text = '';
  if (!contentType.startsWith('text/event-stream')) {
    text = await response.text();
  }
  controller.abort();
  return { status: response.status, text: text };
}

beforeEach(async () => {
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://')) {
      return new Response('gone', { status: 404 });
    }
    return await originalFetch(url, options);
  };
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  for (const id of [SERVER, OTHER_SERVER]) {
    db.saveGuild({ id: id, name: `Server ${id}` });
  }
  db.saveChannel({ id: GENERAL, guildId: SERVER, name: 'general', type: 0 });
  db.saveChannel({ id: SECRET, guildId: SERVER, name: 'secret', type: 0 });
  db.saveChannel({ id: OTHER_CHANNEL, guildId: OTHER_SERVER, name: 'other', type: 0 });
  for (const id of [GENERAL, SECRET, OTHER_CHANNEL]) {
    db.setChannelArchived(id, true);
  }
  for (let i = 0; i < 60; i++) {
    db.saveMessage({ id: String(400000000000000100n + BigInt(i)), channelId: GENERAL, guildId: SERVER, authorId: PEOPLE.member, content: `hello ${i}`, createdAt: i + 1 });
  }
  db.saveMessage({ id: '400000000000000900', channelId: SECRET, guildId: SERVER, authorId: PEOPLE.owner, content: 'TOP-SECRET plan', createdAt: 100 });
  db.savePins(SECRET, [{ messageId: '400000000000000900', pinnedAt: 200 }]);

  const client = buildFakeDiscord();
  discord = client;
  server = buildWebServer({
    config: { publicUrl: PUBLIC_URL, webHost: '127.0.0.1', webPort: 0 },
    database: db,
    live: new LiveEvents(),
    access: new AccessControl(client, db),
    attachments: new AttachmentLinks(client, db),
    oauth: { authorizeUrl: () => '/', fetchUser: async () => { throw new Error('not used'); } },
    landingPage: 'index.html',
  });
  const address = await server.start();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await server.stop();
  db.close();
});

const INSIDERS = ['member', 'moderator', 'admin', 'owner'];
const ADMINS = ['admin', 'owner'];

const PAGES = [
  { path: `/api/guilds/${SERVER}/channels`, allowed: INSIDERS },
  { path: `/api/guilds/${SERVER}/search?q=hello`, allowed: INSIDERS },
  { path: `/api/guilds/${SERVER}/analytics`, allowed: INSIDERS },
  { path: `/api/channels/${GENERAL}/messages`, allowed: INSIDERS },
  { path: `/api/channels/${GENERAL}/live`, allowed: INSIDERS },
  { path: `/api/channels/${SECRET}/messages`, allowed: ADMINS },
  { path: `/api/channels/${SECRET}/live`, allowed: ADMINS },
  { path: `/api/channels/${GENERAL}/pins`, allowed: INSIDERS },
  { path: `/api/channels/${SECRET}/pins`, allowed: ADMINS },
  { path: `/api/channels/${SECRET}/messages?around=400000000000000900`, allowed: ADMINS },
  { path: `/api/guilds/${SERVER}/analytics?channel=${SECRET}`, allowed: ADMINS },
  { path: `/api/guilds/${SERVER}/deleted`, allowed: ['owner'] },
  { path: `/api/guilds/${SERVER}/backup`, allowed: ['owner'] },
];

test('roles: every page answers exactly the people who may see it, and "Not found" to everyone else', async () => {
  for (const page of PAGES) {
    assert.equal((await send('GET', page.path, null)).status, 401, `logged out: ${page.path}`);
    for (const person of Object.keys(PEOPLE)) {
      let expected = 404;
      if (page.allowed.includes(person)) {
        expected = 200;
      }
      const answer = await send('GET', page.path, cookieFor(person));
      assert.equal(answer.status, expected, `${person}: ${page.path}`);
      if (!ADMINS.includes(person)) {
        assert.equal(answer.text.includes('TOP-SECRET'), false, `${person} must never see the secret text`);
        assert.equal(answer.text.includes('"secret"'), false, `${person} must never see the secret channel's name`);
      }
    }
  }
});

test('roles: only the owner can erase a deleted message, and nobody can delete or restore in a channel that still exists', async () => {
  const message = '400000000000000100';
  assert.equal((await send('POST', `/api/messages/${message}/delete`, cookieFor('owner'))).status, 404);
  assert.equal((await send('POST', `/api/messages/${message}/delete`, cookieFor('member'))).status, 404, 'not even your own, while the channel exists');
  assert.ok(db.getMessage(message));

  db.moveDeletedOnDiscord(message);
  assert.equal((await send('POST', `/api/recycle-bin/${message}/restore`, cookieFor('owner'))).status, 404);
  for (const person of ['stranger', 'member', 'moderator', 'admin', 'otherOwner']) {
    assert.equal((await send('POST', `/api/deleted/${message}/erase`, cookieFor(person))).status, 404, person);
  }
  assert.equal((await send('POST', `/api/deleted/${message}/erase`, cookieFor('owner'))).status, 204);
});

test('roles: only the owner can keep or erase a channel, and only when it was deleted on Discord', async () => {
  for (const action of ['keep', 'erase']) {
    assert.equal((await send('POST', `/api/channels/${GENERAL}/${action}`, cookieFor('owner'))).status, 404, 'still exists on Discord');
  }
  db.markChannelDeleted(GENERAL);
  for (const action of ['keep', 'erase']) {
    assert.equal((await send('POST', `/api/channels/${GENERAL}/${action}`, null)).status, 401);
    for (const person of ['stranger', 'member', 'moderator', 'admin', 'otherOwner']) {
      assert.equal((await send('POST', `/api/channels/${GENERAL}/${action}`, cookieFor(person))).status, 404, person);
    }
  }
  assert.equal(db.getMessages(GENERAL).length, 50);
  assert.equal((await send('POST', `/api/channels/${GENERAL}/keep`, cookieFor('owner'))).status, 204);
  assert.equal((await send('POST', `/api/channels/${GENERAL}/erase`, cookieFor('owner'))).status, 204);
  assert.equal(db.getChannel(GENERAL), null);
  assert.notEqual(db.getChannel(SECRET), null);
});

test('roles: in a channel deleted on Discord, people can delete their own messages and nobody else\'s', async () => {
  const mine = '400000000000000100';
  const path = `/api/messages/${mine}/delete`;
  db.saveChannel({ id: GENERAL, guildId: SERVER, name: 'general', type: 0, permissionOverwrites: [
    { id: SERVER, type: 0, allow: String(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory), deny: '0' },
  ] });
  db.markChannelDeleted(GENERAL);
  db.markChannelDeleted(SECRET);
  discord.guilds.cache.get(SERVER).channels.cache.clear();

  assert.equal((await send('POST', path, null)).status, 401);
  for (const person of ['stranger', 'moderator', 'admin', 'owner', 'otherOwner']) {
    assert.equal((await send('POST', path, cookieFor(person))).status, 404, person);
  }
  assert.equal((await send('POST', path, cookieFor('member'))).status, 204);
  assert.equal((await send('POST', path, cookieFor('member'))).status, 404, 'only once');
  assert.equal(db.getMessage(mine), null);

  const kept = db.getDeletedMessages(SERVER, 10);
  assert.equal(kept.length, 1);

  db.saveMessage({ id: '400000000000000901', channelId: SECRET, guildId: SERVER, authorId: PEOPLE.member, content: 'old', createdAt: 5 });
  assert.equal((await send('POST', '/api/messages/400000000000000901/delete', cookieFor('member'))).status, 404, 'a channel you cannot see');
});

test('fuzzing: hundreds of nonsense requests never crash the website', async () => {
  const garbage = [
    '', '0', '-1', 'null', 'undefined', '%00', '%ff', '%', '..%2f..%2f.env', '%0d%0aSet-Cookie:x=1', '1e400',
    '99999999999999999999999', "'%3B DROP TABLE messages%3B--", '<script>', '{{7*7}}', '${7*7}', '__proto__', 'constructor',
    '%F0%9F%98%80', 'a'.repeat(3000), GENERAL, SERVER, '４０００００００００００００００００',
  ];
  const paths = [];
  for (const value of garbage) {
    paths.push(`/api/guilds/${value}/channels`);
    paths.push(`/api/guilds/${SERVER}/search?q=${value}`);
    paths.push(`/api/guilds/${SERVER}/analytics?tz=${value}&channel=${value}`);
    paths.push(`/api/guilds/${SERVER}/deleted?before=${value}`);
    paths.push(`/api/channels/${value}/messages`);
    paths.push(`/api/channels/${value}/pins`);
    paths.push(`/api/channels/${GENERAL}/messages?before=${value}`);
    paths.push(`/api/channels/${GENERAL}/messages?after=${value}`);
    paths.push(`/api/channels/${GENERAL}/messages?around=${value}`);
    paths.push(`/api/guilds/${value}/backup`);
    paths.push(`/api/guilds/${SERVER}/backup?tz=${value}`);
    paths.push(`/${value}`);
    paths.push(`/css/${value}`);
    paths.push(`/auth/callback?code=${value}&state=${value}`);
  }
  const bodies = ['', '[]', '0', '"text"', '{"reason":null}', '{"reason":[1]}', '{"reason":{"a":1}}', '{"__proto__":{"isOwner":true}}', '{'];

  const cookie = cookieFor('owner');
  for (const path of paths) {
    const answer = await send('GET', path, cookie);
    assert.ok(answer.status < 500, `${path.slice(0, 80)} answered ${answer.status}`);
  }
  for (const value of garbage) {
    for (const body of bodies) {
      for (const path of [`/api/messages/${value}/delete`, `/api/deleted/${value}/erase`, `/api/channels/${value}/erase`]) {
        const answer = await send('POST', path, cookie, body);
        assert.ok(answer.status < 500, `${path.slice(0, 60)} with ${body} answered ${answer.status}`);
      }
    }
  }
  assert.equal((await send('GET', '/api/me', cookie)).status, 200, 'still alive');
});

test('live: leaving while the page still loads never uses up a live connection', async () => {
  const guild = discord.guilds.cache.get(SERVER);
  const quickFetch = guild.members.fetch;
  guild.members.fetch = async (userId) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return quickFetch(userId);
  };
  const token = randomBytes(32).toString('base64url');
  db.createSession(createHash('sha256').update(token).digest('hex'), { id: PEOPLE.member, username: 'member' }, Date.now() + 60 * 1000);
  const address = `${baseUrl}/api/channels/${GENERAL}/live`;
  const headers = { cookie: `archive_session=${token}` };

  const visits = [];
  for (let i = 0; i < 6; i++) {
    visits.push(originalFetch(address, { headers: headers, signal: AbortSignal.timeout(40) }));
  }
  for (const visit of await Promise.allSettled(visits)) {
    assert.equal(visit.status, 'rejected');
  }
  await new Promise((resolve) => setTimeout(resolve, 200));

  const response = await originalFetch(address, { headers: headers });
  assert.equal(response.status, 200);
  await response.body.cancel();
});

function serverIsGone() {
  db.saveGuild({ id: SERVER, name: `Server ${SERVER}`, ownerId: PEOPLE.owner });
  discord.guilds.cache.delete(SERVER);
  db.markGuildRemoved(SERVER);
}

test('server gone: only the last owner still sees everything, for everyone else it does not exist', async () => {
  serverIsGone();
  for (const page of PAGES) {
    for (const person of Object.keys(PEOPLE)) {
      const { status } = await send('GET', page.path, cookieFor(person));
      let expected = 404;
      if (person === 'owner') {
        expected = 200;
      }
      assert.equal(status, expected, `${person} ${page.path}`);
    }
    assert.equal((await send('GET', page.path, null)).status, 401);
  }
  assert.match((await send('GET', '/api/guilds', cookieFor('owner'))).text, new RegExp(SERVER));
  for (const person of ['member', 'moderator', 'admin']) {
    assert.equal((await send('GET', '/api/guilds', cookieFor(person))).text, '[]', person);
  }
});

test('server gone: only the owner can keep or delete the archive', async () => {
  for (const action of ['keep', 'erase']) {
    assert.equal((await send('POST', `/api/guilds/${SERVER}/${action}`, cookieFor('owner'))).status, 404, 'not while the server exists');
  }
  serverIsGone();
  for (const person of ['stranger', 'member', 'moderator', 'admin', 'otherOwner']) {
    for (const action of ['keep', 'erase']) {
      assert.equal((await send('POST', `/api/guilds/${SERVER}/${action}`, cookieFor(person))).status, 404, person);
    }
  }
  assert.equal((await send('POST', '/api/guilds/nonsense/erase', cookieFor('owner'))).status, 400);
  assert.equal(db.getGuild(SERVER).keptAt, null);

  assert.equal((await send('POST', `/api/guilds/${SERVER}/keep`, cookieFor('owner'))).status, 204);
  db.deleteGuildsRemovedBefore(-1);
  const kept = JSON.parse((await send('GET', `/api/guilds/${SERVER}/channels`, cookieFor('owner'))).text);
  assert.ok(kept.keptAt);
  assert.ok(kept.removedAt);

  assert.equal((await send('POST', `/api/guilds/${SERVER}/erase`, cookieFor('owner'))).status, 204);
  assert.equal(db.getGuild(SERVER), null);
  assert.equal(db.getMessage('400000000000000900'), null);
  assert.notEqual(db.getGuild(OTHER_SERVER), null, 'other servers are not touched');
});

test('server gone: without a known owner nobody gets in, and an outage changes nothing', async () => {
  discord.guilds.cache.delete(SERVER);
  assert.equal((await send('GET', `/api/guilds/${SERVER}/channels`, cookieFor('owner'))).status, 404, 'not marked as removed');
  db.markGuildRemoved(SERVER);
  assert.equal(db.getGuild(SERVER).ownerId, null);
  for (const person of Object.keys(PEOPLE)) {
    assert.equal((await send('GET', `/api/guilds/${SERVER}/channels`, cookieFor(person))).status, 404, person);
  }
});
