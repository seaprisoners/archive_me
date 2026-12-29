const SOURCES = ['https://cdn.discordapp.com/stickers', 'https://discord.com/stickers'];
const TIMEOUT_MS = 10 * 1000;
const MAX_LENGTH = 2 * 1024 * 1024;
const MAX_REMEMBERED = 100;

async function download(address) {
  const response = await fetch(address, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`Discord answered with ${response.status}`);
  }
  const text = await response.text();
  if (text.length > MAX_LENGTH) {
    throw new Error('the animation is too big');
  }
  const animation = JSON.parse(text);
  if (animation === null || !Array.isArray(animation.layers)) {
    throw new Error('this is not an animation');
  }
  return text;
}

export class StickerAnimations {
  #remembered = new Map();

  async get(stickerId) {
    const known = this.#remembered.get(stickerId);
    if (known !== undefined) {
      return known;
    }

    const loading = this.#load(stickerId);
    this.#remembered.set(stickerId, loading);
    if (this.#remembered.size > MAX_REMEMBERED) {
      const oldest = this.#remembered.keys().next().value;
      this.#remembered.delete(oldest);
    }

    const animation = await loading;
    if (animation === null) {
      this.#remembered.delete(stickerId);
    }
    return animation;
  }

  async #load(stickerId) {
    let problem = '';
    for (const source of SOURCES) {
      try {
        return await download(`${source}/${stickerId}.json`);
      } catch (error) {
        problem = error.message;
      }
    }
    console.error(`[web] loading sticker ${stickerId} failed:`, problem);
    return null;
  }
}
