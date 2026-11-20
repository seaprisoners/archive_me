import { EmojiParser } from './EmojiParser.js';

export class MessageArchiver {
  #database;

  constructor(database) {
    this.#database = database;
  }

  save(message) {
    if (!this.#shouldArchive(message)) return;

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
    });
  }

  async update(message) {
    if (message.partial) message = await message.fetch();
    if (!this.#shouldArchive(message)) return;

    const settings = this.#database.getGuildSettings(message.guildId);
    const text = settings.archiveText ? message.content : null;
    this.#database.editMessage(message.id, text, message.editedTimestamp ?? Date.now(), EmojiParser.parse(text));
  }

  #shouldArchive(message) {
    return (
      message.inGuild() &&
      this.#database.isChannelArchived(message.channelId) &&
      !this.#database.isOptedOut(message.author.id)
    );
  }
}
