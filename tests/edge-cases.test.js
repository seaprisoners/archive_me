import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { Router } from 'express';
import { PermissionFlagsBits } from 'discord.js';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { AccessControl } from '../src/web/AccessControl.js';
import { AttachmentLinks } from '../src/web/AttachmentLinks.js';
import { MessagePresenter } from '../src/web/MessagePresenter.js';
import { SearchEngine } from '../src/web/SearchEngine.js';
import { SessionManager } from '../src/web/SessionManager.js';
import { WebServer } from '../src/web/WebServer.js';
import { AuthRoutes } from '../src/web/routes/AuthRoutes.js';
import { RateLimiter } from '../src/web/security.js';
import { guildIconUrl } from '../src/web/cdn.js';
import { buildWebServer } from '../src/web/buildWebServer.js';
import { DiscordOAuth } from '../src/web/DiscordOAuth.js';
import { LiveEvents } from '../src/LiveEvents.js';
import { LiveFeed } from '../src/web/LiveFeed.js';

const newDatabase = () => new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
const hash = (token) => createHash('sha256').update(token).digest('hex');

function quietErrors() {
  const errors = [];
  const original = console.error;
  console.error = (first, second) => errors.push(`${first} ${second}`);
  return { errors, restore: () => (console.error = original) };
}

test('Encryptor: refuses stored values in an unknown format', () => {
  const encryptor = new Encryptor(randomBytes(32).toString('base64'));
  assert.throws(() => encryptor.decrypt('v2:a:b:c'), /unknown format/);
  assert.throws(() => encryptor.decrypt('not even close'), /unknown format/);
});

test('Database: a failed save is fully undone and the database keeps working', () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  assert.throws(() => db.saveMessage({ id: 'm1', channelId: 'no-such-channel', guildId: 'g1', authorId: 'u', content: 'x', createdAt: 1 }));
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u', content: 'x', createdAt: 1 });
  assert.equal(db.getMessages('c1').length, 1);
});

test('Database: lists archived channels (but not deleted ones) and cleans expired sessions', () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  for (const id of ['c1', 'c2']) {
    db.saveChannel({ id, guildId: 'g1', name: id, type: 0 });
    db.setChannelArchived(id, true);
  }
  db.markChannelDeleted('c2');
  assert.deepEqual(db.getArchivedChannelIds(), ['c1']);

  db.createSession('old', { id: 'u1', username: 'a' }, Date.now() - 1);
  db.createSession('new', { id: 'u1', username: 'a' }, Date.now() + 60 * 1000);
  db.deleteExpiredSessions();
  assert.equal(db.getSession('old'), null);
  assert.ok(db.getSession('new'));
});

test('Database: only deleted messages can be erased', () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u', content: 'x', createdAt: 1 });
  assert.equal(db.eraseDeletedMessage('m1', 'g1'), false);
  assert.equal(db.eraseDeletedMessage('missing', 'g1'), false);
});

function fakeClient({ isMember = true, isAdmin = false, ownerId = 'someone' } = {}) {
  const guild = {
    id: 'g1',
    ownerId,
    channels: { cache: new Map([['c1', { permissionsFor: () => ({ has: (perms) => isAdmin || !perms.includes(PermissionFlagsBits.ManageMessages) }) }]]) },
  };
  guild.members = {
    fetch: async (userId) => {
      if (!isMember) {
        throw new Error('Unknown Member');
      }
      return { id: userId, guild, permissions: { has: () => isAdmin, bitfield: 0n }, roles: { cache: new Map() } };
    },
  };
  return { isReady: () => true, guilds: { cache: new Map([['g1', guild]]) } };
}

function accessDatabase() {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.setChannelArchived('c1', true);
  return db;
}

test('AccessControl: tells apart members, admins and the owner', async () => {
  const db = accessDatabase();
  assert.deepEqual(await new AccessControl(fakeClient({ isMember: false }), db).getRole('g1', 'u1'), { isMember: false, isAdmin: false, isOwner: false });
  assert.deepEqual(await new AccessControl(fakeClient(), db).getRole('g1', 'u1'), { isMember: true, isAdmin: false, isOwner: false });
  assert.deepEqual(await new AccessControl(fakeClient({ isAdmin: true, ownerId: 'u1' }), db).getRole('g1', 'u1'), { isMember: true, isAdmin: true, isOwner: true });
  assert.deepEqual(await new AccessControl(fakeClient(), db).getRole('unknown-guild', 'u1'), { isMember: false, isAdmin: false, isOwner: false });
  assert.equal(new AccessControl(fakeClient(), db).isReady, true);
});

