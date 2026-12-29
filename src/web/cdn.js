import { isSnowflake } from './security.js';

const IMAGE_HASH = /^(a_)?[0-9a-f]{32}$/;
const CAT_PICTURE = /^cat-[a-z]+$/;
const DEFAULT_AVATARS = 6n;

export const SMALL_PICTURE = 80;
export const BIG_PICTURE = 1024;

export function avatarUrl(userId, hash, size) {
  if (!isSnowflake(userId)) {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
  if (hash && CAT_PICTURE.test(hash)) {
    return `/cats/${hash}.jpg`;
  }
  if (hash && IMAGE_HASH.test(hash)) {
    let extension = 'png';
    if (hash.startsWith('a_')) {
      extension = 'gif';
    }
    return `https://cdn.discordapp.com/avatars/${userId}/${hash}.${extension}?size=${size}`;
  }
  const index = (BigInt(userId) >> 22n) % DEFAULT_AVATARS;
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

export function guildIconUrl(guildId, hash) {
  if (!isSnowflake(guildId) || !hash || !IMAGE_HASH.test(hash)) {
    return null;
  }
  return `https://cdn.discordapp.com/icons/${guildId}/${hash}.png?size=96`;
}
