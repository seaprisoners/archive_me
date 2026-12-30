import { el } from './dom.js';
import { Api } from './Api.js';

const LOAD_MORE_DISTANCE = 200;
const STICK_TO_BOTTOM_DISTANCE = 100;
const HIGHLIGHT_MS = 2500;

export class MessageView {
  #root;
  #list = el('div');
  #followNewest = false;
  #lastScrollTop = 0;
  #renderer;
  #channel = null;
  #visitNumber = 0;
  #messages = [];
  #hasMore = false;
  #hasNewer = false;
  #loading = false;
  #stream = null;
  #highlightId = null;
  #highlightTimer = null;

  constructor(root, renderer) {
    this.#root = root;
    this.#renderer = renderer;
    root.replaceChildren(this.#list);

    // pictures load after their message is shown and push everything down
    const sizeChanges = new ResizeObserver(() => {
      if (this.#followNewest) {
        this.#scrollToBottom();
      }
    });
    sizeChanges.observe(root);
    sizeChanges.observe(this.#list);

    root.addEventListener('scroll', () => {
      this.#onScroll();
    });
  }

  async open(channel) {
    this.#start(channel);
    const visitNumber = this.#visitNumber;
    await this.#loadOlder();
    if (visitNumber === this.#visitNumber) {
      this.#followNewest = true;
      this.#scrollToBottom();
    }
  }

  async jumpTo(channel, messageId) {
    this.#start(channel);
    const query = `?around=${encodeURIComponent(messageId)}`;
    const data = await this.#fetchPage(query);
    if (data === null) {
      return;
    }

    this.#messages = data.messages;
    this.#hasMore = data.hasMore;
    this.#hasNewer = data.hasNewer;
    this.#highlight(messageId);
    this.#render();

    const row = this.#findRow(messageId);
    if (row !== null) {
      row.scrollIntoView({ block: 'center' });
    }
  }

  close() {
    this.#stopListening();
    this.#visitNumber = this.#visitNumber + 1;
    this.#channel = null;
    this.#messages = [];
    this.#list.replaceChildren();
  }

  remove(messageId) {
    const kept = [];
    for (const message of this.#messages) {
      if (message.id !== messageId) {
        kept.push(message);
      }
    }
    this.#messages = kept;
    this.#renderKeepingBottom();
  }

  #start(channel) {
    this.#visitNumber = this.#visitNumber + 1;
    this.#channel = channel;
    this.#messages = [];
    this.#hasMore = true;
    this.#hasNewer = false;
    this.#loading = false;
    this.#highlightId = null;
    this.#followNewest = false;
    this.#listenLive(channel);
    this.#showNotice('Loading...');
  }

  #onScroll() {
    const scrolledUp = this.#root.scrollTop < this.#lastScrollTop;
    this.#lastScrollTop = this.#root.scrollTop;
    const nearBottom = this.#distanceFromBottom() < STICK_TO_BOTTOM_DISTANCE;
    if (nearBottom && !this.#hasNewer) {
      this.#followNewest = true;
    } else if (scrolledUp) {
      this.#followNewest = false;
    }

    if (this.#root.scrollTop < LOAD_MORE_DISTANCE) {
      this.#loadOlder();
    }
    if (this.#distanceFromBottom() < LOAD_MORE_DISTANCE) {
      this.#loadNewer();
    }
  }