test('AccessControl: a channel that is gone from Discord without a deletion mark is never shown', async () => {
  const db = accessDatabase();
  db.saveChannel({ id: 'ghost', guildId: 'g1', name: 'ghost', type: 0 });
  db.setChannelArchived('ghost', true);
  assert.equal(await new AccessControl(fakeClient({ isAdmin: true }), db).canReadChannel('ghost', 'u1'), false);
  assert.equal(await new AccessControl(fakeClient(), db).canReadChannel('unknown', 'u1'), false);
});

test('AttachmentLinks: garbage links are rejected, and a failed refresh keeps the old link and logs it', async () => {
  assert.equal(AttachmentLinks.isSafe('not a url'), false);
  assert.equal(AttachmentLinks.isSafeEmbed('not a url'), false);
  assert.equal(AttachmentLinks.isSafeEmbed('http://media.discordapp.net/x.gif'), false);
  assert.equal(AttachmentLinks.expiresAt('https://cdn.discordapp.com/a.png?ex=zz'), Infinity);

  const db = accessDatabase();
  const expired = `https://cdn.discordapp.com/attachments/1/2/a.png?ex=${Math.floor(Date.now() / 1000 - 60).toString(16)}`;
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u', content: 'x', createdAt: 1, attachments: [{ id: 'a1', filename: 'a.png', url: expired }] });
  const quiet = quietErrors();
  const messages = db.getMessages('c1');
  await new AttachmentLinks({ rest: { post: async () => { throw new Error('Discord is down'); } } }, db).prepare(messages);
  quiet.restore();
  assert.equal(messages[0].attachments[0].url, expired);
  assert.match(quiet.errors[0], /refreshing attachment links failed: Discord is down/);
});

test('cdn: a valid server icon gets a Discord link', () => {
  assert.equal(guildIconUrl('200000000000000001', 'a_0123456789abcdef0123456789abcdef'), 'https://cdn.discordapp.com/icons/200000000000000001/a_0123456789abcdef0123456789abcdef.png?size=96');
});

test('MessagePresenter: user mentions show names, unknown users show nothing, missing authors show "Deleted User"', () => {
  const db = accessDatabase();
  db.saveUser({ id: '100000000000000001', username: 'alice', displayName: 'Alice' });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'gone', content: 'hi <@100000000000000001> and <@!100000000000000009>', createdAt: 1 });
  const { messages, mentions } = new MessagePresenter(db).present(db.getMessages('c1'), []);
  assert.deepEqual(mentions.users, { '100000000000000001': 'Alice', '100000000000000009': null });
  assert.equal(messages[0].author.name, 'Deleted User');
});

test('SearchEngine: reads filters word by word, and treats everything else as text', () => {
  const { text, filters } = SearchEngine.parse('Hello  from:Alice in: #General has:link before:2025-01-01 after:junk https://x.com word:thing');
  assert.equal(text, 'hello https://x.com word:thing');
  assert.deepEqual(filters.from, ['alice']);
  assert.deepEqual(filters.in, ['general']);
  assert.deepEqual(filters.has, ['link']);
  assert.equal(filters.before, Date.parse('2025-01-01'));
  assert.equal(filters.after, null, 'a date that is not a date is ignored');
  assert.equal(SearchEngine.isEmpty(SearchEngine.parse('from:')), true);
  assert.equal(SearchEngine.parse('x'.repeat(500)).text.length, 200);
});

test('SearchEngine: before/after dates filter results', async () => {
  const db = accessDatabase();
  const day = (iso) => Date.parse(iso);
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u', content: 'old hello', createdAt: day('2024-06-01') });
  db.saveMessage({ id: 'm2', channelId: 'c1', guildId: 'g1', authorId: 'u', content: 'new hello', createdAt: day('2025-06-01') });
  const search = new SearchEngine(db);
  const visible = db.getChannels('g1');
  assert.deepEqual((await search.search('g1', 'hello before:2025-01-01', visible)).ids, ['m1']);
  assert.deepEqual((await search.search('g1', 'hello after:2025-01-01', visible)).ids, ['m2']);
  assert.deepEqual(await search.search('g1', '   ', visible), { total: 0, ids: [] });
});

