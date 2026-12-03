import { el } from './dom.js';
import { Api } from './Api.js';

const LOAD_MORE_DISTANCE = 200;
const STICK_TO_BOTTOM_DISTANCE = 100;

export class MessageView {
  #root;
  #renderer;
  #channel = null;
  #messages = [];
  #hasMore = false;
  #loading = false;
  #stream = null;

  constructor(root, renderer) {
    this.#root = root;
    this.#renderer = renderer;
    root.addEventListener('scroll', () => {
      if (root.scrollTop < LOAD_MORE_DISTANCE) this.#loadOlder();
    });
  }

  async open(channel) {
    this.#channel = channel;
    this.#messages = [];
    this.#hasMore = true;
    this.#listenLive(channel);
    this.#root.replaceChildren(el('p', { className: 'messages__notice', text: 'Loading...' }));
    await this.#loadOlder();
    this.#root.scrollTop = this.#root.scrollHeight;
  }

  close() {
    this.#stream?.close();
    this.#stream = null;
    this.#channel = null;
    this.#messages = [];
    this.#root.replaceChildren();
  }

  remove(messageId) {
    this.#messages = this.#messages.filter((message) => message.id !== messageId);
    this.#renderKeepingScroll();
  }

  #listenLive(channel) {
    this.#stream?.close();
    this.#stream = new EventSource(`/api/channels/${encodeURIComponent(channel.id)}/live`);
    this.#stream.addEventListener('message', (event) => {
      if (channel === this.#channel) this.#applyLive(JSON.parse(event.data));
    });
  }

  #applyLive(event) {
    if (event.mentions) this.#renderer.addMentions(event.mentions);

    if (event.type === 'deleted') return this.remove(event.messageId);

    const index = this.#messages.findIndex((message) => message.id === event.message.id);
    if (index !== -1) {
      this.#messages[index] = event.message;
      return this.#renderKeepingScroll();
    }

    if (event.type === 'created') {
      const nearBottom = this.#root.scrollHeight - this.#root.scrollTop - this.#root.clientHeight < STICK_TO_BOTTOM_DISTANCE;
      this.#messages.push(event.message);
      this.#messages.sort((a, b) => a.createdAt - b.createdAt);
      this.#renderKeepingScroll();
      if (nearBottom) this.#root.scrollTop = this.#root.scrollHeight;
    }
  }

  async #loadOlder() {
    if (this.#loading || !this.#hasMore || !this.#channel) return;
    this.#loading = true;
    const channel = this.#channel;

    try {
      const before = this.#messages[0]?.createdAt;
      const query = before ? `?before=${encodeURIComponent(before)}` : '';
      const data = await Api.get(`/api/channels/${encodeURIComponent(channel.id)}/messages${query}`);
      if (channel !== this.#channel) return;

      this.#renderer.addMentions(data.mentions);
      const known = new Set(this.#messages.map((message) => message.id));
      const older = data.messages.reverse().filter((message) => !known.has(message.id));
      this.#messages = [...older, ...this.#messages];
      this.#hasMore = data.hasMore;
      this.#renderKeepingScroll();
    } catch (error) {
      this.#hasMore = false;
      this.#root.replaceChildren(el('p', { className: 'messages__notice', text: error.message }));
    } finally {
      this.#loading = false;
    }

    if (this.#hasMore && this.#root.scrollHeight <= this.#root.clientHeight) this.#loadOlder();
  }

  #renderKeepingScroll() {
    const distanceFromBottom = this.#root.scrollHeight - this.#root.scrollTop;
    const notice = this.#hasMore
      ? []
      : [
          el('p', {
            className: 'messages__notice',
            text: this.#messages.length ? `This is the beginning of #${this.#channel.name} in the archive.` : 'Nothing has been archived in this channel yet.',
          }),
        ];
    this.#root.replaceChildren(...notice, this.#renderer.renderList(this.#messages));
    this.#renderer.stopHiddenAnimations();
    this.#root.scrollTop = this.#root.scrollHeight - distanceFromBottom;
  }
}
