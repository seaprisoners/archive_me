import { el } from './dom.js';
import { Api } from './Api.js';
import { deletedEntry, quietButton } from './DeletedEntry.js';
import { copyableId } from './IdLine.js';
import { formatTimestamp } from './format.js';

const SECTIONS = {
  'deleted-messages': {
    title: 'Deleted Messages',
    intro: '',
  },
  backup: {
    title: 'Backup',
    intro: 'A snapshot of every chat. Unzip it and open index.html. It is not encrypted, so keep it somewhere safe.',
  },
};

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
  #loadNumber = 0;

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
    return you.isOwner;
  }

  open(guild, you) {
    this.#guild = guild;
    this.#heading.textContent = guild.name;
    const allowed = {
      'deleted-messages': you.isOwner,
      backup: you.isOwner,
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
    this.#loadNumber = this.#loadNumber + 1;
    this.#root.hidden = true;
    this.#list.replaceChildren();
  }

  async #show(section) {
    this.#loadNumber = this.#loadNumber + 1;
    const loadNumber = this.#loadNumber;
    for (const tab of this.#tabs) {
      tab.classList.toggle('is-selected', tab.dataset.section === section);
    }
    this.#title.textContent = SECTIONS[section].title;
    this.#intro.textContent = SECTIONS[section].intro;
    this.#list.replaceChildren(notice('Loading...'));

    try {
      let nodes = [];
      if (section === 'deleted-messages') {
        nodes = await this.#loadDeletedMessages();
      } else if (section === 'backup') {
        nodes = [this.#backupButton()];
      }

      if (loadNumber !== this.#loadNumber) {
        return;
      }
      this.#list.replaceChildren();
      if (nodes.length === 0) {
        this.#list.append(notice('Nothing here yet.'));
      }
      for (const node of nodes) {
        this.#list.append(node);
      }
    } catch (error) {
      if (loadNumber === this.#loadNumber) {
        this.#list.replaceChildren(notice(error.message));
      }
    }
  }

  #showOlderButton(text, loadOlder) {
    const button = el('button', { className: 'button button--secondary', text: text, attrs: { type: 'button' } });
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        for (const node of await loadOlder()) {
          button.before(node);
        }
        button.remove();
      } catch (error) {
        button.textContent = error.message;
      }
    });
    return button;
  }

  async #loadDeletedMessages(before) {
    let query = '';
    if (before !== undefined) {
      query = `?before=${encodeURIComponent(before)}`;
    }
    const data = await Api.get(`/api/guilds/${encodeURIComponent(this.#guild.id)}/deleted${query}`);
    this.#renderer.addMentions(data.mentions);
    const nodes = [];
    for (const message of data.messages) {
      nodes.push(this.#deletedMessageEntry(message));
    }
    if (data.hasMore) {
      const oldestId = data.messages[data.messages.length - 1].id;
      nodes.push(this.#showOlderButton('Show older messages', () => this.#loadDeletedMessages(oldestId)));
    }
    return nodes;
  }

  #deletedMessageEntry(message) {
    let deletedBy = 'Unknown';
    if (message.deletedBy) {
      deletedBy = message.deletedBy;
    }
    if (message.deletedByIsGuess) {
      deletedBy = `${deletedBy} (probably)`;
    }
    const facts = [{ label: 'Deleted by', value: el('strong', { text: deletedBy }) }];
    if (message.deletedById) {
      facts.push({ label: 'User ID', value: copyableId(message.deletedById) });
    }
    facts.push({ label: 'When', value: formatTimestamp(message.deletedAt) });
    facts.push({ label: 'Channel', value: `#${message.channelName}` });
    if (message.reason) {
      facts.push({ label: 'Reason', value: message.reason });
    }

    const buttons = [
      quietButton('Erase forever', 'button--quiet-danger', () => {
        this.#erase(message);
      }),
    ];
    return deletedEntry(this.#renderer.renderMessage(message, { first: true }), facts, buttons);
  }

  async #erase(message) {
    const confirmed = await this.#confirm.ask({
      title: 'Erase forever?',
      text: 'This message will be permanently removed from the archive. This cannot be undone.',
      confirmLabel: 'Erase forever',
    });
    if (!confirmed) {
      return;
    }
    try {
      await Api.post(`/api/deleted/${encodeURIComponent(message.id)}/erase`);
      await this.#show('deleted-messages');
    } catch (error) {
      await this.#show('deleted-messages');
      this.#intro.textContent = error.message;
    }
  }

  #backupButton() {
    const timeZone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const address = `/api/guilds/${encodeURIComponent(this.#guild.id)}/backup?tz=${timeZone}`;
    return el('a', { className: 'button button--primary', text: 'Download backup', attrs: { href: address, download: '' } });
  }
}
