import { el, icon } from './dom.js';

function byPosition(a, b) {
  return a.position - b.position;
}

export class ChannelList {
  #root;
  #onSelect;

  constructor(root, onSelect) {
    this.#root = root;
    this.#onSelect = onSelect;
  }

  render({ categories, channels }) {
    this.#root.replaceChildren();

    const withoutCategory = [];
    for (const channel of channels) {
      if (!channel.parentId) {
        withoutCategory.push(channel);
      }
    }
    withoutCategory.sort(byPosition);
    for (const channel of withoutCategory) {
      this.#root.append(this.#channelButton(channel));
    }

    const sortedCategories = categories.slice();
    sortedCategories.sort(byPosition);
    for (const category of sortedCategories) {
      const children = [];
      for (const channel of channels) {
        if (channel.parentId === category.id) {
          children.push(channel);
        }
      }
      if (children.length === 0) {
        continue;
      }
      children.sort(byPosition);
      this.#root.append(el('div', { className: 'channel-category' }, [icon('chevron'), el('span', { text: category.name })]));
      for (const channel of children) {
        this.#root.append(this.#channelButton(channel));
      }
    }
  }

  firstChannelId() {
    const first = this.#root.querySelector('.channel');
    if (first === null) {
      return null;
    }
    return first.dataset.id;
  }

  clear() {
    this.#root.replaceChildren();
  }

  select(channelId) {
    for (const button of this.#root.querySelectorAll('.channel')) {
      button.classList.toggle('is-selected', button.dataset.id === channelId);
    }
  }

  #channelButton(channel) {
    let className = 'channel';
    const attrs = { type: 'button', 'data-id': channel.id };
    if (channel.deletedAt) {
      className = 'channel is-deleted';
      attrs.title = 'Deleted on Discord. The archive kept it.';
    }

    const button = el('button', { className: className, attrs: attrs }, [
      el('span', { className: 'channel__hash', text: '#', attrs: { 'aria-hidden': 'true' } }),
      el('span', { className: 'channel__name', text: channel.name }),
    ]);
    button.addEventListener('click', () => {
      this.#onSelect(channel);
    });
    return button;
  }
}
