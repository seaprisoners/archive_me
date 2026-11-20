const CUSTOM_EMOJI = /<(a?):(\w{2,32}):(\d{17,20})>/g;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export class EmojiParser {
  static parse(text) {
    if (!text) return [];
    const found = new Map();

    const add = (key, details) => {
      const entry = found.get(key) ?? { key, ...details, count: 0 };
      entry.count += 1;
      found.set(key, entry);
    };

    for (const [, animated, name, id] of text.matchAll(CUSTOM_EMOJI)) {
      add(id, { name, isCustom: true, animated: animated === 'a' });
    }

    const remainingText = text.replace(CUSTOM_EMOJI, ' ');
    for (const { segment } of segmenter.segment(remainingText)) {
      if (PICTOGRAPH.test(segment)) {
        add(segment, { name: null, isCustom: false, animated: false });
      }
    }

    return [...found.values()];
  }
}
