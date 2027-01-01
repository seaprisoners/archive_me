export const TOKEN =
  /(```[\s\S]+?```)|(`[^`\n]+`)|(<a?:\w{2,32}:\d{17,20}>)|(<@!?\d{17,20}>)|(<#\d{17,20}>)|(https?:\/\/[^\s<]+)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(\*[^*\n]+?\*)|(~~[^~\n]+?~~)/g;
export const CODE_LANGUAGE_LINE = /^[\w-]*\n/;
export const GROUP_WINDOW_MS = 7 * 60 * 1000;

export function customEmojiUrl(id, animated) {
  let extension = 'webp';
  if (animated) {
    extension = 'gif';
  }
  return `https://cdn.discordapp.com/emojis/${id}.${extension}?size=48`;
}
