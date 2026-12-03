import { avatarUrl } from './cdn.js';

const USER_MENTION = /<@!?(\d{17,20})>/g;
const CHANNEL_MENTION = /<#(\d{17,20})>/g;

export class MessagePresenter {
  #database;

  constructor(database) {
    this.#database = database;
  }

  present(messages, visibleChannels) {
    const visibleNames = new Map(visibleChannels.map((channel) => [channel.id, channel.name]));
    const users = {};
    const channels = {};

    for (const message of messages) {
      const text = message.content ?? '';
      for (const [, id] of text.matchAll(USER_MENTION)) {
        const user = this.#database.getUser(id);
        users[id] = user ? (user.displayName ?? user.username) : null;
      }
      for (const [, id] of text.matchAll(CHANNEL_MENTION)) {
        channels[id] = visibleNames.get(id) ?? null;
      }
    }

    return {
      messages: messages.map((message) => ({
        id: message.id,
        channelId: message.channelId,
        content: message.content,
        createdAt: message.createdAt,
        editedAt: message.editedAt,
        attachments: message.attachments,
        stickers: message.stickers,
        embeds: message.embeds ?? [],
        author: {
          id: message.author.id,
          name: message.author.displayName ?? message.author.username ?? 'Deleted User',
          avatarUrl: avatarUrl(message.author.id, message.author.avatarHash),
        },
      })),
      mentions: { users, channels },
    };
  }
}
