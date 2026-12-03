const IMAGE_HASH = /^(a_)?[0-9a-f]{32}$/;
const SNOWFLAKE = /^\d{17,20}$/;

export function avatarUrl(userId, hash) {
  if (SNOWFLAKE.test(userId) && hash && IMAGE_HASH.test(hash)) {
    const extension = hash.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${userId}/${hash}.${extension}?size=80`;
  }
  const index = SNOWFLAKE.test(userId) ? Number((BigInt(userId) >> 22n) % 6n) : 0;
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

export function guildIconUrl(guildId, hash) {
  if (!SNOWFLAKE.test(guildId) || !hash || !IMAGE_HASH.test(hash)) return null;
  return `https://cdn.discordapp.com/icons/${guildId}/${hash}.png?size=96`;
}
