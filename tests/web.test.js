import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { WebServer } from '../src/web/WebServer.js';
import { SessionManager } from '../src/web/SessionManager.js';
import { MessagePresenter } from '../src/web/MessagePresenter.js';
import { SearchEngine } from '../src/web/SearchEngine.js';
import { AuthRoutes } from '../src/web/routes/AuthRoutes.js';
import { ApiRoutes } from '../src/web/routes/ApiRoutes.js';
import { ModerationRoutes } from '../src/web/routes/ModerationRoutes.js';
import { BackupRoutes } from '../src/web/routes/BackupRoutes.js';
import { ServerBackup } from '../src/web/backup/ServerBackup.js';
import { AnalyticsReport } from '../src/web/AnalyticsReport.js';
import { LiveFeed } from '../src/web/LiveFeed.js';
import { LiveEvents } from '../src/LiveEvents.js';

const PUBLIC_URL = 'http://localhost:3000';
const ALICE = '100000000000000001';
const BOB = '100000000000000002';
const GUILD = '200000000000000001';
const GENERAL = '300000000000000001';
const SECRET = '300000000000000002';
const OWNER = '100000000000000003';
const NAMES = { [ALICE]: 'alice', [BOB]: 'bob', [OWNER]: 'owner' };

let db;
let server;
let baseUrl;
let visibleTo;
let adminIds;
let live;
let whilePreparing;

const hash = (token) => createHash('sha256').update(token).digest('hex');

function loginAs(user, expiresAt = Date.now() + 60 * 1000) {
  const token = randomBytes(32).toString('base64url');
  db.createSession(hash(token), { id: user, username: NAMES[user] }, expiresAt);
  return `archive_session=${token}`;
}

function listFor(table, userId) {
  if (table[userId] === undefined) {
    return [];
  }
  return table[userId];
}

const fakeAccess = {
  isReady: true,
  getGuildIds: async (userId) => {
    if (visibleTo[userId]) {
      return [GUILD];
    }
    return [];
  },
  getVisibleChannels: async (guildId, userId) => {
    const allowed = listFor(visibleTo, userId);
    return db.getChannels(guildId).filter((channel) => allowed.includes(channel.id));
  },
  canReadChannel: async (channelId, userId) => listFor(visibleTo, userId).includes(channelId),
  getRole: async (guildId, userId) => ({
    isMember: Boolean(visibleTo[userId]),
    isAdmin: adminIds.has(userId),
    isOwner: userId === OWNER,
  }),
};

const fakeOAuth = {
  authorizeUrl: (state) => `https://discord.com/oauth2/authorize?scope=identify&state=${state}`,
  fetchUser: async () => {
    throw new Error('should not be called');
  },
};

beforeEach(async () => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: GUILD, name: 'Server' });
  db.saveChannel({ id: GENERAL, guildId: GUILD, name: 'general', type: 0 });
  db.saveChannel({ id: SECRET, guildId: GUILD, name: 'admins', type: 0 });
  db.setChannelArchived(GENERAL, true);
  db.setChannelArchived(SECRET, true);
  db.saveUser({ id: ALICE, username: 'alice' });
  db.saveUser({ id: BOB, username: 'bob' });
  db.saveMessage({ id: '400000000000000001', channelId: GENERAL, guildId: GUILD, authorId: ALICE, content: 'hello from alice', createdAt: 1 });
  db.saveMessage({ id: '400000000000000002', channelId: GENERAL, guildId: GUILD, authorId: BOB, content: 'hello from bob', createdAt: 2 });
  db.saveMessage({ id: '400000000000000003', channelId: SECRET, guildId: GUILD, authorId: BOB, content: 'secret admin hello', createdAt: 3 });

  visibleTo = { [ALICE]: [GENERAL], [BOB]: [GENERAL, SECRET], [OWNER]: [GENERAL, SECRET] };
  adminIds = new Set([BOB, OWNER]);
  live = new LiveEvents();

  const sessions = new SessionManager(db, { secureCookies: false });
  const presenter = new MessagePresenter(db);
  whilePreparing = async () => {};
  const attachments = { prepare: () => whilePreparing() };
  server = new WebServer({
    host: '127.0.0.1',
    port: 0,
    publicUrl: PUBLIC_URL,
    landingPage: 'index.html',
    sessions,
    authRoutes: new AuthRoutes({ oauth: fakeOAuth, sessions, publicUrl: PUBLIC_URL }),
    apiRoutes: new ApiRoutes({
      database: db,
      sessions,
      access: fakeAccess,
      presenter,
      attachments,
      search: new SearchEngine(db),
      liveFeed: new LiveFeed({ live, database: db, access: fakeAccess, presenter, attachments, sessions }),
      moderation: new ModerationRoutes({ database: db, access: fakeAccess, presenter, attachments, live }),
      analytics: new AnalyticsReport(db),
      stickers: { get: async (id) => {
        if (id === '700000000000000001') {
          return '{"layers":[]}';
        }
        return null;
      } },
      backup: new BackupRoutes({ database: db, access: fakeAccess, backup: new ServerBackup({ database: db, presenter, attachments }) }),
    }),
  });
  const { port } = await server.start();
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await server.stop();
  db.close();
});

