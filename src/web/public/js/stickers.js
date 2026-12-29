export const LOTTIE_STICKER = 3;
const GIF_STICKER = 4;
const ONLY_DIGITS = /^\d+$/;
const DEMO_STICKER = /^sticker-[a-z]+$/;

export function stickerPicture(sticker, size) {
  if (DEMO_STICKER.test(sticker.id)) {
    return `/cats/${sticker.id}.png`;
  }
  if (sticker.format === LOTTIE_STICKER || !ONLY_DIGITS.test(sticker.id)) {
    return null;
  }
  let extension = 'png';
  if (sticker.format === GIF_STICKER) {
    extension = 'gif';
  }
  return `https://media.discordapp.net/stickers/${sticker.id}.${extension}?size=${size}`;
}
