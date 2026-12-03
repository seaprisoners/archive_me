import { el, icon } from './dom.js';

const byPosition = (a, b) => a.position - b.position;

export class ChannelList {
  #root;
  #onSelect;

  constructor(root, onSelect) {
    this.#root = root;
    this.#onSelect = onSelect;
  }

  render({ categories, channels }) {
    const nodes = channels.filter((channel) => !channel.parentId).sort(byPosition).map((channel) => this.#channelButton(channel));

    for (const category of [...categories].sort(byPosition)) {
      const children = channels.filter((channel) => channel.parentId === category.id).sort(byPosition);
      if (children.length === 0) continue;
      nodes.push(el('div', { className: 'channel-category' }, [icon('chevron'), el('span', { text: category.name })]));
      nodes.push(...children.map((channel) => this.#channelButton(channel)));
    }

    this.#root.replaceChildren(...nodes);
  }

  firstChannelId() {
    return this.#root.querySelector('.channel')?.dataset.id ?? null;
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
    const className = channel.deletedAt ? 'channel is-deleted' : 'channel';
    const attrs = { type: 'button', 'data-id': channel.id, ...(channel.deletedAt && { title: 'Deleted on Discord. The archive kept it.' }) };
    const button = el('button', { className, attrs }, [
      el('span', { className: 'channel__hash', text: '#', attrs: { 'aria-hidden': 'true' } }),
      el('span', { className: 'channel__name', text: channel.name }),
    ]);
    button.addEventListener('click', () => this.#onSelect(channel));
    return button;
  }
}
