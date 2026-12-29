import { avatarUrl, SMALL_PICTURE, BIG_PICTURE } from './cdn.js';
import { personName } from './people.js';

const USER_MENTION = /<@!?(\d{17,20})>/g;
const CHANNEL_MENTION = /<#(\d{17,20})>/g;

export class MessagePresenter {
  #database;

  constructor(database) {
    this.#database = database;
  }

  present(messages, visibleChannels) {
    const visibleNames = new Map();
    for (const channel of visibleChannels) {
      visibleNames.set(channel.id, channel.name);
    }

    const mentions = { users: {}, channels: {} };
    const presented = [];
    for (const message of messages) {
      if (message.content) {
        this.#addUserNames(message.content, mentions.users);
        this.#addChannelNames(message.content, visibleNames, mentions.channels);
      }
      presented.push(this.#presentOne(message));
    }
    return { messages: presented, mentions: mentions };
  }

  #addUserNames(text, users) {
    for (const match of text.matchAll(USER_MENTION)) {
      const id = match[1];
      users[id] = personName(this.#database.getUser(id), null);
    }
  }

  #addChannelNames(text, visibleNames, channels) {
    for (const match of text.matchAll(CHANNEL_MENTION)) {
      const id = match[1];
      channels[id] = null;
      if (visibleNames.has(id)) {
        channels[id] = visibleNames.get(id);
      }
    }
  }

  #presentOne(message) {
    let embeds = [];
    if (Array.isArray(message.embeds)) {
      embeds = message.embeds;
    }
    let reactions = [];
    if (Array.isArray(message.reactions)) {
      reactions = message.reactions;
    }
    const author = message.author;
    return {
      id: message.id,
      channelId: message.channelId,
      content: message.content,
      createdAt: message.createdAt,
      editedAt: message.editedAt,
      attachments: message.attachments,
      stickers: message.stickers,
      embeds: embeds,
      reactions: reactions,
      author: {
        id: author.id,
        name: personName(author, 'Deleted User'),
        avatarUrl: avatarUrl(author.id, author.avatarHash, SMALL_PICTURE),
        pictureUrl: avatarUrl(author.id, author.avatarHash, BIG_PICTURE),
      },
    };
  }
}
