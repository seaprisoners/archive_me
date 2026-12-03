import { el } from './dom.js';

const initials = (name) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .slice(0, 3);

export class ServerRail {
  #root;
  #onSelect;

  constructor(root, onSelect) {
    this.#root = root;
    this.#onSelect = onSelect;
  }

  render(guilds) {
    this.#root.replaceChildren(
      ...guilds.map((guild) => {
        const button = el('button', { className: 'server-icon', attrs: { type: 'button', title: guild.name, 'aria-label': guild.name } }, [
          guild.iconUrl ? el('img', { attrs: { src: guild.iconUrl, alt: '' } }) : document.createTextNode(initials(guild.name)),
        ]);
        button.addEventListener('click', () => this.#onSelect(guild));
        return el('div', { className: 'server-rail__item', attrs: { 'data-id': guild.id } }, [button]);
      }),
    );
  }

  select(guildId) {
    for (const item of this.#root.children) {
      const selected = item.dataset.id === guildId;
      item.classList.toggle('is-selected', selected);
      item.firstElementChild.classList.toggle('is-selected', selected);
    }
  }
}
