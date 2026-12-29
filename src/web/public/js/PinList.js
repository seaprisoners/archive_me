import { el } from './dom.js';
import { Api } from './Api.js';
import { formatDay, formatTime } from './format.js';

function notice(text) {
  return el('p', { className: 'messages__notice', text: text });
}

function dateAndTime(ms) {
  return `${formatDay(ms)} at ${formatTime(ms)}`;
}

function pinStatus(message) {
  const status = el('div', { className: 'pins__status' }, [
    el('span', { text: `Pinned on ${dateAndTime(message.pinnedAt)}` }),
  ]);
  if (message.unpinnedAt !== null) {
    status.append(el('span', {
      className: 'pins__old',
      text: 'No longer pinned',
      attrs: { title: `Unpinned on ${dateAndTime(message.unpinnedAt)}` },
    }));
  }
  return status;
}

export class PinList {
  #button;
  #panel;
  #list;
  #renderer;
  #onJump;
  #channel = null;
  #loadNumber = 0;

  constructor({ root, button, panel, list, renderer, onJump }) {
    this.#button = button;
    this.#panel = panel;
    this.#list = list;
    this.#renderer = renderer;
    this.#onJump = onJump;

    button.addEventListener('click', () => {
      if (panel.hidden) {
        this.#open();
      } else {
        this.close();
      }
    });
    document.addEventListener('click', (event) => {
      if (!panel.hidden && !root.contains(event.target)) {
        this.close();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this.close();
      }
    });
  }

  setChannel(channel) {
    this.close();
    this.#channel = channel;
  }

  close() {
    this.#loadNumber = this.#loadNumber + 1;
    this.#panel.hidden = true;
    this.#button.setAttribute('aria-expanded', 'false');
    this.#list.replaceChildren();
  }

  async #open() {
    if (this.#channel === null) {
      return;
    }
    this.#loadNumber = this.#loadNumber + 1;
    const loadNumber = this.#loadNumber;
    this.#panel.hidden = false;
    this.#button.setAttribute('aria-expanded', 'true');
    this.#list.replaceChildren(notice('Loading...'));

    try {
      const data = await Api.get(`/api/channels/${encodeURIComponent(this.#channel.id)}/pins`);
      if (loadNumber !== this.#loadNumber) {
        return;
      }
      this.#renderer.addMentions(data.mentions);
      this.#list.replaceChildren();
      if (data.messages.length === 0) {
        this.#list.append(notice('This channel has no pinned messages.'));
      }
      for (const message of data.messages) {
        this.#list.append(this.#card(message));
      }
    } catch (error) {
      if (loadNumber === this.#loadNumber) {
        this.#list.replaceChildren(notice(error.message));
      }
    }
  }

  #card(message) {
    const card = el('div', { className: 'search-result' }, [
      el('div', { className: 'search-result__top' }, [
        pinStatus(message),
        el('button', { className: 'search-result__jump', text: 'Jump', attrs: { type: 'button' } }),
      ]),
      this.#renderer.renderMessage(message, { first: true }),
    ]);
    card.addEventListener('click', (event) => {
      if (event.target.closest('a')) {
        return;
      }
      this.close();
      this.#onJump(message);
    });
    return card;
  }
}
