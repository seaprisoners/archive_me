const LOTTIE_STICKER = 3;
const GIF_STICKER = 4;
const ONLY_DIGITS = /^\d+$/;

export function stickerPicture(sticker, size) {
  if (sticker.format === LOTTIE_STICKER || !ONLY_DIGITS.test(sticker.id)) {
    return null;
  }
  let extension = 'png';
  if (sticker.format === GIF_STICKER) {
    extension = 'gif';
  }
  return `https://media.discordapp.net/stickers/${sticker.id}.${extension}?size=${size}`;
}

export function isAnimation(sticker) {
  return sticker.format === LOTTIE_STICKER && ONLY_DIGITS.test(sticker.id);
}

export function playSticker(sticker, box, onFail) {
  const animation = window.lottie.loadAnimation({
    container: box,
    renderer: 'svg',
    loop: true,
    autoplay: true,
    path: `/api/stickers/${sticker.id}`,
  });
  animation.addEventListener('data_failed', onFail);
  return animation;
}
