import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DiscordOAuth } from '../src/web/DiscordOAuth.js';

const originalFetch = globalThis.fetch;
let calls;

const oauth = new DiscordOAuth({ clientId: 'client123', clientSecret: 'shh-secret', redirectUri: 'http://localhost:3000/auth/callback' });

function fakeDiscord({ tokenStatus = 200, userStatus = 200, user = { id: '100000000000000001', username: 'jas', global_name: 'Jas', avatar: null } } = {}) {
  globalThis.fetch = async (url, options = {}) => {
    let body;
    if (options.body) {
      body = options.body.toString();
    }
    calls.push({ url, body, headers: options.headers });
    if (url.endsWith('/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'access-abc' }), { status: tokenStatus });
    }
    if (url.endsWith('/users/@me')) {
      return new Response(JSON.stringify(user), { status: userStatus });
    }
    if (url.endsWith('/oauth2/token/revoke')) {
      return new Response('', { status: 200 });
    }
    throw new Error(`unexpected request to ${url}`);
  };
}

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('the login link asks only for "identify" and carries the state', () => {
  const url = new URL(oauth.authorizeUrl('state-xyz'));
  assert.equal(url.origin, 'https://discord.com');
  assert.equal(url.searchParams.get('scope'), 'identify');
  assert.equal(url.searchParams.get('state'), 'state-xyz');
  assert.equal(url.searchParams.get('client_id'), 'client123');
  assert.equal(url.toString().includes('shh-secret'), false, 'the secret is never put in a link');
});

test('a successful login returns the user and immediately revokes the Discord token', async () => {
  fakeDiscord();
  const user = await oauth.fetchUser('code-1');
  assert.deepEqual(user, { id: '100000000000000001', username: 'jas', displayName: 'Jas', avatarHash: null });

  assert.match(calls[0].body, /code=code-1/);
  assert.match(calls[0].body, /client_secret=shh-secret/, 'the secret only goes to Discord, server to server');
  assert.equal(calls[1].headers.Authorization, 'Bearer access-abc');
  assert.match(calls[2].url, /revoke$/);
  assert.match(calls[2].body, /token=access-abc/);
});

test('a rejected code throws and never asks for the user', async () => {
  fakeDiscord({ tokenStatus: 400 });
  await assert.rejects(() => oauth.fetchUser('bad-code'), /token exchange failed \(400\)/);
  assert.equal(calls.length, 1);
});

test('if the user lookup fails, the token is still revoked', async () => {
  fakeDiscord({ userStatus: 500 });
  await assert.rejects(() => oauth.fetchUser('code'), /user lookup failed \(500\)/);
  assert.match(calls[calls.length - 1].url, /revoke$/);
});

test('a strange user ID from Discord is refused', async () => {
  fakeDiscord({ user: { id: '1 OR 1=1', username: 'x' } });
  await assert.rejects(() => oauth.fetchUser('code'), /invalid user ID/);
  assert.match(calls[calls.length - 1].url, /revoke$/);
});

test('a failing revoke does not break the login', async () => {
  fakeDiscord();
  const working = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/revoke')) {
      throw new Error('network down');
    }
    return working(url, options);
  };
  const user = await oauth.fetchUser('code');
  assert.equal(user.username, 'jas');
});
