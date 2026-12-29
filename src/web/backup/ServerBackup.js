import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ChannelType } from 'discord.js';
import { guildIconUrl } from '../cdn.js';
import { letOthersWork } from '../letOthersWork.js';
import { personName } from '../people.js';
import { stickerPicture } from '../public/js/stickers.js';
import { BackupFiles } from './BackupFiles.js';
import { BackupPages } from './BackupPages.js';
import { customEmojisIn } from './BackupText.js';
import { ZipWriter } from './ZipWriter.js';

const STYLE_FILE = join(import.meta.dirname, 'style.css');
const PAGE_SIZE = 100;
const STICKER_SIZE = 160;

function emojiUrl(emoji) {
  let extension = 'webp';
  if (emoji.animated) {
    extension = 'gif';
  }
  return `https://cdn.discordapp.com/emojis/${emoji.key}.${extension}?size=48`;
}

export class ServerBackup {
  #database;
  #presenter;
  #attachments;

  constructor({ database, presenter, attachments }) {
    this.#database = database;
    this.#presenter = presenter;
    this.#attachments = attachments;
  }

  async write(guild, timeZone, out) {
    const zip = new ZipWriter(out);
    const files = new BackupFiles(zip);
    const pages = new BackupPages(timeZone);
    const createdAt = Date.now();
    await zip.addText('style.css', await readFile(STYLE_FILE, 'utf8'));

    let icon = null;
    const iconUrl = guildIconUrl(guild.id, guild.iconHash);
    if (iconUrl !== null) {
      icon = await files.save(iconUrl, 'icon');
    }

    const allChannels = this.#database.getChannels(guild.id);
    const names = new Map();
    for (const channel of allChannels) {
      names.set(channel.id, channel.name);
    }

    const context = { zip, files, pages, guild, icon, allChannels, names };
    const channels = [];
    for (const channel of allChannels) {
      if (channel.type === ChannelType.GuildCategory) {
        continue;
      }
      const entry = await this.#writeChannel(context, channel);
      if (entry.messageCount > 0) {
        channels.push(entry);
      }
    }

    await zip.addText('index.html', pages.index({ guild, icon, channels, createdAt }));
    await zip.finish();
  }

  async #writeChannel(context, channel) {
    let title = `#${channel.name}`;
    if (context.names.has(channel.parentId)) {
      title = `${context.names.get(channel.parentId)} / #${channel.name}`;
    }
    let note = null;
    if (channel.deletedAt !== null) {
      note = context.pages.deletedOn(channel.deletedAt);
    }

    const html = [context.pages.channelStart(context.guild, context.icon, title, note)];
    let messageCount = 0;
    let previous = null;
    let messages = this.#database.getEveryMessage(channel.id, null, PAGE_SIZE);
    while (messages.length > 0) {
      await this.#attachments.prepare(messages);
      const presented = this.#presenter.present(messages, context.allChannels);
      for (let i = 0; i < messages.length; i++) {
        const message = presented.messages[i];
        message.deletion = this.#deletionInfo(messages[i].deletion, message);
        message.pinnedAt = messages[i].pinnedAt;
        message.unpinnedAt = messages[i].unpinnedAt;
        const saved = await this.#saveFiles(context.files, message);
        html.push(context.pages.message(message, previous, presented.mentions, saved));
        previous = message;
      }
      messageCount = messageCount + messages.length;
      messages = this.#database.getEveryMessage(channel.id, messages[messages.length - 1], PAGE_SIZE);
      await letOthersWork();
    }

    const file = `${channel.id}.html`;
    if (messageCount > 0) {
      html.push(context.pages.channelEnd(messageCount));
      await context.zip.addText(`channels/${file}`, html.join(''));
    }
    return { file: file, title: title, isDeleted: channel.deletedAt !== null, messageCount: messageCount };
  }

  #deletionInfo(deletion, message) {
    if (deletion === null) {
      return null;
    }
    let deletedBy = null;
    if (deletion.deletedBy) {
      const name = personName(this.#database.getUser(deletion.deletedBy), 'Unknown user');
      deletedBy = `${name} (${deletion.deletedBy})`;
    } else if (deletion.deleterChecked) {
      deletedBy = `${message.author.name} (${message.author.id}, probably)`;
    }
    return { deletedBy: deletedBy, deletedAt: deletion.deletedAt, reason: deletion.reason };
  }

  async #saveFiles(files, message) {
    const saved = { avatar: null, files: [], stickers: [], emojis: new Map() };
    saved.avatar = await files.save(message.author.avatarUrl, 'avatar');
    for (const file of message.attachments) {
      saved.files.push({ name: file.filename, url: file.url, saved: await files.save(file.url, file.filename) });
    }
    for (const embed of message.embeds) {
      saved.files.push({
        name: 'Preview',
        url: embed.url,
        sourceUrl: embed.sourceUrl,
        isGif: embed.kind === 'gifv',
        saved: await files.save(embed.url, 'preview'),
      });
    }
    for (const sticker of message.stickers) {
      const address = stickerPicture(sticker, STICKER_SIZE);
      let picture = null;
      if (address !== null) {
        picture = await files.save(address, 'sticker');
      }
      saved.stickers.push({ name: sticker.name, saved: picture });
    }

    const emojis = [];
    if (message.content) {
      for (const emoji of customEmojisIn(message.content)) {
        emojis.push(emoji);
      }
    }
    for (const reaction of message.reactions) {
      if (reaction.isCustom) {
        emojis.push(reaction);
      }
    }
    for (const emoji of emojis) {
      saved.emojis.set(emoji.key, await files.save(emojiUrl(emoji), 'emoji'));
    }
    return saved;
  }
}
