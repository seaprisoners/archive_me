const TOKEN =
  /(```[\s\S]+?```)|(`[^`\n]+`)|(<a?:\w{2,32}:\d{17,20}>)|(<@!?\d{17,20}>)|(<#\d{17,20}>)|(https?:\/\/[^\s<]+)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(\*[^*\n]+?\*)|(~~[^~\n]+?~~)/g;
const CUSTOM_EMOJI = /<(a?):(\w{2,32}):(\d{17,20})>/g;
const DIGITS = /\d{17,20}/;
const CODE_LANGUAGE_LINE = /^[\w-]*\n/;

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function customEmojisIn(text) {
  const emojis = [];
  for (const match of text.matchAll(CUSTOM_EMOJI)) {
    emojis.push({ key: match[3], name: match[2], animated: match[1] === 'a' });
  }
  return emojis;
}

export function emojiHtml(key, name, emojiFiles) {
  const label = escapeHtml(`:${name}:`);
  const file = emojiFiles.get(key);
  if (!file) {
    return label;
  }
  return `<img class="emoji" src="../${escapeHtml(file.path)}" alt="${label}" title="${label}">`;
}

function mention(prefix, name, fallback) {
  let text = fallback;
  if (name) {
    text = name;
  }
  return `<span class="mention">${prefix}${escapeHtml(text)}</span>`;
}

function tokenHtml(match, mentions, emojiFiles) {
  const token = match[0];
  if (match[1] !== undefined) {
    return `<code class="code-block">${escapeHtml(token.slice(3, -3).replace(CODE_LANGUAGE_LINE, ''))}</code>`;
  }
  if (match[2] !== undefined) {
    return `<code class="inline-code">${escapeHtml(token.slice(1, -1))}</code>`;
  }
  if (match[3] !== undefined) {
    const emoji = customEmojisIn(token)[0];
    return emojiHtml(emoji.key, emoji.name, emojiFiles);
  }
  if (match[4] !== undefined) {
    return mention('@', mentions.users[token.match(DIGITS)[0]], 'unknown-user');
  }
  if (match[5] !== undefined) {
    return mention('#', mentions.channels[token.match(DIGITS)[0]], 'unknown');
  }
  if (match[6] !== undefined) {
    const address = escapeHtml(token);
    return `<a href="${address}" target="_blank" rel="noopener noreferrer">${address}</a>`;
  }
  if (match[7] !== undefined) {
    return `<strong>${formatText(token.slice(2, -2), mentions, emojiFiles)}</strong>`;
  }
  if (match[8] !== undefined) {
    return `<u>${formatText(token.slice(2, -2), mentions, emojiFiles)}</u>`;
  }
  if (match[9] !== undefined) {
    return `<em>${formatText(token.slice(1, -1), mentions, emojiFiles)}</em>`;
  }
  return `<s>${formatText(token.slice(2, -2), mentions, emojiFiles)}</s>`;
}

export function formatText(text, mentions, emojiFiles) {
  let html = '';
  let position = 0;
  for (const match of text.matchAll(TOKEN)) {
    html = html + escapeHtml(text.slice(position, match.index)) + tokenHtml(match, mentions, emojiFiles);
    position = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(position));
}
