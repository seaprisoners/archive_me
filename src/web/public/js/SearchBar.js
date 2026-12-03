import { el } from './dom.js';
import { Api } from './Api.js';

export class SearchBar {
  #root;
  #input;
  #popout;
  #results;
  #resultsList;
  #resultsTitle;
  #renderer;
  #onOpenChannel;
  #onSearch;
  #guild = null;

  constructor({ root, input, popout, results, resultsList, resultsTitle, resultsClose, renderer, onOpenChannel, onSearch }) {
    this.#root = root;
    this.#input = input;
    this.#popout = popout;
    this.#results = results;
    this.#resultsList = resultsList;
    this.#resultsTitle = resultsTitle;
    this.#renderer = renderer;
    this.#onOpenChannel = onOpenChannel;
    this.#onSearch = onSearch;

    input.addEventListener('focus', () => this.#setPopout(true));
    input.addEventListener('blur', () => this.#setPopout(false));
    input.addEventListener('input', () => root.classList.toggle('has-text', input.value !== ''));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this.#run();
      if (event.key === 'Escape') this.reset();
    });

    for (const option of popout.querySelectorAll('[data-insert]')) {
      option.addEventListener('mousedown', (event) => {
        event.preventDefault();
        input.value = `${input.value.trimEnd()} ${option.dataset.insert}`.trimStart();
        root.classList.add('has-text');
      });
    }
    resultsClose.addEventListener('click', () => this.reset());
  }

  setGuild(guild) {
    this.#guild = guild;
    this.#input.placeholder = `Search ${guild.name}`;
    this.reset();
  }

  reset() {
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
    if (!query || !this.#guild) return;

    this.#setPopout(false);
    this.#onSearch?.();
    this.#results.hidden = false;
    this.#resultsTitle.textContent = 'Searching...';
    this.#resultsList.replaceChildren();

    try {
      const data = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/search?q=${encodeURIComponent(query)}`);
      this.#renderer.addMentions(data.mentions);
      this.#resultsTitle.textContent = `${data.total} ${data.total === 1 ? 'Result' : 'Results'}`;
      this.#resultsList.replaceChildren(...data.messages.map((message) => this.#resultCard(message)));
    } catch (error) {
      this.#resultsTitle.textContent = error.message;
    }
  }

  #resultCard(message) {
    const card = el('button', { className: 'search-result', attrs: { type: 'button' } }, [
      el('div', { className: 'search-result__channel', text: `#${message.channelName ?? 'unknown'}` }),
      this.#renderer.renderMessage(message, { first: true, actions: false }),
    ]);
    card.addEventListener('click', () => this.#onOpenChannel(message.channelId));
    return card;
  }
}