function request(path, options) {
  let settings = {};
  if (options !== undefined) {
    settings = options;
  }
  let method = 'GET';
  if (settings.method) {
    method = settings.method;
  }

  const headers = {};
  if (settings.cookie) {
    headers.cookie = settings.cookie;
  }
  if (settings.origin) {
    headers.origin = settings.origin;
  }
  const init = { method: method, redirect: 'manual', headers: headers };
  if (settings.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(settings.body);
  }
  return fetch(baseUrl + path, init);
}

const eraseAs = (user, messageId) =>
  request(`/api/deleted/${messageId}/erase`, { cookie: loginAs(user), method: 'POST', origin: PUBLIC_URL });

test('every response has the security headers', async () => {
  const response = await request('/');
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self' https:\/\/cdn\.discordapp\.com;/, 'needed to download profile pictures');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'same-origin');
  assert.equal(response.headers.get('x-powered-by'), null);
});

test('the app page redirects to the landing page when logged out', async () => {
  const response = await request('/app');
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/');
});

test('the API refuses requests without a valid login', async () => {
  assert.equal((await request('/api/me')).status, 401);
  assert.equal((await request('/api/me', { cookie: 'archive_session=made-up-token' })).status, 401);
  assert.equal((await request('/api/me', { cookie: loginAs(ALICE, Date.now() - 1) })).status, 401);
});

