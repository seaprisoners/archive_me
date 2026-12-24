import { el, avatarImage } from './dom.js';
import { Api } from './Api.js';
import { formatTimestamp } from './format.js';

const ACTION_TEXT = {
  message_deleted: 'deleted a message',
  message_restored: 'restored a message',
  message_erased: 'permanently erased a message',
  discord_bulk_delete: 'Someone bulk deleted messages on Discord. They were moved to the recycle bin',
  channel_deleted_on_discord: 'A channel was deleted on Discord. The archive kept it',
  bot_removed: 'The bot was removed from the server. The archive is kept for 30 days',
  archive_channel_added: 'started archiving a channel',
  archive_channel_removed: 'stopped archiving a channel',
  archive_settings_changed: 'changed the archive settings',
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

function describe(entry) {
  let text = entry.action;
  if (Object.hasOwn(ACTION_TEXT, entry.action)) {
    text = ACTION_TEXT[entry.action];
  }
  if (entry.action === 'discord_bulk_delete') {
    text = `${text} (${entry.itemCount})`;
  }
  return text;
}

function notice(text) {
  return el('p', { className: 'messages__notice', text: text });
}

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
    this.#tabs = root.querySelectorAll('[data-section]');

    for (const tab of this.#tabs) {
      tab.addEventListener('click', () => {
        this.#show(tab.dataset.section);
      });
    }
    closeButton.addEventListener('click', () => {
      this.close();
    });
    document.addEventListener('keydown', (event) => {
      const confirmOpen = !document.getElementById('confirm-modal').hidden;
      if (event.key === 'Escape' && !root.hidden && !confirmOpen) {
        this.close();
      }
    });
  }

  static canOpen(you) {
    return you.isAdmin || you.isOwner || you.canModerate;
  }

  open(guild, you) {
    this.#guild = guild;
    this.#heading.textContent = guild.name;
    const allowed = {
      'audit-log': you.isAdmin,
      'recycle-bin': you.isOwner,
      'deleted-messages': you.canModerate,
    };

    let firstSection = null;
    for (const tab of this.#tabs) {
      const section = tab.dataset.section;
      tab.hidden = !allowed[section];
      if (allowed[section] && firstSection === null) {
        firstSection = section;
      }
    }
    this.#root.hidden = false;
    if (firstSection !== null) {
      this.#show(firstSection);
    }
  }

  close() {
    this.#root.hidden = true;
    this.#list.replaceChildren();
  }

  async #show(section) {
    for (const tab of this.#tabs) {
      tab.classList.toggle('is-selected', tab.dataset.section === section);
    }
    this.#title.textContent = SECTIONS[section].title;
    this.#intro.textContent = SECTIONS[section].intro;
    this.#list.replaceChildren(notice('Loading...'));

    try {
      let nodes = [];
      if (section === 'audit-log') {
        nodes = await this.#loadAuditLog();
      } else if (section === 'recycle-bin') {
        nodes = await this.#loadRecycleBin();
      } else if (section === 'deleted-messages') {
        nodes = await this.#loadDeletedMessages();
      }

      this.#list.replaceChildren();
      if (nodes.length === 0) {
        this.#list.append(notice('Nothing here yet.'));
      }
      for (const node of nodes) {
        this.#list.append(node);
      }
    } catch (error) {
      this.#list.replaceChildren(notice(error.message));
    }
  }

  async #loadAuditLog(before) {
    let query = '';
    if (before !== undefined) {
      query = `?before=${encodeURIComponent(before)}`;
    }
    const data = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/audit-log${query}`);
    const nodes = [];
    for (const entry of data.entries) {
      nodes.push(this.#auditEntry(entry));
    }
    if (data.hasMore) {
      nodes.push(this.#showOlderButton(data.entries[data.entries.length - 1].id));
    }
    return nodes;
  }

  #showOlderButton(oldestId) {
    const button = el('button', { className: 'button button--secondary', text: 'Show older entries', attrs: { type: 'button' } });
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        for (const node of await this.#loadAuditLog(oldestId)) {
          button.before(node);
        }
        button.remove();
      } catch (error) {
        button.textContent = error.message;
      }
    });
    return button;
  }

  #auditEntry(entry) {
    const summary = el('div', { className: 'audit-entry__summary' });
    if (entry.actor) {
      summary.append(el('strong', { text: entry.actor.name }), ' ');
    }
    summary.append(describe(entry));
    if (entry.target) {
      summary.append(' by ', el('strong', { text: entry.target.authorName }));
    }
    if (entry.channelName) {
      summary.append(' in ', el('strong', { text: `#${entry.channelName}` }));
    }

    const details = el('div', {}, [summary]);
    if (entry.target && entry.target.content) {
      details.append(el('div', { className: 'audit-entry__detail', text: `“${entry.target.content}”` }));
    }
    if (entry.reason) {
      details.append(el('div', { className: 'audit-entry__detail', text: `Reason: ${entry.reason}` }));
    }
    details.append(el('div', { className: 'audit-entry__time', text: formatTimestamp(entry.createdAt) }));

    let picture = el('div', { className: 'audit-entry__avatar' });
    if (entry.actor) {
      picture = avatarImage(entry.actor.avatarUrl, 'audit-entry__avatar');
    }
    return el('div', { className: 'audit-entry' }, [picture, details]);
  }

  async #loadRecycleBin() {
    const data = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/recycle-bin`);
    this.#renderer.addMentions(data.mentions);
    const nodes = [];
    for (const message of data.messages) {
      const restore = el('button', { className: 'button button--primary', text: 'Restore', attrs: { type: 'button' } });
      const erase = el('button', { className: 'button button--danger', text: 'Erase forever', attrs: { type: 'button' } });
      restore.addEventListener('click', () => {
        this.#ownerAction(message, 'restore');
      });
      erase.addEventListener('click', () => {
        this.#ownerAction(message, 'erase');
      });

      const entry = el('div', { className: 'bin-entry' }, [this.#renderer.renderMessage(message, { first: true, actions: false })]);
      entry.append(el('div', { className: 'bin-entry__meta' }, [
        'Deleted by ',
        el('strong', { text: message.deletedBy }),
        ` · ${formatTimestamp(message.deletedAt)} · #${message.channelName}`,
      ]));
      if (message.reason) {
        entry.append(el('div', { className: 'bin-entry__meta', text: `Reason: ${message.reason}` }));
      }
      entry.append(el('div', { className: 'bin-entry__buttons' }, [restore, erase]));
      nodes.push(entry);
    }
    return nodes;
  }

  async #ownerAction(message, action) {
    if (action === 'erase') {
      const answer = await this.#confirm.ask({
        title: 'Erase forever?',
        text: 'This message will be permanently removed from the archive. This cannot be undone.',
        confirmLabel: 'Erase forever',
      });
      if (answer === null) {
        return;
      }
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
    const nodes = [];
    if (!data.logEnabled) {
      nodes.push(notice('The log is turned off. An admin can turn it on with /archive settings deleted-log:True'));
    }
    for (const message of data.messages) {
      nodes.push(el('div', { className: 'bin-entry' }, [
        this.#renderer.renderMessage(message, { first: true, actions: false }),
        el('div', { className: 'bin-entry__meta', text: `Deleted on Discord ${formatTimestamp(message.deletedAt)} · #${message.channelName}` }),
      ]));
    }
    return nodes;
  }
}
