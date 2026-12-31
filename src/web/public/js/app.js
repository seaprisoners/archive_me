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
import { PinList } from './PinList.js';
import { AnalyticsView } from './AnalyticsView.js';
import { formatDay } from './format.js';

const RETRY_DELAY_MS = 3000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function byId(id) {
  return document.getElementById(id);
}

class App {
  #guild = null;
  #you = null;
  #myId = null;
  #channels = [];
  #openedChannel = null;
  #undecidedSince = null;

  constructor() {
    this.emptyState = byId('empty-state');
    this.chatHeader = byId('chat-header');
    this.chatTitle = byId('chat-title');
    this.channelChoice = byId('channel-choice');
    this.guildChoice = byId('guild-choice');
    this.guildChoiceText = byId('guild-choice-text');
    byId('guild-keep').addEventListener('click', () => {
      this.#keepGuild();
    });
    byId('guild-delete').addEventListener('click', () => {
      this.#deleteGuild();
    });
    byId('channel-keep').addEventListener('click', () => {
      this.#keepChannel();
    });
    byId('channel-delete').addEventListener('click', () => {
      this.#deleteChannel();
    });

    this.confirm = new ConfirmDialog({
      modal: byId('confirm-modal'),
      title: byId('confirm-title'),
      text: byId('confirm-text'),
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
    this.#myId = me.id;

    this.renderer = new MessageRenderer({
      onDelete: (message) => {
        this.#deleteOwnMessage(message);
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
    this.pins = new PinList({
      root: byId('pins'),
      button: byId('pins-button'),
      panel: byId('pins-panel'),
      list: byId('pins-list'),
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
    this.channelChoice.hidden = true;
    this.guildChoice.hidden = true;
    this.#undecidedSince = null;
    this.#showChatOnPhones(false);

    try {
      const data = await Api.get(`/api/guilds/${encodeURIComponent(guild.id)}/channels`);
      if (this.#guild !== guild) {
        return;
      }
      this.#you = data.you;
      this.#channels = data.channels;
      if (data.removedAt !== null && data.keptAt === null) {
        this.#undecidedSince = data.removedAt;
        const lastDay = formatDay(data.removedAt + THIRTY_DAYS_MS);
        this.guildChoiceText.textContent = `This server is gone from Discord. The archive will be deleted on ${lastDay}.`;
      }
      this.serverMenu.show(guild, ServerSettings.canOpen(data.you));
      this.channelList.render(data);
      this.emptyState.hidden = true;
      const first = this.#findChannel(this.channelList.firstChannelId());
      this.#openChannel(first, false);
    } catch (error) {
      if (this.#guild !== guild) {
        return;
      }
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
    this.chatHeader.classList.toggle('is-deleted', Boolean(channel.deletedAt));
    this.#openedChannel = channel;
    if (channel.deletedAt) {
      this.renderer.allowDeletingFrom(this.#myId);
    } else {
      this.renderer.allowDeletingFrom(null);
    }
    const undecided = this.#undecidedSince !== null;
    this.guildChoice.hidden = !undecided;
    this.channelChoice.hidden = undecided || !this.#you.isOwner || !channel.deletedAt || Boolean(channel.keptAt);
    this.channelList.select(channel.id);
    this.pins.setChannel(channel);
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

  async #deleteOwnMessage(message) {
    const confirmed = await this.confirm.ask({
      title: 'Delete message?',
      text: 'It disappears from the archive for everyone except the server owner.',
      confirmLabel: 'Delete',
    });
    if (!confirmed) {
      return;
    }
    try {
      await Api.post(`/api/messages/${encodeURIComponent(message.id)}/delete`);
      this.messages.remove(message.id);
    } catch (error) {
      await this.confirm.ask({ title: 'Could not delete', text: error.message, confirmLabel: 'OK' });
    }
  }

  async #keepChannel() {
    const channel = this.#openedChannel;
    try {
      await Api.post(`/api/channels/${encodeURIComponent(channel.id)}/keep`);
      channel.keptAt = Date.now();
      if (this.#openedChannel === channel) {
        this.channelChoice.hidden = true;
      }
    } catch (error) {
      await this.confirm.ask({ title: 'Could not keep the channel', text: error.message, confirmLabel: 'OK' });
    }
  }

  async #keepGuild() {
    const guild = this.#guild;
    try {
      await Api.post(`/api/guilds/${encodeURIComponent(guild.id)}/keep`);
      if (this.#guild === guild) {
        this.#undecidedSince = null;
        this.guildChoice.hidden = true;
      }
    } catch (error) {
      await this.confirm.ask({ title: 'Could not keep the archive', text: error.message, confirmLabel: 'OK' });
    }
  }

  async #deleteGuild() {
    const guild = this.#guild;
    const confirmed = await this.confirm.ask({
      title: `Delete the archive of ${guild.name}?`,
      text: 'All channels and messages of this server will be permanently removed from the archive. This cannot be undone.',
      confirmLabel: 'Delete forever',
    });
    if (!confirmed) {
      return;
    }
    try {
      await Api.post(`/api/guilds/${encodeURIComponent(guild.id)}/erase`);
      window.location.reload();
    } catch (error) {
      await this.confirm.ask({ title: 'Could not delete the archive', text: error.message, confirmLabel: 'OK' });
    }
  }

  async #deleteChannel() {
    const channel = this.#openedChannel;
    const guild = this.#guild;
    const confirmed = await this.confirm.ask({
      title: `Delete #${channel.name}?`,
      text: 'The channel and all its messages will be permanently removed from the archive. This cannot be undone.',
      confirmLabel: 'Delete forever',
    });
    if (!confirmed) {
      return;
    }
    try {
      await Api.post(`/api/channels/${encodeURIComponent(channel.id)}/erase`);
      if (this.#guild === guild) {
        this.#selectGuild(guild);
      }
    } catch (error) {
      await this.confirm.ask({ title: 'Could not delete the channel', text: error.message, confirmLabel: 'OK' });
    }
  }

  #showAnalytics() {
    this.messages.close();
    this.search.reset();
    this.chatHeader.hidden = true;
    this.channelChoice.hidden = true;
    this.guildChoice.hidden = true;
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
