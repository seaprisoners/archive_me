import { EmojiParser } from './EmojiParser.js';
import { cardsOf } from '../cards.js';

function mediaFrom(embed, image) {
  let url = image.proxyURL;
  if (!url) {
    url = image.url;
  }
  return { url: url, sourceUrl: embed.url, width: image.width, height: image.height };
}

export class MessageArchiver {
  #database;

  constructor(database) {
    this.#database = database;
  }

  static mediaEmbeds(message) {
    const media = [];
    for (const embed of message.embeds) {
      let type = null;
      if (embed.data) {
        type = embed.data.type;
      }

      if (type === 'gifv' && embed.video) {
        const video = mediaFrom(embed, embed.video);
        video.kind = 'gifv';
        media.push(video);
        continue;
      }

      let image = embed.image;
      if (!image && type === 'image') {
        image = embed.thumbnail;
      }
      if (image) {
        const picture = mediaFrom(embed, image);
        picture.kind = 'image';
        media.push(picture);
      }
    }
    return media;
  }

  static reactionInfo(reaction) {
    const emoji = reaction.emoji;
    let key = emoji.id;
    if (!key) {
      key = emoji.name;
    }
    let count = 0;
    if (Number.isInteger(reaction.count)) {
      count = reaction.count;
    }
    return {
      key: key,
      name: emoji.name,
      isCustom: Boolean(emoji.id),
      animated: Boolean(emoji.animated),
      count: count,
    };
  }

  async updateReaction(reaction) {
    const channelId = reaction.message.channelId;
    if (typeof channelId === 'string' && !this.#database.isChannelArchived(channelId)) {
      return false;
    }

    let current = reaction;
    if (reaction.partial) {
      try {
        current = await reaction.fetch();
      } catch {
        current = reaction;
        current.count = 0;
      }
    }
    this.#database.setReactionCount(current.message.id, MessageArchiver.reactionInfo(current));
    return true;
  }

  save(message) {
    if (!this.#shouldArchive(message)) {
      return false;
    }
    const settings = this.#database.getGuildSettings(message.guildId);
    if (settings === null) {
      return false;
    }

    this.#database.saveUser({
      id: message.author.id,
      username: message.author.username,
      displayName: message.author.globalName,
      avatarHash: message.author.avatar,
    });

    const text = this.#textOf(message, settings);
    this.#database.saveMessage({
      id: message.id,
      channelId: message.channelId,
      guildId: message.guildId,
      authorId: message.author.id,
      content: text,
      cards: this.#cardsOf(message, settings),
      createdAt: message.createdTimestamp,
      editedAt: message.editedTimestamp,
      emojis: EmojiParser.parse(text),
      attachments: this.#attachmentsOf(message, settings),
      stickers: this.#stickersOf(message, settings),
      embeds: this.#embedsOf(message, settings),
      reactions: this.#reactionsOf(message),
    });
    return true;
  }

  async update(message) {
    if (!this.#database.isChannelArchived(message.channelId)) {
      return false;
    }

    let current = message;
    if (message.partial) {
      current = await message.fetch();
    }
    if (!this.#shouldArchive(current)) {
      return false;
    }
    const settings = this.#database.getGuildSettings(current.guildId);
    if (settings === null) {
      return false;
    }

    let embeds = null;
    if (settings.archiveAttachments) {
      embeds = MessageArchiver.mediaEmbeds(current);
    }
    if (settings.archiveText) {
      const text = current.content;
      this.#database.editMessage(current.id, text, current.editedTimestamp, EmojiParser.parse(text), embeds, cardsOf(current));
      return true;
    }
    if (embeds !== null) {
      this.#database.editEmbeds(current.id, embeds);
      return true;
    }
    return false;
  }

  #textOf(message, settings) {
    if (settings.archiveText) {
      return message.content;
    }
    return null;
  }

  #cardsOf(message, settings) {
    if (settings.archiveText) {
      return cardsOf(message);
    }
    return null;
  }

  #attachmentsOf(message, settings) {
    const files = [];
    if (settings.archiveAttachments) {
      for (const file of message.attachments.values()) {
        files.push({ id: file.id, filename: file.name, url: file.url, contentType: file.contentType, size: file.size });
      }
    }
    return files;
  }

  #stickersOf(message, settings) {
    const stickers = [];
    if (settings.archiveStickers) {
      for (const sticker of message.stickers.values()) {
        stickers.push({ id: sticker.id, name: sticker.name, format: sticker.format });
      }
    }
    return stickers;
  }

  #embedsOf(message, settings) {
    if (settings.archiveAttachments) {
      return MessageArchiver.mediaEmbeds(message);
    }
    return [];
  }

  #reactionsOf(message) {
    const reactions = [];
    if (message.reactions) {
      for (const reaction of message.reactions.cache.values()) {
        reactions.push(MessageArchiver.reactionInfo(reaction));
      }
    }
    return reactions;
  }

  #shouldArchive(message) {
    if (!message.inGuild()) {
      return false;
    }
    if (!this.#database.isChannelArchived(message.channelId)) {
      return false;
    }
    if (this.#database.isOptedOut(message.author.id)) {
      return false;
    }
    return true;
  }
}
