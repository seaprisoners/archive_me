import { el } from './dom.js';

const ONLY_DIGITS = /^\d+$/;

export function customEmojiPicture(emoji, className) {
  if (!ONLY_DIGITS.test(emoji.key)) {
    return null;
  }
  let extension = 'webp';
  if (emoji.animated) {
    extension = 'gif';
  }
  const src = `https://cdn.discordapp.com/emojis/${emoji.key}.${extension}?size=48`;
  return el('img', { className: className, attrs: { src: src, alt: '', loading: 'lazy' } });
}