  #stopListening() {
    if (this.#stream !== null) {
      this.#stream.close();
      this.#stream = null;
    }
  }

  #listenLive(channel) {
    this.#stopListening();
    this.#stream = new EventSource(`/api/channels/${encodeURIComponent(channel.id)}/live`);
    this.#stream.addEventListener('message', (event) => {
      if (channel === this.#channel) {
        this.#applyLive(JSON.parse(event.data));
      }
    });
  }

  #applyLive(event) {
    if (event.mentions) {
      this.#renderer.addMentions(event.mentions);
    }

    if (event.type === 'deleted') {
      this.remove(event.messageId);
      return;
    }

    for (let i = 0; i < this.#messages.length; i++) {
      if (this.#messages[i].id === event.message.id) {
        this.#messages[i] = event.message;
        this.#replaceRow(i);
        return;
      }
    }

    if (event.type === 'created' && !this.#hasNewer) {
      this.#addNewest(event.message);
    }
  }

  #addNewest(message) {
    const newest = this.#messages[this.#messages.length - 1];
    if (newest === undefined || message.createdAt < newest.createdAt) {
      this.#messages.push(message);
      this.#messages.sort((a, b) => a.createdAt - b.createdAt);
      this.#renderKeepingBottom();
      return;
    }
    this.#messages.push(message);
    this.#list.append(this.#renderer.renderList([message], newest));
  }

  #replaceRow(index) {
    const message = this.#messages[index];
    const oldRow = this.#findRow(message.id);
    if (oldRow === null) {
      return;
    }
    const newRow = this.#renderer.renderMessage(message, { first: oldRow.classList.contains('message--first'), actions: true });
    oldRow.replaceWith(newRow);
    this.#renderer.stopHiddenAnimations();
  }

  async #loadOlder() {
    if (this.#loading || !this.#hasMore || this.#channel === null) {
      return;
    }

    let query = '';
    if (this.#messages.length > 0) {
      query = `?before=${encodeURIComponent(this.#messages[0].createdAt)}`;
    }
    const data = await this.#fetchPage(query);
    if (data === null) {
      return;
    }

    const older = this.#onlyNew(data.messages);
    for (const message of this.#messages) {
      older.push(message);
    }
    this.#messages = older;
    this.#hasMore = data.hasMore;
    this.#renderKeepingBottom();

    if (this.#hasMore && this.#root.scrollHeight <= this.#root.clientHeight) {
      await this.#loadOlder();
    }
  }

  async #loadNewer() {
    if (this.#loading || !this.#hasNewer || this.#channel === null || this.#messages.length === 0) {
      return;
    }

    const newest = this.#messages[this.#messages.length - 1];
    const data = await this.#fetchPage(`?after=${encodeURIComponent(newest.createdAt)}`);
    if (data === null) {
      return;
    }

    for (const message of this.#onlyNew(data.messages)) {
      this.#messages.push(message);
    }
    this.#hasNewer = data.hasNewer;
    this.#renderKeepingTop();
  }

  async #fetchPage(query) {
    const channel = this.#channel;
    const visitNumber = this.#visitNumber;
    this.#loading = true;
    try {
      const data = await Api.get(`/api/channels/${encodeURIComponent(channel.id)}/messages${query}`);
      if (visitNumber !== this.#visitNumber) {
        return null;
      }
      this.#renderer.addMentions(data.mentions);
      return data;
    } catch (error) {
      if (visitNumber === this.#visitNumber) {
        this.#hasMore = false;
        this.#hasNewer = false;
        this.#showNotice(error.message);
      }
      return null;
    } finally {
      if (visitNumber === this.#visitNumber) {
        this.#loading = false;
      }
    }
  }

  #onlyNew(messages) {
    const known = new Set();
    for (const message of this.#messages) {
      known.add(message.id);
    }
    const fresh = [];
    for (const message of messages) {
      if (!known.has(message.id)) {
        fresh.push(message);
      }
    }
    return fresh;
  }

  #highlight(messageId) {
    this.#highlightId = messageId;
    clearTimeout(this.#highlightTimer);
    this.#highlightTimer = setTimeout(() => {
      const row = this.#findRow(messageId);
      if (row !== null) {
        row.classList.remove('message--highlight');
      }
      this.#highlightId = null;
    }, HIGHLIGHT_MS);
  }

  #findRow(messageId) {
    for (const row of this.#root.querySelectorAll('.message')) {
      if (row.dataset.id === messageId) {
        return row;
      }
    }
    return null;
  }

  #showNotice(text) {
    this.#list.replaceChildren(el('p', { className: 'messages__notice', text: text }));
  }

  #distanceFromBottom() {
    return this.#root.scrollHeight - this.#root.scrollTop - this.#root.clientHeight;
  }

  #scrollToBottom() {
    this.#root.scrollTop = this.#root.scrollHeight;
    this.#lastScrollTop = this.#root.scrollTop;
  }

  #renderKeepingBottom() {
    const fromBottom = this.#root.scrollHeight - this.#root.scrollTop;
    this.#render();
    this.#root.scrollTop = this.#root.scrollHeight - fromBottom;
  }

  #renderKeepingTop() {
    const fromTop = this.#root.scrollTop;
    this.#render();
    this.#root.scrollTop = fromTop;
  }

  #render() {
    this.#list.replaceChildren();
    if (!this.#hasMore) {
      let text = 'Nothing has been archived in this channel yet.';
      if (this.#messages.length > 0) {
        text = `This is the beginning of #${this.#channel.name} in the archive.`;
      }
      this.#list.append(el('p', { className: 'messages__notice', text: text }));
    }
    this.#list.append(this.#renderer.renderList(this.#messages));
    this.#renderer.stopHiddenAnimations();

    if (this.#highlightId !== null) {
      const row = this.#findRow(this.#highlightId);
      if (row !== null) {
        row.classList.add('message--highlight');
      }
    }
  }
}