test('SearchEngine: a big search finds everything once and lets others work in between', async () => {
  const db = accessDatabase();
  for (let i = 0; i < 1200; i++) {
    db.saveMessage({ id: `big${i}`, channelId: 'c1', guildId: 'g1', authorId: 'u', content: 'needle', createdAt: 5000 + Math.floor(i / 7) });
  }

  let searchIsDone = false;
  let othersWorked = false;
  setImmediate(() => {
    othersWorked = !searchIsDone;
  });
  const result = await new SearchEngine(db).search('g1', 'needle', db.getChannels('g1'));
  searchIsDone = true;

  assert.equal(result.total, 1200);
  assert.equal(new Set(result.ids).size, 25);
  assert.equal(othersWorked, true);
});

test('RateLimiter: blocks with a Retry-After, then lets you in again once the window passes', async () => {
  const limiter = new RateLimiter({ limit: 2, windowMs: 30 }).middleware();
  const call = (ip) => {
    const res = { headers: {}, statusCode: 200, set: (k, v) => (res.headers[k] = v), status: (code) => ((res.statusCode = code), res), json: () => res };
    let passed = false;
    limiter({ ip }, res, () => (passed = true));
    return { passed, res };
  };
  assert.equal(call('1.1.1.1').passed, true);
  assert.equal(call('1.1.1.1').passed, true);
  const blocked = call('1.1.1.1');
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.ok(blocked.res.headers['Retry-After']);

  for (let i = 0; i < 10001; i++) {
    call(`10.0.${Math.floor(i / 250)}.${i % 250}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(call('1.1.1.1').passed, true, 'the window passed, and old entries were cleaned up');
});

test('LiveFeed: an event for a message that no longer exists sends nothing', async () => {
  const db = accessDatabase();
  const live = new LiveEvents();
  const access = { canReadChannel: async () => true, getVisibleChannels: async () => [] };
  const feed = new LiveFeed({ live, database: db, access, presenter: new MessagePresenter(db), attachments: { prepare: async () => {} }, sessions: { read: () => ({}) } });
  const written = [];
  const listeners = {};
  const res = { set: () => {}, flushHeaders: () => {}, write: (text) => written.push(text), end: () => {} };
  const req = { user: { userId: 'u1' }, on: (name, fn) => (listeners[name] = fn) };
  feed.open(req, res, { id: 'c1', guildId: 'g1' });
  live.created('c1', 'missing');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(written, [': connected\n\n']);
  listeners.close();
});

test('WebServer: crashes inside a route answer "Something went wrong" without leaking details', async () => {
  const db = newDatabase();
  const sessions = new SessionManager(db, { secureCookies: false });
  const broken = { get router() { const router = Router(); router.get('/boom', () => { throw new Error('secret internal detail'); }); return router; } };
  const server = new WebServer({ host: '127.0.0.1', port: 0, publicUrl: 'http://localhost', sessions, authRoutes: broken, apiRoutes: broken });
  const { port } = await server.start();
  const quiet = quietErrors();
  const response = await fetch(`http://127.0.0.1:${port}/auth/boom`);
  quiet.restore();
  const body = await response.text();
  await server.stop();
  await server.stop();

  assert.equal(response.status, 500);
  assert.equal(body.includes('secret internal detail'), false);
  assert.match(quiet.errors[0], /request failed: secret internal detail/, 'the detail only goes to the server log');
});

test('AuthRoutes: a correct login creates a working session; a failing one does not', async () => {
  const db = newDatabase();
  const sessions = new SessionManager(db, { secureCookies: false });
  let failLogin = false;
  const oauth = {
    authorizeUrl: (state) => `/auth/callback?code=c&state=${state}`,
    fetchUser: async () => {
      if (failLogin) {
        throw new Error('Discord said no');
      }
      return { id: '100000000000000001', username: 'jas' };
    },
  };
  const apiRoutes = { get router() { const router = Router(); router.use((req, res, next) => sessions.requireLogin(req, res, next)); router.get('/me', (req, res) => res.json(req.user)); return router; } };
  const server = new WebServer({ host: '127.0.0.1', port: 0, publicUrl: 'http://localhost', sessions, authRoutes: new AuthRoutes({ oauth, sessions, publicUrl: 'http://localhost' }), apiRoutes });
  const { port } = await server.start();
  const base = `http://127.0.0.1:${port}`;
  try {
    await checkLoginFlow(base, (value) => (failLogin = value), db);
  } finally {
    await server.stop();
  }
});

async function checkLoginFlow(base, setFailLogin, db) {
  const loginAndFollow = async (cookie = '') => {
    const start = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    const stateCookie = start.headers.get('set-cookie').split(';')[0];
    return fetch(base + start.headers.get('location'), { redirect: 'manual', headers: { cookie: [stateCookie, cookie].filter(Boolean).join('; ') } });
  };
  const sessionCookieOf = (response) => {
    const sessionCookies = response.headers.getSetCookie().filter((cookie) => cookie.startsWith('archive_session='));
    assert.equal(sessionCookies.length, 1, 'exactly one session cookie instruction');
    assert.match(sessionCookies[0], /HttpOnly/i);
    assert.match(sessionCookies[0], /SameSite=Lax/i);
    return sessionCookies[0].split(';')[0];
  };

  const first = await loginAndFollow();
  assert.equal(first.headers.get('location'), '/app');
  const firstCookie = sessionCookieOf(first);
  const me = await (await fetch(`${base}/api/me`, { headers: { cookie: firstCookie } })).json();
  assert.equal(me.username, 'jas');

  const second = await loginAndFollow(firstCookie);
  const secondCookie = sessionCookieOf(second);
  assert.notEqual(secondCookie, firstCookie, 'a new login always gets a brand-new token');
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: firstCookie } })).status, 401, 'the old session is gone');
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: secondCookie } })).status, 200);

  setFailLogin(true);
  const quiet = quietErrors();
  const failure = await loginAndFollow();
  quiet.restore();
  assert.equal(failure.headers.get('location'), '/?error=login');
  assert.match(quiet.errors[0], /login failed: Discord said no/);
}

