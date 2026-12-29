import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { StickerAnimations } from '../src/web/StickerAnimations.js';

const WAVE = '749054660769218631';
const ANIMATION = '{"layers":[]}';

afterEach(() => mock.restoreAll());

test('stickers: loaded once from Discord and then remembered', async () => {
  const fetched = mock.method(globalThis, 'fetch', async () => new Response(ANIMATION));
  const stickers = new StickerAnimations();
  assert.deepEqual(await Promise.all([stickers.get(WAVE), stickers.get(WAVE)]), [ANIMATION, ANIMATION]);
  assert.equal(await stickers.get(WAVE), ANIMATION);
  assert.equal(fetched.mock.callCount(), 1);
});

test('stickers: the second address is used when the first one fails', async () => {
  const asked = [];
  mock.method(globalThis, 'fetch', async (address) => {
    asked.push(address);
    if (asked.length === 1) {
      return new Response('no', { status: 404 });
    }
    return new Response(ANIMATION);
  });
  assert.equal(await new StickerAnimations().get(WAVE), ANIMATION);
  assert.deepEqual(asked, [`https://cdn.discordapp.com/stickers/${WAVE}.json`, `https://discord.com/stickers/${WAVE}.json`]);
});

test('stickers: a failed or strange answer gives nothing and is tried again later', async () => {
  mock.method(console, 'error', () => {});
  let answer = '<html>not an animation</html>';
  mock.method(globalThis, 'fetch', async () => new Response(answer));
  const stickers = new StickerAnimations();
  assert.equal(await stickers.get(WAVE), null);
  answer = ANIMATION;
  assert.equal(await stickers.get(WAVE), ANIMATION);
});
