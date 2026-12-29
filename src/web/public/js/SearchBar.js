import { el } from './dom.js';
import { Api } from './Api.js';

const PHONE_SCREEN = '(max-width: 768px)';

export class SearchBar {
  #root;
  #input;
  #popout;
  #results;
  #resultsList;
  #resultsTitle;
  #renderer;
  #onJump;
  #guild = null;
  #searchNumber = 0;

  constructor({ root, input, popout, results, resultsList, resultsTitle, resultsClose, renderer, onJump }) {
    this.#root = root;
    this.#input = input;
    this.#popout = popout;
    this.#results = results;
    this.#resultsList = resultsList;
    this.#resultsTitle = resultsTitle;
    this.#renderer = renderer;
    this.#onJump = onJump;

    input.addEventListener('focus', () => {
      this.#setPopout(true);
    });
    input.addEventListener('blur', () => {
      this.#setPopout(false);
    });
    input.addEventListener('input', () => {
      root.classList.toggle('has-text', input.value !== '');
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        this.#run();
      } else if (event.key === 'Escape') {
        this.reset();
      }
    });

    for (const option of popout.querySelectorAll('[data-insert]')) {
      option.addEventListener('mousedown', (event) => {
        event.preventDefault();
        const before = input.value.trimEnd();
        if (before === '') {
          input.value = option.dataset.insert;
        } else {
          input.value = `${before} ${option.dataset.insert}`;
        }
        root.classList.add('has-text');
      });
    }
    resultsClose.addEventListener('click', () => {
      this.reset();
    });
  }

  setGuild(guild) {
    this.#guild = guild;
    this.#input.placeholder = `Search ${guild.name}`;
    this.reset();
  }

  reset() {
    this.#searchNumber = this.#searchNumber + 1;
    this.#input.value = '';
    this.#root.classList.remove('has-text');
    this.#results.hidden = true;
    this.#resultsList.replaceChildren();
    this.#input.blur();
  }

  #setPopout(open) {
    this.#popout.hidden = !open;
    this.#root.classList.toggle('is-open', open);
  }

  async #run() {
    const query = this.#input.value.trim();
    if (query === '' || this.#guild === null) {
      return;
    }

    this.#setPopout(false);
    this.#results.hidden = false;
    this.#resultsTitle.textContent = 'Searching...';
    this.#resultsList.replaceChildren();

    const guild = this.#guild;
    this.#searchNumber = this.#searchNumber + 1;
    const searchNumber = this.#searchNumber;
    try {
      const data = await Api.get(`/api/guilds/${encodeURIComponent(guild.id)}/search?q=${encodeURIComponent(query)}`);
      if (searchNumber !== this.#searchNumber) {
        return;
      }
      this.#renderer.addMentions(data.mentions);
      if (data.total === 1) {
        this.#resultsTitle.textContent = '1 Result';
      } else {
        this.#resultsTitle.textContent = `${data.total} Results`;
      }
      for (const message of data.messages) {
        this.#resultsList.append(this.#resultCard(message));
      }
    } catch (error) {
      if (searchNumber === this.#searchNumber) {
        this.#resultsTitle.textContent = error.message;
      }
    }
  }

  #resultCard(message) {
    let channelName = 'unknown';
    if (message.channelName) {
      channelName = message.channelName;
    }

    const card = el('div', { className: 'search-result' }, [
      el('div', { className: 'search-result__top' }, [
        el('span', { className: 'search-result__channel', text: `#${channelName}` }),
        el('button', { className: 'search-result__jump', text: 'Jump', attrs: { type: 'button' } }),
      ]),
      this.#renderer.renderMessage(message, { first: true }),
    ]);
    card.addEventListener('click', (event) => {
      if (event.target.closest('a')) {
        return;
      }
      if (window.matchMedia(PHONE_SCREEN).matches) {
        this.#results.hidden = true;
      }
      this.#onJump(message);
    });
    return card;
  }
}