test('a logged-in user gets their own profile', async () => {
  const me = await (await request('/api/me', { cookie: loginAs(ALICE) })).json();
  assert.equal(me.id, ALICE);
  assert.match(me.avatarUrl, /^https:\/\/cdn\.discordapp\.com\//);
});

test('users only see channels their roles allow', async () => {
  const alice = await (await request(`/api/guilds/${GUILD}/channels`, { cookie: loginAs(ALICE) })).json();
  assert.deepEqual(alice.channels.map((channel) => channel.name), ['general']);

  const bob = await (await request(`/api/guilds/${GUILD}/channels`, { cookie: loginAs(BOB) })).json();
  assert.deepEqual(bob.channels.map((channel) => channel.name).sort(), ['admins', 'general']);
});

test('reading a channel you cannot see looks exactly like it does not exist', async () => {
  const hidden = await request(`/api/channels/${SECRET}/messages`, { cookie: loginAs(ALICE) });
  const missing = await request('/api/channels/399999999999999999/messages', { cookie: loginAs(ALICE) });
  assert.equal(hidden.status, 404);
  assert.equal(missing.status, 404);
  assert.deepEqual(await hidden.json(), await missing.json());
});

test('messages come back decrypted for allowed channels', async () => {
  const data = await (await request(`/api/channels/${GENERAL}/messages`, { cookie: loginAs(ALICE) })).json();
  assert.deepEqual(data.messages.map((message) => message.content), ['hello from alice', 'hello from bob']);
});

test('malformed IDs and parameters are rejected', async () => {
  const cookie = loginAs(ALICE);
  assert.equal((await request("/api/channels/1' OR '1'='1/messages", { cookie })).status, 400);
  assert.equal((await request(`/api/channels/${GENERAL}/messages?before=abc`, { cookie })).status, 400);
  assert.equal((await request('/api/guilds/../channels', { cookie })).status, 404);
});

test('erasing requires a request from this website (CSRF protection)', async () => {
  db.moveDeletedOnDiscord('400000000000000001');
  const cookie = loginAs(OWNER);
  const path = '/api/deleted/400000000000000001/erase';
  assert.equal((await request(path, { cookie, method: 'POST' })).status, 403);
  assert.equal((await request(path, { cookie, method: 'POST', origin: 'https://evil.example' })).status, 403);
  assert.equal((await request(path, { cookie, method: 'POST', origin: PUBLIC_URL })).status, 204);
});

test('only the owner can see and erase deleted messages', async () => {
  db.moveDeletedOnDiscord('400000000000000001', 1);
  db.moveDeletedOnDiscord('400000000000000002', 2);
  db.moveDeletedOnDiscord('400000000000000003', 3);

  assert.equal((await request(`/api/guilds/${GUILD}/deleted`, { cookie: loginAs(BOB) })).status, 404);
  assert.equal((await eraseAs(BOB, '400000000000000001')).status, 404);

  const page = await (await request(`/api/guilds/${GUILD}/deleted`, { cookie: loginAs(OWNER) })).json();
  assert.equal(page.messages.length, 3);

  assert.equal((await eraseAs(OWNER, '400000000000000002')).status, 204);
  assert.equal(db.getMessageOwner('400000000000000002'), null, 'erased for good');
});

test('messages that are not deleted cannot be erased', async () => {
  const response = await eraseAs(OWNER, '400000000000000001');
  assert.equal(response.status, 404);
  assert.ok(db.getMessage('400000000000000001'));
});

test('the channel list tells the page what you are allowed to do', async () => {
  const alice = await (await request(`/api/guilds/${GUILD}/channels`, { cookie: loginAs(ALICE) })).json();
  const owner = await (await request(`/api/guilds/${GUILD}/channels`, { cookie: loginAs(OWNER) })).json();
  assert.deepEqual(alice.you, { isOwner: false });
  assert.deepEqual(owner.you, { isOwner: true });
});

test('"delete all my data" removes the data and logs the user out', async () => {
  const cookie = loginAs(ALICE);
  const response = await request('/api/me/forget', { cookie, method: 'POST', origin: PUBLIC_URL });
  assert.equal(response.status, 204);
  assert.equal(db.getMessage('400000000000000001'), null);
  assert.equal(db.isOptedOut(ALICE), true);
  assert.equal((await request('/api/me', { cookie })).status, 401);
});

test('search only finds messages in channels you can see', async () => {
  const alice = await (await request(`/api/guilds/${GUILD}/search?q=hello`, { cookie: loginAs(ALICE) })).json();
  assert.equal(alice.total, 2);
  assert.ok(alice.messages.every((message) => message.channelName === 'general'));

  const bob = await (await request(`/api/guilds/${GUILD}/search?q=hello`, { cookie: loginAs(BOB) })).json();
  assert.equal(bob.total, 3);
});

test('search filters work and unknown filters match nothing', async () => {
  const cookie = loginAs(BOB);
  const fromAlice = await (await request(`/api/guilds/${GUILD}/search?q=${encodeURIComponent('from: alice')}`, { cookie })).json();
  assert.equal(fromAlice.total, 1);

  const inAdmins = await (await request(`/api/guilds/${GUILD}/search?q=${encodeURIComponent('in: admins')}`, { cookie })).json();
  assert.equal(inAdmins.total, 1);

  const trick = await (await request(`/api/guilds/${GUILD}/search?q=${encodeURIComponent('has: constructor')}`, { cookie })).json();
  assert.equal(trick.total, 0);
});

test('login starts with a random state and only asks Discord for "identify"', async () => {
  const response = await request('/auth/login');
  assert.equal(response.status, 302);
  assert.match(response.headers.get('location'), /scope=identify&state=[\w-]{20,}/);
  assert.match(response.headers.get('set-cookie'), /archive_state=.*HttpOnly/i);
});

test('a login callback with a wrong or missing state is refused', async () => {
  const noState = await request('/auth/callback?code=abc');
  assert.equal(noState.headers.get('location'), '/?error=login');

  const wrongState = await request('/auth/callback?code=abc&state=attacker', { cookie: 'archive_state=real-state' });
  assert.equal(wrongState.headers.get('location'), '/?error=login');
});

test('logout needs a same-site request and ends the session', async () => {
  const cookie = loginAs(ALICE);
  assert.equal((await request('/auth/logout', { cookie, method: 'POST' })).status, 403);
  assert.equal((await request('/auth/logout', { cookie, method: 'POST', origin: PUBLIC_URL })).status, 303);
  assert.equal((await request('/api/me', { cookie })).status, 401);
});

test('the auth routes are rate limited', async () => {
  let last;
  for (let i = 0; i < 21; i++) {
    last = await request('/auth/login');
  }
  assert.equal(last.status, 429);
});

test('server files outside the public folder cannot be downloaded', async () => {
  for (const path of ['/../config.js', '/%2e%2e/config.js', '/WebServer.js', '/.env']) {
    assert.equal((await request(path)).status, 404, path);
  }
});

const TIMEOUT = Symbol('timeout');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openStream(path, cookie) {
  const controller = new AbortController();
  const response = await fetch(baseUrl + path, { headers: { cookie }, signal: controller.signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let pending = null;

  const next = async (timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const match = buffer.match(/data: (.*)\n\n/);
      if (match) {
        buffer = buffer.slice(match.index + match[0].length);
        return JSON.parse(match[1]);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return null;
      }
      if (pending === null) {
        pending = reader.read().catch(() => ({ done: true }));
      }
      const result = await Promise.race([pending, sleep(remaining).then(() => TIMEOUT)]);
      if (result === TIMEOUT) {
        return null;
      }
      pending = null;
      if (result.done) {
        return 'closed';
      }
      buffer = buffer + decoder.decode(result.value);
    }
  };
  return { response, next, close: () => controller.abort() };
}

test('live: new, edited and deleted messages are pushed to viewers of that channel', async () => {
  const stream = await openStream(`/api/channels/${GENERAL}/live`, loginAs(ALICE));
  assert.equal(stream.response.status, 200);
  assert.match(stream.response.headers.get('content-type'), /text\/event-stream/);

  db.saveMessage({ id: '400000000000000010', channelId: GENERAL, guildId: GUILD, authorId: BOB, content: 'live hello', createdAt: 10 });
  live.created(GENERAL, '400000000000000010');
  const created = await stream.next();
  assert.equal(created.type, 'created');
  assert.equal(created.message.content, 'live hello');

  db.editMessage('400000000000000010', 'live hello (edited)', 11);
  live.updated(GENERAL, '400000000000000010');
  assert.equal((await stream.next()).message.content, 'live hello (edited)');

  live.deleted(GENERAL, '400000000000000010');
  assert.deepEqual(await stream.next(), { type: 'deleted', messageId: '400000000000000010' });
  stream.close();
});

test('live: events from other channels are never sent', async () => {
  const stream = await openStream(`/api/channels/${GENERAL}/live`, loginAs(ALICE));
  live.created(SECRET, '400000000000000003');
  assert.equal(await stream.next(300), null);
  stream.close();
});

test('live: you cannot listen to a channel you cannot see', async () => {
  const stream = await openStream(`/api/channels/${SECRET}/live`, loginAs(ALICE));
  assert.equal(stream.response.status, 404);
  stream.close();
});

test('live: the stream stops as soon as you log out or lose access', async () => {
  const cookie = loginAs(ALICE);
  const stream = await openStream(`/api/channels/${GENERAL}/live`, cookie);
  await request('/auth/logout', { cookie, method: 'POST', origin: PUBLIC_URL });
  live.created(GENERAL, '400000000000000001');
  assert.equal(await stream.next(), 'closed');

  const second = await openStream(`/api/channels/${GENERAL}/live`, loginAs(ALICE));
  visibleTo[ALICE] = [];
  live.created(GENERAL, '400000000000000001');
  assert.equal(await second.next(), 'closed');
});

test('live: one user cannot open unlimited connections', async () => {
  const cookie = loginAs(ALICE);
  const streams = [];
  for (let i = 0; i < 5; i++) {
    streams.push(await openStream(`/api/channels/${GENERAL}/live`, cookie));
  }
  const extra = await openStream(`/api/channels/${GENERAL}/live`, cookie);
  assert.equal(extra.response.status, 429);
  streams.forEach((stream) => stream.close());
  extra.close();
});

test('the drawings of the first page are served', async () => {
  const html = await (await request('/')).text();
  const drawings = html.match(/\/drawings\/[a-z-]+\.webp/g);
  assert.equal(drawings.length, 4);
  for (const drawing of drawings) {
    const response = await request(drawing);
    assert.equal(response.status, 200, drawing);
    assert.equal(response.headers.get('content-type'), 'image/webp');
  }
});

test('the sticker player is served from our own server', async () => {
  const response = await request('/vendor/lottie.js');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
});

test('animated stickers come from our own server, and only for people who are logged in', async () => {
  const cookie = loginAs(ALICE);
  const found = await request('/api/stickers/700000000000000001', { cookie });
  assert.equal(found.status, 200);
  assert.match(found.headers.get('content-type'), /json/);
  assert.deepEqual(await found.json(), { layers: [] });
  assert.equal((await request('/api/stickers/700000000000000002', { cookie })).status, 404);
  assert.equal((await request('/api/stickers/..%2Fsecret', { cookie })).status, 400);
  assert.equal((await request('/api/stickers/700000000000000001')).status, 401);
});

test('the server list only shows servers you are a member of', async () => {
  const alice = await (await request('/api/guilds', { cookie: loginAs(ALICE) })).json();
  assert.deepEqual(alice, [{ id: GUILD, name: 'Server', iconUrl: null }]);
  visibleTo[ALICE] = undefined;
  const outsider = await (await request('/api/guilds', { cookie: loginAs(ALICE) })).json();
  assert.deepEqual(outsider, []);
});

test('analytics: only counts channels you can see, and refuses hidden channels and bad input', async () => {
  const cookie = loginAs(ALICE);
  const all = await (await request(`/api/guilds/${GUILD}/analytics?channel=all&tz=-60`, { cookie })).json();
  assert.equal(all.totalMessages, 2, 'the admin channel message is not counted for alice');
  assert.deepEqual(all.topChannels.map((channel) => channel.name), ['general']);

  assert.equal((await request(`/api/guilds/${GUILD}/analytics?channel=${SECRET}`, { cookie })).status, 404);
  assert.equal((await request(`/api/guilds/${GUILD}/analytics?tz=abc`, { cookie })).status, 400);
  assert.equal((await request(`/api/guilds/${GUILD}/analytics?tz=9999`, { cookie })).status, 400);
  assert.equal((await request(`/api/guilds/${GUILD}/analytics?channel=${GENERAL}&channel=${SECRET}`, { cookie })).status, 404);
  assert.equal((await request('/api/guilds/nope/analytics', { cookie })).status, 400);

  const bob = await (await request(`/api/guilds/${GUILD}/analytics`, { cookie: loginAs(BOB) })).json();
  assert.equal(bob.totalMessages, 3);
  visibleTo[ALICE] = [];
  assert.equal((await request(`/api/guilds/${GUILD}/analytics`, { cookie })).status, 404);
});

function addManyMessages(count) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const id = String(500000000000000100n + BigInt(i));
    db.saveMessage({ id: id, channelId: GENERAL, guildId: GUILD, authorId: ALICE, content: `message ${i}`, createdAt: 100 + i });
    ids.push(id);
  }
  return ids;
}

