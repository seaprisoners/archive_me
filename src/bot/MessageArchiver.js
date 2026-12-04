import { EmojiParser } from './EmojiParser.js';

export class MessageArchiver {
  #database;

  constructor(database) {
    this.#database = database;
  }

  static mediaEmbeds(message) {
    return message.embeds.flatMap((embed) => {
      const type = embed.data?.type;
      if (type === 'gifv' && embed.video) {
        return [{ kind: 'gifv', url: embed.video.proxyURL ?? embed.video.url, sourceUrl: embed.url, width: embed.video.width, height: embed.video.height }];
      }
      const image = embed.image ?? (type === 'image' ? embed.thumbnail : null);
      if (image) {
        return [{ kind: 'image', url: image.proxyURL ?? image.url, sourceUrl: embed.url, width: image.width, height: image.height }];
      }
      return [];
    });
  }

  static reactionInfo(reaction) {
    const emoji = reaction.emoji;
    return {
      key: emoji.id ?? emoji.name,
      name: emoji.name,
      isCustom: Boolean(emoji.id),
      animated: Boolean(emoji.animated),
      count: reaction.count ?? 0,
    };
  }

  async updateReaction(reaction) {
    if (reaction.partial) {
      try {
        reaction = await reaction.fetch();
      } catch {
        reaction.count = 0;
      }
    }
    this.#database.setReactionCount(reaction.message.id, MessageArchiver.reactionInfo(reaction));
  }

  save(message) {
    if (!this.#shouldArchive(message)) return false;

    const settings = this.#database.getGuildSettings(message.guildId);
    const text = settings.archiveText ? message.content : null;

    this.#database.saveUser({
      id: message.author.id,
      username: message.author.username,
      displayName: message.author.globalName,
      avatarHash: message.author.avatar,
    });

    this.#database.saveMessage({
      id: message.id,
      channelId: message.channelId,
      guildId: message.guildId,
      authorId: message.author.id,
      content: text,
      createdAt: message.createdTimestamp,
      editedAt: message.editedTimestamp ?? null,
      emojis: EmojiParser.parse(text),
      attachments: settings.archiveAttachments
        ? message.attachments.map((file) => ({
            id: file.id,
            filename: file.name,
            url: file.url,
            contentType: file.contentType,
            size: file.size,
          }))
        : [],
      stickers: settings.archiveStickers
        ? message.stickers.map((sticker) => ({ id: sticker.id, name: sticker.name, format: sticker.format }))
        : [],
      embeds: settings.archiveAttachments ? MessageArchiver.mediaEmbeds(message) : [],
      reactions: [...(message.reactions?.cache.values() ?? [])].map((reaction) => MessageArchiver.reactionInfo(reaction)),
    });
    return true;
  }

  async update(message) {
    if (message.partial) message = await message.fetch();
    if (!this.#shouldArchive(message)) return false;

    const settings = this.#database.getGuildSettings(message.guildId);
    const text = settings.archiveText ? message.content : null;
    const embeds = settings.archiveAttachments ? MessageArchiver.mediaEmbeds(message) : [];
    this.#database.editMessage(message.id, text, message.editedTimestamp ?? null, EmojiParser.parse(text), embeds);
    return true;
  }

  #shouldArchive(message) {
    return (
      message.inGuild() &&
      this.#database.isChannelArchived(message.channelId) &&
      !this.#database.isOptedOut(message.author.id)
    );
  }
}
