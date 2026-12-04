import { el, icon, isHttpsUrl } from './dom.js';
import { formatTime, formatTimestamp, formatDay, formatSize, sameDay } from './format.js';

const TOKEN =
  /(```[\s\S]+?```)|(`[^`\n]+`)|(<a?:\w{2,32}:\d{17,20}>)|(<@!?\d{17,20}>)|(<#\d{17,20}>)|(https?:\/\/[^\s<]+)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(\*[^*\n]+?\*)|(~~[^~\n]+?~~)/g;
const GROUP_WINDOW_MS = 7 * 60 * 1000;
const LOTTIE_STICKER = 3;
const GIF_STICKER = 4;

export class MessageRenderer {
  #onDelete;
  #canDelete = false;
  #mentions = { users: {}, channels: {} };
  #animations = new Set();

  constructor({ onDelete }) {
    this.#onDelete = onDelete;
  }

  set canDelete(allowed) {
    this.#canDelete = Boolean(allowed);
  }

  addMentions({ users = {}, channels = {} }) {
    Object.assign(this.#mentions.users, users);
    Object.assign(this.#mentions.channels, channels);
  }

  stopHiddenAnimations() {
    for (const entry of this.#animations) {
      if (entry.box.isConnected) continue;
      entry.animation.destroy();
      this.#animations.delete(entry);
    }
  }

  renderList(messages) {
    const fragment = document.createDocumentFragment();
    let previous = null;

    for (const message of messages) {
      const newDay = !previous || !sameDay(previous.createdAt, message.createdAt);
      if (newDay) fragment.append(el('div', { className: 'day-divider' }, [el('span', { text: formatDay(message.createdAt) })]));

      const continuesGroup =
        !newDay && previous.author.id === message.author.id && message.createdAt - previous.createdAt < GROUP_WINDOW_MS;
      fragment.append(this.renderMessage(message, { first: !continuesGroup }));
      previous = message;
    }
    return fragment;
  }

  renderMessage(message, { first = true, actions = true } = {}) {
    const root = el('div', { className: first ? 'message message--first' : 'message', attrs: { 'data-id': message.id } });

    root.append(
      first
        ? el('img', { className: 'message__avatar', attrs: { src: message.author.avatarUrl, alt: '', loading: 'lazy' } })
        : el('span', { className: 'message__gutter', text: formatTime(message.createdAt) }),
    );

    const body = el('div', { className: 'message__body' });
    if (first) {
      body.append(
        el('div', { className: 'message__header' }, [
          el('span', { className: 'message__author', text: message.author.name }),
          el('time', {
            className: 'message__time',
            text: formatTimestamp(message.createdAt),
            attrs: { datetime: new Date(message.createdAt).toISOString() },
          }),
        ]),
        el('div', { className: 'message__ids', text: `User ID ${message.author.id} · Message ID ${message.id}` }),
      );
    } else {
      body.append(el('div', { className: 'message__ids message__ids--hover', text: `Message ID ${message.id}` }));
    }

    const embeds = message.embeds ?? [];
    let content = null;
    if (message.content) {
      content = el('div', { className: 'message__content' }, [this.renderContent(message.content)]);
      if (message.editedAt) content.append(el('span', { className: 'message__edited', text: '(edited)' }));
      content.hidden = embeds.some((embed) => embed.sourceUrl && embed.sourceUrl === message.content.trim());
      body.append(content);
    }
    const showLinkInstead = (failedMedia) => {
      failedMedia.remove();
      if (content) content.hidden = false;
    };

    const media = [
      ...message.attachments.map((file) => this.#renderAttachment(file)),
      ...embeds.map((embed) => this.#renderEmbed(embed, showLinkInstead)),
    ].filter(Boolean);
    if (media.length) body.append(el('div', { className: 'attachments' }, media));
    for (const sticker of message.stickers) body.append(this.#renderSticker(sticker));

    root.append(body);

    if (actions && this.#canDelete) {
      const remove = el('button', { className: 'message__action', attrs: { type: 'button', 'aria-label': 'Delete message', title: 'Delete' } }, [icon('trash')]);
      remove.addEventListener('click', () => this.#onDelete(message));
      root.append(el('div', { className: 'message__actions' }, [remove]));
    }
    return root;
  }

  renderContent(text) {
    const fragment = document.createDocumentFragment();
    let position = 0;

    for (const match of text.matchAll(TOKEN)) {
      if (match.index > position) fragment.append(text.slice(position, match.index));
      fragment.append(this.#renderToken(match));
      position = match.index + match[0].length;
    }
    if (position < text.length) fragment.append(text.slice(position));
    return fragment;
  }

  #renderToken([token, codeBlock, inlineCode, emoji, userMention, channelMention, link, bold, underline, italic, strike]) {
    if (codeBlock) return el('code', { className: 'code-block', text: codeBlock.slice(3, -3).replace(/^[\w-]*\n/, '') });
    if (inlineCode) return el('code', { className: 'inline-code', text: inlineCode.slice(1, -1) });
    if (emoji) return this.#renderEmoji(emoji);
    if (userMention) {
      const name = this.#mentions.users[userMention.match(/\d+/)[0]];
      return el('span', { className: 'mention', text: `@${name ?? 'unknown-user'}` });
    }
    if (channelMention) {
      const name = this.#mentions.channels[channelMention.match(/\d+/)[0]];
      return el('span', { className: 'mention', text: `#${name ?? 'unknown'}` });
    }
    if (link) return this.#renderLink(link);
    if (bold) return el('strong', {}, [this.renderContent(bold.slice(2, -2))]);
    if (underline) return el('u', {}, [this.renderContent(underline.slice(2, -2))]);
    if (italic) return el('em', {}, [this.renderContent(italic.slice(1, -1))]);
    if (strike) return el('s', {}, [this.renderContent(strike.slice(2, -2))]);
    return document.createTextNode(token);
  }

  #renderEmoji(token) {
    const [, animated, name, id] = token.match(/^<(a?):(\w+):(\d+)>$/);
    const src = `https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'webp'}?size=48`;
    return el('img', { className: 'emoji', attrs: { src, alt: `:${name}:`, title: `:${name}:`, loading: 'lazy' } });
  }

  #renderLink(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return document.createTextNode(url);
      return el('a', { text: url, attrs: { href: parsed.href, target: '_blank', rel: 'noopener noreferrer nofollow' } });
    } catch {
      return document.createTextNode(url);
    }
  }

  #renderAttachment(file) {
    if (!isHttpsUrl(file.url)) return null;
    const type = file.contentType ?? '';
    const external = { href: file.url, target: '_blank', rel: 'noopener noreferrer' };

    if (type.startsWith('image/')) {
      return el('a', { attrs: external }, [
        el('img', { className: 'attachment-image', attrs: { src: file.url, alt: file.filename, loading: 'lazy' } }),
      ]);
    }
    if (type.startsWith('video/')) {
      return el('video', { className: 'attachment-video', attrs: { src: file.url, controls: '', preload: 'metadata' } });
    }
    return el('a', { className: 'attachment-file', attrs: external }, [
      el('span', { text: file.filename }),
      el('span', { className: 'attachment-file__size', text: formatSize(file.size) }),
    ]);
  }

  #renderEmbed(embed, onFail) {
    if (!isHttpsUrl(embed.url)) return null;

    if (embed.kind === 'gifv') {
      const video = el('video', {
        className: 'attachment-video',
        attrs: { autoplay: '', loop: '', muted: '', playsinline: '', preload: 'auto' },
      });
      video.muted = true;
      video.addEventListener('error', () => onFail(video));
      video.addEventListener('loadeddata', () => {
        video.play().catch(() => {
          video.controls = true;
        });
      });
      video.src = embed.url;
      return video;
    }

    const image = el('img', { className: 'attachment-image', attrs: { alt: '', loading: 'lazy' } });
    image.addEventListener('error', () => onFail(image));
    image.src = embed.url;
    return image;
  }

  #renderSticker(sticker) {
    const asText = () => el('div', { className: 'sticker sticker--text', text: `[Sticker: ${sticker.name}]` });
    if (!/^\d+$/.test(sticker.id)) return asText();

    if (sticker.format === LOTTIE_STICKER) {
      if (!window.lottie) return asText();
      const box = el('div', { className: 'sticker', attrs: { role: 'img', 'aria-label': sticker.name, title: sticker.name } });
      const animation = window.lottie.loadAnimation({
        container: box,
        renderer: 'svg',
        loop: true,
        autoplay: true,
        path: `https://cdn.discordapp.com/stickers/${sticker.id}.json`,
      });
      this.#animations.add({ box, animation });
      return box;
    }

    const extension = sticker.format === GIF_STICKER ? 'gif' : 'png';
    return el('img', {
      className: 'sticker',
      attrs: { src: `https://media.discordapp.net/stickers/${sticker.id}.${extension}?size=160`, alt: sticker.name, title: sticker.name, loading: 'lazy' },
    });
  }
}
