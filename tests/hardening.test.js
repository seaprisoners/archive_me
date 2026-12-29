import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { AccessControl } from '../src/web/AccessControl.js';
import { AnalyticsReport } from '../src/web/AnalyticsReport.js';
import { MessageArchiver } from '../src/bot/MessageArchiver.js';
import { HistoryImporter } from '../src/bot/HistoryImporter.js';
import { ProfilePictures } from '../src/bot/ProfilePictures.js';
import { homeConnection } from '../src/web/security.js';
import { WebServer } from '../src/web/WebServer.js';
import { SessionManager } from '../src/web/SessionManager.js';
import { Router } from 'express';

function newDatabase() {
  return new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
}

test('privacy: someone who used /forget-me is never saved again, not even as a moderator', () => {
  const db = newDatabase();
  db.forgetUser('100000000000000001');
  db.saveUser({ id: '100000000000000001', username: 'gone' });
  assert.equal(db.getUser('100000000000000001'), null);
  db.close();
});

test('AccessControl: a non-member is only looked up on Discord once every 30 seconds', async () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  let lookups = 0;
  const client = {
    isReady: () => true,
    guilds: {
      cache: new Map([['g1', {
        members: {
          fetch: async () => {
            lookups = lookups + 1;
            throw new Error('Unknown Member');
          },
        },
      }]]),
    },
  };
  const access = new AccessControl(client, db);
  for (let i = 0; i < 10; i++) {
    await access.getRole('g1', 'stranger');
  }
  assert.equal(lookups, 1);
  db.close();
});

test('AnalyticsReport: the same report is reused for a minute instead of being counted again', () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'hi', createdAt: 1 });
  const report = new AnalyticsReport(db);
  const channels = [{ id: 'c1', name: 'general' }];

  const first = report.build('g1', channels, 0);
  db.saveMessage({ id: 'm2', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'hi again', createdAt: 2 });
  assert.equal(report.build('g1', channels, 0).totalMessages, first.totalMessages);
  assert.equal(report.build('g1', channels, 60).totalMessages, 2, 'a different time zone is a different report');
  db.close();
});

test('MessageArchiver: edits and reactions in channels that are not archived never ask Discord for anything', async () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  const archiver = new MessageArchiver(db);
  let fetches = 0;
  const partialMessage = {
    id: 'm1',
    channelId: 'c1',
    partial: true,
    fetch: async () => {
      fetches = fetches + 1;
      throw new Error('should not be called');
    },
  };
  const partialReaction = { partial: true, message: { id: 'm1', channelId: 'c1' }, fetch: partialMessage.fetch };

  assert.equal(await archiver.update(partialMessage), false);
  await archiver.updateReaction(partialReaction);
  assert.equal(fetches, 0);
  db.close();
});

test('WebServer: HTTPS sites tell browsers to always use HTTPS', async () => {
  const db = newDatabase();
  const sessions = new SessionManager(db, { secureCookies: true });
  const empty = { get router() { return Router(); } };
  const server = new WebServer({ host: '127.0.0.1', port: 0, publicUrl: 'https://archive.example', sessions, authRoutes: empty, apiRoutes: empty });
  const { port } = await server.start();
  const response = await fetch(`http://127.0.0.1:${port}/privacy`);
  await server.stop();
  assert.match(response.headers.get('strict-transport-security'), /max-age=31536000/);
  db.close();
});

test('WebServer: behind Docker each visitor has their own speed limit, but only if that network is trusted', async () => {
  const db = newDatabase();
  const sessions = new SessionManager(db, { secureCookies: false });
  const empty = { get router() { return Router(); } };

  async function countBlocked(trustedProxy, addressFor) {
    const server = new WebServer({ host: '127.0.0.1', port: 0, trustedProxy, publicUrl: 'http://localhost', sessions, authRoutes: empty, apiRoutes: empty });
    const { port } = await server.start();
    let blocked = 0;
    for (let i = 0; i < 30; i++) {
      const response = await fetch(`http://127.0.0.1:${port}/auth/x`, { headers: { 'x-forwarded-for': addressFor(i) } });
      if (response.status === 429) {
        blocked = blocked + 1;
      }
    }
    await server.stop();
    return blocked;
  }

  const throughDocker = (i) => `203.0.113.${i}, 172.18.0.1`;
  const fakedAddress = (i) => `203.0.113.${i}, 198.51.100.7, 172.18.0.1`;
  assert.equal(await countBlocked(undefined, throughDocker), 10);
  assert.equal(await countBlocked('loopback, uniquelocal', throughDocker), 0);
  assert.equal(await countBlocked('loopback, uniquelocal', fakedAddress), 10, 'made up addresses do not help');
  db.close();
});

test('Encryptor: a stored value with a shortened security tag is refused', () => {
  const encryptor = new Encryptor(randomBytes(32).toString('base64'));
  const parts = encryptor.encrypt('secret').split(':');
  parts[2] = Buffer.from('short').toString('base64');
  assert.throws(() => encryptor.decrypt(parts.join(':')), /unknown format/);
});

