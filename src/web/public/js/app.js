import { Api } from './Api.js';
import { MessageRenderer } from './MessageRenderer.js';
import { ServerRail } from './ServerRail.js';
import { ChannelList } from './ChannelList.js';
import { MessageView } from './MessageView.js';
import { UserPanel } from './UserPanel.js';
import { ServerMenu } from './ServerMenu.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { SettingsModal } from './SettingsModal.js';
import { SearchBar } from './SearchBar.js';
import { ServerSettings } from './ServerSettings.js';
import { AnalyticsView } from './AnalyticsView.js';

const RETRY_DELAY_MS = 3000;

function byId(id) {
  return document.getElementById(id);
}

class App {
  #guild = null;
  #you = null;
  #channels = [];

  constructor() {
    this.emptyState = byId('empty-state');
    this.chatHeader = byId('chat-header');
    this.chatTitle = byId('chat-title');
    this.deletedBadge = byId('chat-deleted-badge');

    this.confirm = new ConfirmDialog({
      modal: byId('confirm-modal'),
      title: byId('confirm-title'),
      text: byId('confirm-text'),
      reasonBox: byId('confirm-reason-box'),
      reasonInput: byId('confirm-reason'),
      ok: byId('confirm-ok'),
      cancel: byId('confirm-cancel'),
    });
    this.settings = new SettingsModal({
      modal: byId('settings-modal'),
      closeButton: byId('settings-close'),
      forgetButton: byId('forget-me-button'),
      confirmDialog: this.confirm,
    });
    this.userPanel = new UserPanel({
      avatar: byId('user-avatar'),
      displayName: byId('user-display-name'),
      username: byId('user-username'),
      settingsButton: byId('settings-button'),
      onSettings: () => {
        this.settings.open();
      },
    });
    this.serverMenu = new ServerMenu({
      button: byId('server-name'),
      nameText: byId('server-name-text'),
      menu: byId('server-menu'),
      analyticsButton: byId('analytics-button'),
      settingsButton: byId('server-settings-button'),
      onAnalytics: () => {
        this.#showAnalytics();
      },
      onSettings: () => {
        this.serverSettings.open(this.#guild, this.#you);
      },
    });
    this.analytics = new AnalyticsView({
      root: byId('analytics'),
      select: byId('analytics-channel'),
      content: byId('analytics-content'),
    });
    for (const button of document.querySelectorAll('.mobile-back')) {
      button.addEventListener('click', () => {
        this.#showChatOnPhones(false);
      });
    }
    this.rail = new ServerRail(byId('server-rail'), (guild) => {
      this.#selectGuild(guild);
    });
    this.channelList = new ChannelList(byId('channel-list'), (channel) => {
      this.#openChannel(channel, true);
    });
  }

  async start() {
    const me = await Api.get('/api/me');
    this.userPanel.show(me);

    this.renderer = new MessageRenderer({
      onDelete: (message) => {
        this.#deleteMessage(message);
      },
    });
    this.messages = new MessageView(byId('messages'), this.renderer);
    this.search = new SearchBar({
      root: byId('search'),
      input: byId('search-input'),
      popout: byId('search-popout'),
      results: byId('search-results'),
      resultsList: byId('search-results-list'),
      resultsTitle: byId('search-results-title'),
      resultsClose: byId('search-results-close'),
      renderer: this.renderer,
      onJump: (message) => {
        this.#jumpToMessage(message);
      },
    });
    this.serverSettings = new ServerSettings({
      root: byId('server-settings'),
      heading: byId('server-settings-heading'),
      title: byId('server-settings-title'),
      intro: byId('server-settings-intro'),
      list: byId('server-settings-list'),
      closeButton: byId('server-settings-close'),
      renderer: this.renderer,
      confirmDialog: this.confirm,
    });

    await this.#loadGuilds();
  }

  async #loadGuilds() {
    try {
      const guilds = await Api.get('/api/guilds');
      this.rail.render(guilds);
    } catch (error) {
      this.#showEmpty(error.message);
      if (error.status === 503) {
        setTimeout(() => {
          this.#loadGuilds();
        }, RETRY_DELAY_MS);
      }
    }
  }

  async #selectGuild(guild) {
    this.#guild = guild;
    this.#you = null;
    this.rail.select(guild.id);
    this.serverMenu.show(guild, false);
    this.search.setGuild(guild);
    this.analytics.close();
    this.messages.close();
    this.chatHeader.hidden = true;
    this.#showChatOnPhones(false);

    try {
      const data = await Api.get(`/api/guilds/${encodeURIComponent(guild.id)}/channels`);
      if (this.#guild !== guild) {
        return;
      }
      this.#you = data.you;
      this.#channels = data.channels;
      this.renderer.canDelete = data.you.isAdmin;
      this.serverMenu.show(guild, ServerSettings.canOpen(data.you));
      this.channelList.render(data);
      this.emptyState.hidden = true;
      const first = this.#findChannel(this.channelList.firstChannelId());
      this.#openChannel(first, false);
    } catch (error) {
      this.channelList.clear();
      if (error.status === 404) {
        this.#showEmpty('There is nothing archived here that you can see.');
      } else {
        this.#showEmpty(error.message);
      }
    }
  }

  #findChannel(channelId) {
    for (const channel of this.#channels) {
      if (channel.id === channelId) {
        return channel;
      }
    }
    return null;
  }

  #showChannel(channel, showOnPhones) {
    if (showOnPhones) {
      this.#showChatOnPhones(true);
    }
    this.analytics.close();
    this.emptyState.hidden = true;
    this.chatHeader.hidden = false;
    this.chatTitle.textContent = channel.name;
    this.deletedBadge.hidden = !channel.deletedAt;
    this.channelList.select(channel.id);
  }

  #openChannel(channel, showOnPhones) {
    if (channel === null) {
      return;
    }
    this.#showChannel(channel, showOnPhones);
    this.messages.open(channel);
  }

  #jumpToMessage(message) {
    const channel = this.#findChannel(message.channelId);
    if (channel === null) {
      return;
    }
    this.#showChannel(channel, true);
    this.messages.jumpTo(channel, message.id);
  }

  async #deleteMessage(message) {
    const answer = await this.confirm.ask({
      title: 'Delete message',
      text: 'The message is hidden from the archive and moved to the recycle bin, where only the server owner can restore or erase it. This is recorded in the audit log. It does not delete anything on Discord.',
      confirmLabel: 'Delete',
      askReason: true,
    });
    if (answer === null) {
      return;
    }

    try {
      await Api.post(`/api/messages/${encodeURIComponent(message.id)}/delete`, { reason: answer.reason });
      this.messages.remove(message.id);
    } catch (error) {
      await this.confirm.ask({ title: 'Could not delete', text: error.message, confirmLabel: 'OK' });
    }
  }

  #showAnalytics() {
    this.messages.close();
    this.search.reset();
    this.chatHeader.hidden = true;
    this.emptyState.hidden = true;
    this.channelList.select(null);
    this.analytics.open(this.#guild, this.#channels);
    this.#showChatOnPhones(true);
  }

  #showChatOnPhones(show) {
    document.body.classList.toggle('show-chat', show);
  }

  #showEmpty(text) {
    this.emptyState.textContent = text;
    this.emptyState.hidden = false;
  }
}

const app = new App();
app.start();
