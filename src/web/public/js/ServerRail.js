import { el, isHttpsUrl } from './dom.js';

function initials(name) {
  let letters = '';
  for (const word of name.split(' ')) {
    if (word !== '' && letters.length < 3) {
      letters = letters + word[0];
    }
  }
  return letters;
}

export class ServerRail {
  #root;
  #onSelect;

  constructor(root, onSelect) {
    this.#root = root;
    this.#onSelect = onSelect;
  }

  render(guilds) {
    this.#root.replaceChildren();
    for (const guild of guilds) {
      let picture;
      if (isHttpsUrl(guild.iconUrl)) {
        picture = el('img', { attrs: { src: guild.iconUrl, alt: '' } });
      } else {
        picture = document.createTextNode(initials(guild.name));
      }

      const button = el('button', { className: 'server-icon', attrs: { type: 'button', title: guild.name, 'aria-label': guild.name } }, [picture]);
      button.addEventListener('click', () => {
        this.#onSelect(guild);
      });
      this.#root.append(el('div', { className: 'server-rail__item', attrs: { 'data-id': guild.id } }, [button]));
    }
  }

  select(guildId) {
    for (const item of this.#root.children) {
      const selected = item.dataset.id === guildId;
      item.classList.toggle('is-selected', selected);
      item.firstElementChild.classList.toggle('is-selected', selected);
    }
  }
}