test('HistoryImporter: messages sent while the bot was offline are found, even if a new one arrives first', async () => {
  const db = newDatabase();
  db.saveGuild({ id: 'g1', name: 'S' });
  const archiver = new MessageArchiver(db);
  const importer = new HistoryImporter(db, archiver, { sync: async () => {} });

  function discordMessage(number, channelId) {
    return {
      id: String(number),
      channelId: channelId,
      guildId: 'g1',
      content: `message ${number}`,
      createdTimestamp: number,
      author: { id: 'u1', username: 'someone' },
      attachments: new Map(),
      stickers: new Map(),
      embeds: [],
      inGuild: () => true,
    };
  }

  function discordChannel(id, numbers) {
    const fetch = async (options) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const page = new Map();
      for (const number of numbers) {
        if (options.after !== undefined && number > Number(options.after)) {
          page.set(String(number), discordMessage(number, id));
        }
      }
      return page;
    };
    return { id: id, messages: { fetch: fetch } };
  }

  for (const id of ['first', 'second']) {
    db.saveChannel({ id: id, guildId: 'g1', name: id, type: 0 });
    db.setChannelArchived(id, true);
    db.markHistoryComplete(id);
  }
  archiver.save(discordMessage(1, 'first'));
  archiver.save(discordMessage(10, 'second'));

  importer.enqueue(discordChannel('first', [1]));
  const finished = importer.enqueue(discordChannel('second', [10, 11, 12]));
  archiver.save(discordMessage(13, 'second'));
  await finished;

  assert.equal(db.getMessages('second').length, 4);
  db.close();
});

test('forget-me: the name is really gone from the database files, not just hidden', () => {
  const folder = mkdtempSync(join(tmpdir(), 'archive-forget-'));
  const path = join(folder, 'archive.db');
  const db = new ArchiveDatabase(path, new Encryptor(randomBytes(32).toString('base64')));
  db.saveUser({ id: 'u1', username: 'FORGET_THIS_NAME' });
  db.saveUser({ id: 'u2', username: 'someone_else' });
  db.forgetUser('u1');

  for (const file of readdirSync(folder)) {
    assert.equal(readFileSync(join(folder, file)).includes('FORGET_THIS_NAME'), false, file);
  }
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

test('ArchiveDatabase: a wrong encryption key is noticed before anything is saved with it', () => {
  const folder = mkdtempSync(join(tmpdir(), 'archive-key-'));
  const path = join(folder, 'archive.db');
  const rightKey = randomBytes(32).toString('base64');
  const db = new ArchiveDatabase(path, new Encryptor(rightKey));
  assert.equal(db.keyFits(), true, 'an empty archive accepts any key');
  db.saveGuild({ id: 'g1', name: 'S' });
  db.saveChannel({ id: 'c1', guildId: 'g1', name: 'general', type: 0 });
  db.saveMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: 'hi', createdAt: 1 });
  db.close();

  const wrong = new ArchiveDatabase(path, new Encryptor(randomBytes(32).toString('base64')));
  assert.equal(wrong.keyFits(), false);
  wrong.close();
  const right = new ArchiveDatabase(path, new Encryptor(rightKey));
  assert.equal(right.keyFits(), true);
  right.close();
  rmSync(folder, { recursive: true, force: true });
});

test('homeConnection: every address of one home internet connection counts as the same visitor', () => {
  assert.equal(homeConnection('203.0.113.9'), '203.0.113.9');
  assert.equal(homeConnection('2001:db8:1:2::1'), '2001:db8:1:2');
  assert.equal(homeConnection('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2');
  assert.equal(homeConnection('2001:db8::5:1:2:3'), '2001:db8:0:0');
  assert.notEqual(homeConnection('2001:db8:1:3::1'), homeConnection('2001:db8:1:2::1'));
});

test('SessionManager: two sites on one address use different cookies, locked to HTTPS when possible', () => {
  const db = newDatabase();
  const real = new SessionManager(db, { secureCookies: true });
  const other = new SessionManager(db, { secureCookies: true, appName: 'other' });
  const local = new SessionManager(db, { secureCookies: false });
  assert.equal(real.cookieName('session'), '__Host-archive_session');
  assert.equal(other.cookieName('session'), '__Host-other_session');
  assert.equal(local.cookieName('session'), 'archive_session');
  db.close();
});

test('ProfilePictures: asks Discord for every saved person, keeps the old picture when Discord does not know them', async () => {
  const db = newDatabase();
  db.saveUser({ id: 'u1', username: 'changed', avatarHash: 'old' });
  db.saveUser({ id: 'u2', username: 'left', avatarHash: 'kept' });
  let questions = 0;
  const client = {
    users: {
      fetch: async (userId) => {
        questions = questions + 1;
        if (userId === 'u2') {
          throw new Error('Unknown User');
        }
        return { id: userId, avatar: 'new' };
      },
    },
  };
  const pictures = new ProfilePictures(client, db);
  await pictures.refreshIfDue();
  await pictures.refreshIfDue();

  assert.equal(db.getUser('u1').avatarHash, 'new');
  assert.equal(db.getUser('u2').avatarHash, 'kept');
  assert.equal(questions, 2, 'only once a day');
  db.close();
});
