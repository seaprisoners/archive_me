import { el, icon, avatarImage, isHttpsUrl } from './dom.js';
import { fullIdLine, shortIdLine } from './IdLine.js';
import { isAnimation, playSticker, stickerPicture } from './stickers.js';
import { reactionRow } from './Reactions.js';
import { formatTime, formatTimestamp, formatDay, formatSize, sameDay } from './format.js';

const TOKEN =
  /(```[\s\S]+?```)|(`[^`\n]+`)|(<a?:\w{2,32}:\d{17,20}>)|(<@!?\d{17,20}>)|(<#\d{17,20}>)|(https?:\/\/[^\s<]+)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(\*[^*\n]+?\*)|(~~[^~\n]+?~~)/g;
const CUSTOM_EMOJI = /^<(a?):(\w+):(\d+)>$/;
const DIGITS = /\d+/;
const CODE_LANGUAGE_LINE = /^[\w-]*\n/;
const GROUP_WINDOW_MS = 7 * 60 * 1000;

export class MessageRenderer {
  #userNames = new Map();
  #channelNames = new Map();
  #animations = [];
  #onDelete;
  #deletableAuthorId = null;

  constructor({ onDelete }) {
    this.#onDelete = onDelete;
  }

  allowDeletingFrom(authorId) {
    this.#deletableAuthorId = authorId;
  }

  addMentions(mentions) {
    if (!mentions) {
      return;
    }
    if (mentions.users) {
      for (const id of Object.keys(mentions.users)) {
        this.#userNames.set(id, mentions.users[id]);
      }
    }
    if (mentions.channels) {
      for (const id of Object.keys(mentions.channels)) {
        this.#channelNames.set(id, mentions.channels[id]);
      }
    }
  }

  stopHiddenAnimations() {
    const stillShown = [];
    for (const entry of this.#animations) {
      if (entry.box.isConnected) {
        stillShown.push(entry);
      } else {
        entry.animation.destroy();
      }
    }
    this.#animations = stillShown;
  }

  renderList(messages, messageBefore) {
    const fragment = document.createDocumentFragment();
    let previous = null;
    if (messageBefore) {
      previous = messageBefore;
    }

    for (const message of messages) {
      let newDay = true;
      if (previous !== null) {
        newDay = !sameDay(previous.createdAt, message.createdAt);
      }
      if (newDay) {
        fragment.append(el('div', { className: 'day-divider' }, [el('span', { text: formatDay(message.createdAt) })]));
      }

      let continuesGroup = false;
      if (!newDay) {
        const sameAuthor = previous.author.id === message.author.id;
        const closeInTime = message.createdAt - previous.createdAt < GROUP_WINDOW_MS;
        continuesGroup = sameAuthor && closeInTime;
      }

      fragment.append(this.renderMessage(message, { first: !continuesGroup, actions: true }));
      previous = message;
    }
    return fragment;
  }

  renderMessage(message, options) {
    let className = 'message';
    if (options.first) {
      className = 'message message--first';
    }
    const root = el('div', { className: className, attrs: { 'data-id': message.id } });
    const body = el('div', { className: 'message__body' });

    if (options.first) {
      root.append(avatarImage(message.author.avatarUrl, 'message__avatar'));
      body.append(this.#renderHeader(message), fullIdLine(message));
    } else {
      root.append(el('span', { className: 'message__gutter', text: formatTime(message.createdAt) }));
      body.append(shortIdLine(message));
    }

    const text = this.#renderText(message);
    if (text !== null) {
      body.append(text);
    }
    for (const card of message.cards) {
      body.append(this.#renderCard(card));
    }
    const media = this.#renderAllMedia(message, text);
    if (media.length > 0) {
      body.append(el('div', { className: 'attachments' }, media));
    }
    for (const sticker of message.stickers) {
      body.append(this.#renderSticker(sticker));
    }
    if (message.reactions.length > 0) {
      body.append(reactionRow(message.reactions));
    }
    root.append(body);
    if (options.actions && message.author.id === this.#deletableAuthorId) {
      root.append(this.#renderDeleteButton(message));
    }
    return root;
  }

  #renderHeader(message) {
    return el('div', { className: 'message__header' }, [
      el('span', { className: 'message__author', text: message.author.name }),
      el('time', {
        className: 'message__time',
        text: formatTimestamp(message.createdAt),
        attrs: { datetime: new Date(message.createdAt).toISOString() },
      }),
    ]);
  }

  #renderText(message) {
    if (!message.content) {
      return null;
    }
    const text = el('div', { className: 'message__content' }, [this.renderContent(message.content)]);
    if (message.editedAt) {
      text.append(el('span', { className: 'message__edited', text: '(edited)' }));
    }
    for (const embed of message.embeds) {
      if (embed.sourceUrl && embed.sourceUrl === message.content.trim()) {
        text.hidden = true;
      }
    }
    return text;
  }

  #renderCard(card) {
    const box = el('div', { className: 'card' });
    if (card.color !== null) {
      box.style.borderLeftColor = `#${card.color.toString(16).padStart(6, '0')}`;
    }
    if (card.author !== null) {
      box.append(el('div', { className: 'card__author', text: card.author }));
    }
    if (card.title !== null) {
      let title = this.renderContent(card.title);
      if (card.url !== null && isHttpsUrl(card.url)) {
        title = el('a', { attrs: { href: card.url, target: '_blank', rel: 'noopener noreferrer nofollow' } }, [title]);
      }
      box.append(el('div', { className: 'card__title' }, [title]));
    }
    if (card.text !== null) {
      box.append(el('div', { className: 'card__text' }, [this.renderContent(card.text)]));
    }
    for (const field of card.fields) {
      box.append(el('div', { className: 'card__field' }, [
        el('div', { className: 'card__field-name' }, [this.renderContent(field.name)]),
        el('div', { className: 'card__text' }, [this.renderContent(field.value)]),
      ]));
    }
    if (card.footer !== null) {
      box.append(el('div', { className: 'card__footer', text: card.footer }));
    }
    return box;
  }

  #renderAllMedia(message, text) {
    const showLinkInstead = (failedMedia) => {
      failedMedia.remove();
      if (text !== null) {
        text.hidden = false;
      }
    };

    const media = [];
    for (const file of message.attachments) {
      if (isHttpsUrl(file.url)) {
        media.push(this.#renderAttachment(file));
      }
    }
    for (const embed of message.embeds) {
      if (isHttpsUrl(embed.url)) {
        media.push(this.#renderEmbed(embed, showLinkInstead));
      }
    }
    return media;
  }

  #renderDeleteButton(message) {
    const button = el('button', {
      className: 'message__action',
      attrs: { type: 'button', 'aria-label': 'Delete message', title: 'Delete' },
    }, [icon('trash')]);
    button.addEventListener('click', () => {
      this.#onDelete(message);
    });
    return el('div', { className: 'message__actions' }, [button]);
  }

  renderContent(text) {
    const fragment = document.createDocumentFragment();
    let position = 0;

    for (const match of text.matchAll(TOKEN)) {
      if (match.index > position) {
        fragment.append(text.slice(position, match.index));
      }
      fragment.append(this.#renderToken(match));
      position = match.index + match[0].length;
    }
    if (position < text.length) {
      fragment.append(text.slice(position));
    }
    return fragment;
  }

  #renderToken(match) {
    const token = match[0];
    const codeBlock = match[1];
    const inlineCode = match[2];
    const emoji = match[3];
    const userMention = match[4];
    const channelMention = match[5];
    const link = match[6];
    const bold = match[7];
    const underline = match[8];
    const italic = match[9];
    const strike = match[10];

    if (codeBlock) {
      const code = codeBlock.slice(3, -3).replace(CODE_LANGUAGE_LINE, '');
      return el('code', { className: 'code-block', text: code });
    }
    if (inlineCode) {
      return el('code', { className: 'inline-code', text: inlineCode.slice(1, -1) });
    }
    if (emoji) {
      return this.#renderEmoji(emoji);
    }
    if (userMention) {
      const id = userMention.match(DIGITS)[0];
      let name = this.#userNames.get(id);
      if (!name) {
        name = 'unknown-user';
      }
      return el('span', { className: 'mention', text: `@${name}` });
    }
    if (channelMention) {
      const id = channelMention.match(DIGITS)[0];
      let name = this.#channelNames.get(id);
      if (!name) {
        name = 'unknown';
      }
      return el('span', { className: 'mention', text: `#${name}` });
    }
    if (link) {
      return this.#renderLink(link);
    }
    if (bold) {
      return el('strong', {}, [this.renderContent(bold.slice(2, -2))]);
    }
    if (underline) {
      return el('u', {}, [this.renderContent(underline.slice(2, -2))]);
    }
    if (italic) {
      return el('em', {}, [this.renderContent(italic.slice(1, -1))]);
    }
    if (strike) {
      return el('s', {}, [this.renderContent(strike.slice(2, -2))]);
    }
    return document.createTextNode(token);
  }

  #renderEmoji(token) {
    const parts = token.match(CUSTOM_EMOJI);
    const animated = parts[1] === 'a';
    const name = parts[2];
    const id = parts[3];

    let extension = 'webp';
    if (animated) {
      extension = 'gif';
    }
    const src = `https://cdn.discordapp.com/emojis/${id}.${extension}?size=48`;
    return el('img', { className: 'emoji', attrs: { src: src, alt: `:${name}:`, title: `:${name}:`, loading: 'lazy' } });
  }

  #renderLink(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return document.createTextNode(url);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return document.createTextNode(url);
    }
    return el('a', { text: url, attrs: { href: parsed.href, target: '_blank', rel: 'noopener noreferrer nofollow' } });
  }

  #renderAttachment(file) {
    let type = '';
    if (typeof file.contentType === 'string') {
      type = file.contentType;
    }
    const linkAttrs = { href: file.url, target: '_blank', rel: 'noopener noreferrer' };

    if (type.startsWith('image/')) {
      return el('a', { attrs: linkAttrs }, [
        el('img', { className: 'attachment-image', attrs: { src: file.url, alt: file.filename, loading: 'lazy' } }),
      ]);
    }
    if (type.startsWith('video/')) {
      return el('video', { className: 'attachment-video', attrs: { src: file.url, controls: '', preload: 'metadata' } });
    }
    return el('a', { className: 'attachment-file', attrs: linkAttrs }, [
      el('span', { text: file.filename }),
      el('span', { className: 'attachment-file__size', text: formatSize(file.size) }),
    ]);
  }

  #renderEmbed(embed, onFail) {
    if (embed.kind === 'gifv') {
      const video = el('video', {
        className: 'attachment-video',
        attrs: { autoplay: '', loop: '', muted: '', playsinline: '', preload: 'auto' },
      });
      video.muted = true;
      video.addEventListener('error', () => {
        onFail(video);
      });
      video.addEventListener('loadeddata', async () => {
        try {
          await video.play();
        } catch {
          video.controls = true;
        }
      });
      video.src = embed.url;
      return video;
    }

    const image = el('img', { className: 'attachment-image', attrs: { alt: '', loading: 'lazy' } });
    image.addEventListener('error', () => {
      onFail(image);
    });
    image.src = embed.url;
    return image;
  }

  #renderSticker(sticker) {
    const asText = el('div', { className: 'sticker sticker--text', text: `[Sticker: ${sticker.name}]` });
    if (isAnimation(sticker)) {
      if (!window.lottie) {
        return asText;
      }
      const box = el('div', { className: 'sticker', attrs: { role: 'img', 'aria-label': sticker.name, title: sticker.name } });
      const animation = playSticker(sticker, box, () => box.replaceWith(asText));
      this.#animations.push({ box: box, animation: animation });
      return box;
    }

    const src = stickerPicture(sticker, 160);
    if (src === null) {
      return asText;
    }
    return el('img', { className: 'sticker', attrs: { src: src, alt: sticker.name, title: sticker.name, loading: 'lazy' } });
  }
}
