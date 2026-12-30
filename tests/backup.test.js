import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import { Writable } from 'node:stream';
import { Encryptor } from '../src/security/Encryptor.js';
import { ArchiveDatabase } from '../src/database/ArchiveDatabase.js';
import { MessagePresenter } from '../src/web/MessagePresenter.js';
import { AttachmentLinks } from '../src/web/AttachmentLinks.js';
import { ServerBackup } from '../src/web/backup/ServerBackup.js';
import { ZipWriter } from '../src/web/backup/ZipWriter.js';
import { formatText } from '../src/web/backup/BackupText.js';

const ALICE = '100000000000000001';
const GUILD = '200000000000000001';
const GENERAL = '300000000000000001';
const GONE = '300000000000000002';
const OTHER_GUILD = '200000000000000002';
const OTHER = '300000000000000003';
const originalFetch = globalThis.fetch;

let db;
let requested;

function save(id, channelId, content, extra) {
  const message = { id: id, channelId: channelId, guildId: GUILD, authorId: ALICE, content: content, createdAt: 1000 };
  Object.assign(message, extra);
  db.saveMessage(message);
}

beforeEach(() => {
  db = new ArchiveDatabase(':memory:', new Encryptor(randomBytes(32).toString('base64')));
  db.saveGuild({ id: GUILD, name: 'My <Server>' });
  db.saveGuild({ id: OTHER_GUILD, name: 'Other' });
  db.saveChannel({ id: GENERAL, guildId: GUILD, name: 'general', type: 0 });
  db.saveChannel({ id: GONE, guildId: GUILD, name: 'old', type: 0 });
  db.saveChannel({ id: OTHER, guildId: OTHER_GUILD, name: 'other', type: 0 });
  db.saveUser({ id: ALICE, username: 'alice', displayName: '<b>Alice</b>' });

  requested = [];
  globalThis.fetch = async (url) => {
    requested.push(url);
    if (url.includes('missing')) {
      return new Response('gone', { status: 404 });
    }
    return new Response('picture bytes', { headers: { 'content-type': 'image/png' } });
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  db.close();
});

function readZip(data) {
  const files = new Map();
  const end = data.length - 22;
  assert.equal(data.readUInt32LE(end), 0x06054b50);
  let position = data.readUInt32LE(end + 16);
  for (let i = 0; i < data.readUInt16LE(end + 10); i++) {
    assert.equal(data.readUInt32LE(position), 0x02014b50);
    const method = data.readUInt16LE(position + 10);
    const packedSize = data.readUInt32LE(position + 20);
    const nameLength = data.readUInt16LE(position + 28);
    const offset = data.readUInt32LE(position + 42);
    const name = data.toString('utf8', position + 46, position + 46 + nameLength);
    assert.equal(data.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + nameLength;
    let content = data.subarray(start, start + packedSize);
    if (method === 8) {
      content = inflateRawSync(content);
    }
    assert.equal(crc32(content), data.readUInt32LE(position + 16), name);
    files.set(name, content.toString());
    position = position + 46 + nameLength;
  }
  return files;
}

function collector() {
  const parts = [];
  const out = new Writable({
    highWaterMark: 10,
    write: (chunk, encoding, done) => {
      parts.push(chunk);
      setImmediate(done);
    },
  });
  return { out: out, parts: parts };
}

async function makeBackup() {
  const target = collector();
  const backup = new ServerBackup({
    database: db,
    presenter: new MessagePresenter(db),
    attachments: new AttachmentLinks(null, db),
  });
  await backup.write(db.getGuild(GUILD), 'UTC', target.out);
  return readZip(Buffer.concat(target.parts));
}

test('backup: has every message, also deleted ones, deleted channels and channels that are not archived anymore', async () => {
  for (let i = 0; i < 250; i++) {
    save(String(400000000000000000n + BigInt(i)), GENERAL, `number ${i}.`);
  }
  save('400000000000000900', GONE, 'from the old channel');
  db.markChannelDeleted(GONE);
  db.moveDeletedOnDiscord('400000000000000005');
  db.moveToDeleted(['400000000000000006'], { guildId: GUILD, reason: 'spam <3' });
  db.savePins(GENERAL, [{ messageId: '400000000000000007', pinnedAt: 5000 }]);

  const files = await makeBackup();
  const page = files.get(`channels/${GENERAL}.html`);
  for (let i = 0; i < 250; i++) {
    assert.equal(page.split(`number ${i}.`).length, 2, `message ${i} is in it once`);
  }
  assert.equal(page.split('Deleted on Discord on ').length, 3, 'two deleted messages');
  assert.ok(page.includes(' | spam &lt;3'));
  assert.ok(page.includes('Pinned on 01/01/1970'));
  assert.ok(page.includes('Exported 250 messages'));
  assert.ok(files.get(`channels/${GONE}.html`).includes('from the old channel'));
  assert.ok(files.get('index.html').includes('deleted on Discord'));
});

test('backup: has the boxes of other bots, without letting them add html', async () => {
  db.saveMessage({
    id: '400000000000000001', channelId: GENERAL, guildId: GUILD, authorId: '100000000000000001', content: '', createdAt: 1,
    cards: [{ color: 0x00ff00, author: null, title: null, url: null, text: 'Removed <b>role</b> `Janitor`', fields: [], footer: 'Dyno' }],
  });
  const page = (await makeBackup()).get(`channels/${GENERAL}.html`);
  assert.ok(page.includes('border-left-color: #00ff00'));
  assert.ok(page.includes('Removed &lt;b&gt;role&lt;/b&gt; <code class="inline-code">Janitor</code>'));
});

test('backup: never has messages of another server', async () => {
  save('400000000000000001', GENERAL, 'mine');
  save('400000000000000002', OTHER, 'not yours', { guildId: OTHER_GUILD });
  const files = await makeBackup();
  for (const content of files.values()) {
    assert.equal(content.includes('not yours'), false);
  }
  assert.equal(files.has(`channels/${OTHER}.html`), false);
});

test('backup: pictures are inside, files that are gone are marked, and other websites are never contacted', async () => {
  save('400000000000000001', GENERAL, 'look', {
    attachments: [
      { id: 'a1', filename: '../../cat "1".png', url: 'https://cdn.discordapp.com/attachments/1/cat.png', contentType: 'image/png' },
      { id: 'a2', filename: 'missing.png', url: 'https://cdn.discordapp.com/attachments/1/missing.png', contentType: 'image/png' },
      { id: 'a3', filename: 'evil.png', url: 'http://127.0.0.1:3000/secret', contentType: 'image/png' },
      { id: 'a4', filename: 'page.html', url: 'https://cdn.discordapp.com/attachments/1/page.html', contentType: 'text/html' },
    ],
  });
  const files = await makeBackup();
  const names = Array.from(files.keys()).filter((name) => name.startsWith('files/'));
  assert.equal(names.length, 3);
  for (const name of names) {
    assert.match(name, /^files\/\d+-[A-Za-z0-9._-]+$/);
  }
  assert.ok(names.some((name) => name.endsWith('page.html.txt')), 'a web page can not run from the backup');
  assert.ok(files.get(`channels/${GENERAL}.html`).includes('Not saved in this export'));
  assert.equal(requested.length, 4);
  for (const url of requested) {
    assert.ok(url.startsWith('https://cdn.discordapp.com/'), url);
  }
});

test('backup: tricky file names can not hide a web page', async () => {
  const names = ['a.html.', 'b.HTML...', 'c.xht', 'd.svg.', 'e.svgz', 'f.xsl', 'g.xhtml'];
  const attachments = [];
  for (const name of names) {
    attachments.push({ id: name, filename: name, url: `https://cdn.discordapp.com/attachments/1/${name}`, contentType: 'text/html' });
  }
  save('400000000000000001', GENERAL, 'files', { attachments: attachments });
  const files = await makeBackup();
  let count = 0;
  for (const name of files.keys()) {
    if (/-[a-g]\./.test(name)) {
      count = count + 1;
      assert.ok(name.endsWith('.txt'), name);
    }
  }
  assert.equal(count, names.length);
});

test('backup: names and messages can never become HTML', async () => {
  save('400000000000000001', GENERAL, '<script>alert(1)</script> https://x.at/"onmouseover="alert(2)');
  const files = await makeBackup();
  const page = files.get(`channels/${GENERAL}.html`);
  assert.equal(page.includes('<script'), false);
  assert.equal(page.includes('<b>Alice'), false);
  assert.equal(page.includes('"onmouseover='), false);
  assert.ok(page.includes("script-src 'none'"));
  assert.ok(files.get('index.html').includes('My &lt;Server&gt;'));

  const mentions = { users: { [ALICE]: '" onclick="alert(3)' }, channels: {} };
  const html = formatText(`https://x.at/<@${ALICE}> <javascript:alert(4)> **<img src=x>**`, mentions, new Map());
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('" onclick'), false);
  assert.equal(html.includes('href="javascript'), false);
});

test('backup: text looks like in the chat, messages in a row are grouped, and custom emojis are pictures', async () => {
  save('400000000000000001', GENERAL, '**bold** `a < b` <:blob:500000000000000001>');
  save('400000000000000002', GENERAL, 'second', { createdAt: 2000 });
  save('400000000000000003', GENERAL, 'next day', { createdAt: 100000000 });
  const files = await makeBackup();
  const page = files.get(`channels/${GENERAL}.html`);
  assert.ok(page.includes('<strong>bold</strong> <code class="inline-code">a &lt; b</code>'));
  assert.match(page, /<img class="emoji" src="\.\.\/files\/\d+-emoji\.png" alt=":blob:"/);
  assert.equal(page.split('message--first').length, 3);
  assert.equal(page.split('class="day"').length, 3);
});

test('backup: /forget-me also keeps a person out of new backups', async () => {
  save('400000000000000001', GENERAL, 'private words');
  db.forgetUser(ALICE);
  const files = await makeBackup();
  for (const content of files.values()) {
    assert.equal(content.includes('private words'), false);
  }
});

test('backup: a cancelled download stops the work', async () => {
  const target = collector();
  const zip = new ZipWriter(target.out);
  await zip.addText('a.txt', 'hello');
  target.out.destroy();
  await assert.rejects(zip.addText('b.txt', 'hello'), /cancelled/);
});
