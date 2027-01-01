import { el } from './dom.js';
import { customEmojiUrl } from './messageText.js';

const ONLY_DIGITS = /^\d+$/;

export function customEmojiPicture(emoji, className) {
  if (!ONLY_DIGITS.test(emoji.key)) {
    return null;
  }
  const src = customEmojiUrl(emoji.key, emoji.animated);
  return el('img', { className: className, attrs: { src: src, alt: '', loading: 'lazy' } });
}