test('buildWebServer: everything is wired together, and the API waits for the bot', async () => {
  const db = newDatabase();
  const config = {
    publicUrl: 'http://localhost:3000', webHost: '127.0.0.1', webPort: 0,
    discordClientId: 'id', discordClientSecret: 'secret',
  };
  const client = { isReady: () => false, guilds: { cache: new Map() }, rest: { post: async () => ({ refreshed_urls: [] }) } };
  const server = buildWebServer({
    config,
    database: db,
    live: new LiveEvents(),
    access: new AccessControl(client, db),
    attachments: new AttachmentLinks(client, db),
    oauth: new DiscordOAuth({ clientId: config.discordClientId, clientSecret: config.discordClientSecret, redirectUri: `${config.publicUrl}/auth/callback` }),
    landingPage: 'index.html',
  });
  const { port } = await server.start();

  const token = randomBytes(32).toString('base64url');
  db.createSession(hash(token), { id: '100000000000000001', username: 'jas' }, Date.now() + 60 * 1000);
  const cookie = `archive_session=${token}`;
  const me = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { cookie } });
  const guilds = await fetch(`http://127.0.0.1:${port}/api/guilds`, { headers: { cookie } });
  const login = await fetch(`http://127.0.0.1:${port}/auth/login`, { redirect: 'manual' });
  await server.stop();

  assert.equal(me.status, 200);
  assert.equal(guilds.status, 503, 'the bot is not connected yet');
  assert.match(login.headers.get('location'), /redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fauth%2Fcallback/);
});

test('Database: a damaged permission snapshot is treated as "no snapshot" instead of crashing', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { rmSync } = await import('node:fs');
  const path = `${tmpdir()}/archive-snapshot-${Date.now()}.db`;
  const key = randomBytes(32).toString('base64');
  const db = new ArchiveDatabase(path, new Encryptor(key));
  db.saveGuild({ id: 'g1', name: 'S' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0, permissionOverwrites: [] });
  db.close();

  const raw = new DatabaseSync(path);
  raw.exec("UPDATE channels SET permission_snapshot = '{broken json' WHERE id = 'c1'");
  raw.close();

  const reopened = new ArchiveDatabase(path, new Encryptor(key));
  assert.equal(reopened.getChannels('g1')[0].permissionOverwrites, null);
  reopened.close();
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(path + suffix, { force: true });
  }
});

test('SearchEngine: finds text inside the boxes of other bots', async () => {
  const db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: 'g1', name: 'Server' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  const card = { color: null, author: null, title: null, url: null, text: 'Removed role Janitor', fields: [], footer: null };
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: '', createdAt: 1, cards: [card] });
  const result = await new SearchEngine(db).search('g1', 'janitor', db.getChannels('g1'));
  assert.deepEqual(result.ids, ['m1']);
  db.close();
});