test('jump: "around" returns the message with 25 older and 25 newer ones, oldest first', async () => {
  const ids = addManyMessages(60);
  const target = ids[30];
  const data = await (await request(`/api/channels/${GENERAL}/messages?around=${target}`, { cookie: loginAs(ALICE) })).json();

  assert.equal(data.messages.length, 51);
  assert.equal(data.messages[25].id, target);
  assert.equal(data.messages[0].content, 'message 5');
  assert.equal(data.messages[50].content, 'message 55');
  assert.equal(data.hasMore, true);
  assert.equal(data.hasNewer, true);
});

test('jump: "after" loads newer messages until the newest one', async () => {
  addManyMessages(60);
  const data = await (await request(`/api/channels/${GENERAL}/messages?after=155`, { cookie: loginAs(ALICE) })).json();
  assert.deepEqual(data.messages.map((message) => message.content), ['message 56', 'message 57', 'message 58', 'message 59']);
  assert.equal(data.hasNewer, false);
  assert.equal(data.hasMore, false);
});

test('jump: you can only jump to messages that are in that channel and that you may see', async () => {
  const alice = loginAs(ALICE);
  const bob = loginAs(BOB);
  assert.equal((await request(`/api/channels/${SECRET}/messages?around=400000000000000003`, { cookie: alice })).status, 404);
  assert.equal((await request(`/api/channels/${GENERAL}/messages?around=400000000000000003`, { cookie: bob })).status, 404);
  assert.equal((await request(`/api/channels/${GENERAL}/messages?around=499999999999999999`, { cookie: bob })).status, 404);

  db.moveDeletedOnDiscord('400000000000000001');
  assert.equal((await request(`/api/channels/${GENERAL}/messages?around=400000000000000001`, { cookie: alice })).status, 404, 'deleted messages stay hidden');
});

