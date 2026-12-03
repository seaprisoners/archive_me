import { el } from './dom.js';
import { Api } from './Api.js';
import { formatTimestamp } from './format.js';

const DESCRIBE = {
  message_deleted: (entry) => ['deleted a message', entry.target && `by ${entry.target.authorName}`],
  message_restored: (entry) => ['restored a message', entry.target && `by ${entry.target.authorName}`],
  message_erased: () => ['permanently erased a message'],
  discord_bulk_delete: (entry) => [`bulk deleted ${entry.itemCount} messages on Discord (moved to the recycle bin)`],
  channel_deleted_on_discord: () => ['A channel was deleted on Discord (the archive kept it)'],
  bot_removed: () => ['The bot was removed from the server (the archive is kept for 30 days)'],
  archive_channel_added: () => ['started archiving a channel'],
  archive_channel_removed: () => ['stopped archiving a channel'],
  archive_settings_changed: () => ['changed the archive settings'],
};

const SECTIONS = {
  'audit-log': {
    title: 'Audit Log',
    intro: 'Every moderation action in the archive. Nobody can edit or delete these entries, not even the owner.',
  },
  'recycle-bin': {
    title: 'Recycle Bin',
    intro: 'Messages deleted by admins, or bulk deleted on Discord, wait here. Only you, the owner, can restore them or erase them for good.',
  },
  'deleted-messages': {
    title: 'Deleted Messages',
    intro: 'Messages deleted on Discord in the last 30 days (only if the log is turned on with /archive settings).',
  },
};

export class ServerSettings {
  #root;
  #heading;
  #title;
  #intro;
  #list;
  #tabs;
  #renderer;
  #confirm;
  #guild = null;

  constructor({ root, heading, title, intro, list, closeButton, renderer, confirmDialog }) {
    this.#root = root;
    this.#heading = heading;
    this.#title = title;
    this.#intro = intro;
    this.#list = list;
    this.#renderer = renderer;
    this.#confirm = confirmDialog;
    this.#tabs = [...root.querySelectorAll('[data-section]')];

    for (const tab of this.#tabs) tab.addEventListener('click', () => this.#show(tab.dataset.section));
    closeButton.addEventListener('click', () => this.close());
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !root.hidden && document.getElementById('confirm-modal').hidden) this.close();
    });
  }

  static canOpen(you) {
    return you.isAdmin || you.isOwner || you.canModerate;
  }

  open(guild, you) {
    this.#guild = guild;
    this.#heading.textContent = guild.name;
    const allowed = { 'audit-log': you.isAdmin, 'recycle-bin': you.isOwner, 'deleted-messages': you.canModerate };
    for (const tab of this.#tabs) tab.hidden = !allowed[tab.dataset.section];
    this.#root.hidden = false;
    this.#show(this.#tabs.find((tab) => !tab.hidden)?.dataset.section);
  }

  close() {
    this.#root.hidden = true;
    this.#list.replaceChildren();
  }

  async #show(section) {
    if (!section) return;
    for (const tab of this.#tabs) tab.classList.toggle('is-selected', tab.dataset.section === section);
    this.#title.textContent = SECTIONS[section].title;
    this.#intro.textContent = SECTIONS[section].intro;
    this.#list.replaceChildren(el('p', { className: 'messages__notice', text: 'Loading...' }));

    try {
      const loaders = {
        'audit-log': () => this.#loadAuditLog(),
        'recycle-bin': () => this.#loadRecycleBin(),
        'deleted-messages': () => this.#loadDeletedMessages(),
      };
      const nodes = await loaders[section]();
      this.#list.replaceChildren(...(nodes.length ? nodes : [el('p', { className: 'messages__notice', text: 'Nothing here yet.' })]));
    } catch (error) {
      this.#list.replaceChildren(el('p', { className: 'messages__notice', text: error.message }));
    }
  }

  async #loadAuditLog() {
    const { entries } = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/audit-log`);
    return entries.map((entry) => {
      const [action, target] = (DESCRIBE[entry.action] ?? (() => [entry.action]))(entry);
      const summary = el('div', { className: 'audit-entry__summary' }, [
        ...(entry.actor ? [el('strong', { text: entry.actor.name }), ' '] : []),
        action,
        ...(target ? [' ', target] : []),
        ...(entry.channelName ? [' in ', el('strong', { text: `#${entry.channelName}` })] : []),
      ]);
      const details = [];
      if (entry.target?.content) details.push(el('div', { className: 'audit-entry__detail', text: `“${entry.target.content}”` }));
      if (entry.reason) details.push(el('div', { className: 'audit-entry__detail', text: `Reason: ${entry.reason}` }));

      const avatar = entry.actor
        ? el('img', { className: 'audit-entry__avatar', attrs: { src: entry.actor.avatarUrl, alt: '' } })
        : el('div', { className: 'audit-entry__avatar' });
      return el('div', { className: 'audit-entry' }, [
        avatar,
        el('div', {}, [summary, ...details, el('div', { className: 'audit-entry__time', text: formatTimestamp(entry.createdAt) })]),
      ]);
    });
  }

  async #loadRecycleBin() {
    const data = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/recycle-bin`);
    this.#renderer.addMentions(data.mentions);
    return data.messages.map((message) => {
      const restore = el('button', { className: 'button button--primary', text: 'Restore', attrs: { type: 'button' } });
      const erase = el('button', { className: 'button button--danger', text: 'Erase forever', attrs: { type: 'button' } });
      restore.addEventListener('click', () => this.#ownerAction(message, 'restore'));
      erase.addEventListener('click', () => this.#ownerAction(message, 'erase'));

      const meta = [`Deleted by ${message.deletedBy} · ${formatTimestamp(message.deletedAt)} · #${message.channelName}`];
      if (message.reason) meta.push(`Reason: ${message.reason}`);
      return el('div', { className: 'bin-entry' }, [
        this.#renderer.renderMessage(message, { first: true, actions: false }),
        ...meta.map((text) => el('div', { className: 'bin-entry__meta', text })),
        el('div', { className: 'bin-entry__buttons' }, [restore, erase]),
      ]);
    });
  }

  async #ownerAction(message, action) {
    if (action === 'erase') {
      const confirmed = await this.#confirm.ask({
        title: 'Erase forever?',
        text: 'This message will be permanently removed from the archive. This cannot be undone.',
        confirmLabel: 'Erase forever',
      });
      if (!confirmed) return;
    }
    try {
      await Api.post(`/api/recycle-bin/${encodeURIComponent(message.id)}/${action}`);
      await this.#show('recycle-bin');
    } catch (error) {
      await this.#show('recycle-bin');
      this.#intro.textContent = error.message;
    }
  }

  async #loadDeletedMessages() {
    const data = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/deleted`);
    this.#renderer.addMentions(data.mentions);
    const notice = data.logEnabled
      ? []
      : [el('p', { className: 'messages__notice', text: 'The log is turned off. An admin can turn it on with /archive settings deleted-log:True' })];
    return [
      ...notice,
      ...data.messages.map((message) =>
        el('div', { className: 'bin-entry' }, [
          this.#renderer.renderMessage(message, { first: true, actions: false }),
          el('div', { className: 'bin-entry__meta', text: `Deleted on Discord ${formatTimestamp(message.deletedAt)} · #${message.channelName}` }),
        ]),
      ),
    ];
  }
}
