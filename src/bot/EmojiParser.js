const CUSTOM_EMOJI = /<(a?):(\w{2,32}):(\d{17,20})>/g;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

function countEmoji(found, key, details) {
  let entry = found.get(key);
  if (entry === undefined) {
    entry = { key: key, name: details.name, isCustom: details.isCustom, animated: details.animated, count: 0 };
    found.set(key, entry);
  }
  entry.count = entry.count + 1;
}

export class EmojiParser {
  static parse(text) {
    if (!text) {
      return [];
    }
    const found = new Map();

    for (const match of text.matchAll(CUSTOM_EMOJI)) {
      const id = match[3];
      countEmoji(found, id, { name: match[2], isCustom: true, animated: match[1] === 'a' });
    }

    const remainingText = text.replace(CUSTOM_EMOJI, ' ');
    for (const piece of segmenter.segment(remainingText)) {
      if (PICTOGRAPH.test(piece.segment)) {
        countEmoji(found, piece.segment, { name: null, isCustom: false, animated: false });
      }
    }

    const emojis = [];
    for (const entry of found.values()) {
      emojis.push(entry);
    }
    return emojis;
  }
}