test('jump: bad page requests are refused', async () => {
  const cookie = loginAs(ALICE);
  const bad = [
    'around=abc',
    'around=1',
    'after=abc',
    'after=',
    'before=1&after=2',
    'before=1&before=2',
    'after=Infinity',
  ];
  for (const query of bad) {
    const response = await request(`/api/channels/${GENERAL}/messages?${query}`, { cookie });
    assert.equal(response.status, 400, query);
  }
});

test('hardening: page files are only served at their real addresses, and code folders are not', async () => {
  assert.equal((await request('/app.html')).status, 404);
  assert.equal((await request('/index.html')).status, 404);
  assert.equal((await request('/css/../../config.js')).status, 404);
  assert.equal((await request('/js/..%2f..%2fconfig.js')).status, 404);
  assert.equal((await request('/package.json')).status, 404);
  assert.equal((await request('/css/base.css')).status, 200);
  assert.equal((await request('/js/app.js')).status, 200);
});

test('hardening: request bodies are never read, so broken or huge ones do nothing', async () => {
  db.moveDeletedOnDiscord('400000000000000001');
  for (const body of ['{"reason": ', JSON.stringify({ reason: 'x'.repeat(5000) })]) {
    const answer = await fetch(`${baseUrl}/api/deleted/400000000000000001/erase`, {
      method: 'POST',
      headers: { cookie: loginAs(BOB), origin: PUBLIC_URL, 'content-type': 'application/json' },
      body: body,
    });
    assert.equal(answer.status, 404);
  }
  assert.equal(db.getDeletedMessages(GUILD, 10).length, 1);
});

test('hardening: when the same cookie name is sent twice, only the first one counts', async () => {
  const response = await request('/api/me', { cookie: `archive_session=not-a-real-token; ${loginAs(ALICE)}` });
  assert.equal(response.status, 401);
});

test('hardening: search and analytics have their own per-person speed limit', async () => {
  const cookie = loginAs(ALICE);
  let searchStatus = 0;
  for (let i = 0; i < 11; i++) {
    searchStatus = (await request(`/api/guilds/${GUILD}/search?q=hello`, { cookie })).status;
  }
  assert.equal(searchStatus, 429);

  let analyticsStatus = 0;
  for (let i = 0; i < 11; i++) {
    analyticsStatus = (await request(`/api/guilds/${GUILD}/analytics`, { cookie })).status;
  }
  assert.equal(analyticsStatus, 429);

  assert.equal((await request(`/api/guilds/${GUILD}/search?q=hello`, { cookie: loginAs(BOB) })).status, 200, 'other people are not affected');
});

test('hardening: live streams are also limited per internet address, not only per person', async () => {
  const people = ['100000000000000011', '100000000000000012', '100000000000000013', '100000000000000014', '100000000000000015'];
  const streams = [];
  for (const person of people) {
    visibleTo[person] = [GENERAL];
    NAMES[person] = 'extra';
  }
  for (let i = 0; i < 4; i++) {
    const cookie = loginAs(people[i]);
    for (let j = 0; j < 5; j++) {
      const stream = await openStream(`/api/channels/${GENERAL}/live`, cookie);
      assert.equal(stream.response.status, 200);
      streams.push(stream);
    }
  }
  const tooMany = await openStream(`/api/channels/${GENERAL}/live`, loginAs(people[4]));
  assert.equal(tooMany.response.status, 429);
  for (const stream of streams) {
    stream.close();
  }
  tooMany.close();
});

test('deleted messages: more than 100 messages can all be reached', async () => {
  const ids = [];
  for (let i = 0; i < 130; i++) {
    const id = String(500000000000000000n + BigInt(i));
    ids.push(id);
    db.saveMessage({ id: id, channelId: GENERAL, guildId: GUILD, authorId: ALICE, content: 'purged', createdAt: 100 + i });
  }
  db.moveToDeleted(ids, { guildId: GUILD, reason: null });

  const cookie = loginAs(OWNER);
  const first = await (await request(`/api/guilds/${GUILD}/deleted`, { cookie })).json();
  assert.equal(first.messages.length, 100);
  assert.equal(first.hasMore, true);
  const second = await (await request(`/api/guilds/${GUILD}/deleted?before=${first.messages[99].id}`, { cookie })).json();
  assert.equal(second.messages.length, 30);
  assert.equal(second.hasMore, false);
  assert.equal((await request(`/api/guilds/${GUILD}/deleted?before=abc`, { cookie })).status, 400);
});

test('a channel that is erased while someone is loading it gives a 404, not a crash', async () => {
  for (const page of ['messages', 'pins']) {
    db.saveChannel({ id: SECRET, guildId: GUILD, name: 'admins', type: 0 });
    db.markChannelDeleted(SECRET);
    whilePreparing = async () => {
      db.eraseDeletedChannel(SECRET);
    };
    const response = await request(`/api/channels/${SECRET}/${page}`, { cookie: loginAs(BOB) });
    assert.equal(response.status, 404, page);
  }
});
