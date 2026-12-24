import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { permissionsFromSnapshot, hasAll } from './snapshotPermissions.js';

const CAN_READ_HISTORY = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const CAN_MODERATE = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages];
const NO_ROLE = Object.freeze({ isMember: false, isAdmin: false, isOwner: false });
const NOT_MEMBER_MEMORY_MS = 30 * 1000;
const MAX_REMEMBERED = 10000;

export class AccessControl {
  #client;
  #database;
  #notMembers = new Map();

  constructor(client, database) {
    this.#client = client;
    this.#database = database;
  }

  get isReady() {
    return this.#client.isReady();
  }

  async getGuildIds(userId) {
    const guildIds = [];
    for (const guildId of this.#database.getGuildIds()) {
      const member = await this.#getMember(guildId, userId);
      if (member !== null) {
        guildIds.push(guildId);
      }
    }
    return guildIds;
  }

  async getRole(guildId, userId) {
    const member = await this.#getMember(guildId, userId);
    if (member === null) {
      return NO_ROLE;
    }
    return {
      isMember: true,
      isAdmin: member.permissions.has(PermissionFlagsBits.Administrator),
      isOwner: member.guild.ownerId === userId,
    };
  }

  async getVisibleChannels(guildId, userId) {
    return this.#channelsWhere(guildId, userId, CAN_READ_HISTORY);
  }

  async getModeratedChannels(guildId, userId) {
    return this.#channelsWhere(guildId, userId, CAN_MODERATE);
  }

  async canReadChannel(channelId, userId) {
    const stored = this.#database.getChannel(channelId);
    if (stored === null) {
      return false;
    }
    const visible = await this.getVisibleChannels(stored.guildId, userId);
    for (const channel of visible) {
      if (channel.id === channelId) {
        return true;
      }
    }
    return false;
  }

  async #channelsWhere(guildId, userId, required) {
    const member = await this.#getMember(guildId, userId);
    if (member === null) {
      return [];
    }

    const allowed = [];
    for (const stored of this.#database.getChannels(guildId)) {
      if (stored.type === ChannelType.GuildCategory) {
        continue;
      }
      if (!stored.isArchived && !stored.hasMessages) {
        continue;
      }
      if (this.#allows(member, stored, required)) {
        allowed.push(stored);
      }
    }
    return allowed;
  }

  #allows(member, stored, required) {
    const live = member.guild.channels.cache.get(stored.id);
    if (live) {
      const permissions = live.permissionsFor(member);
      if (!permissions) {
        return false;
      }
      return permissions.has(required);
    }
    if (!stored.deletedAt) {
      return false;
    }

    const permissions = permissionsFromSnapshot({
      basePermissions: member.permissions.bitfield,
      isAdministrator: member.permissions.has(PermissionFlagsBits.Administrator),
      guildId: member.guild.id,
      memberId: member.id,
      roleIds: new Set(member.roles.cache.keys()),
      overwrites: stored.permissionOverwrites,
    });
    return hasAll(permissions, required);
  }

  async #getMember(guildId, userId) {
    const guild = this.#client.guilds.cache.get(guildId);
    if (!guild) {
      return null;
    }

    const key = `${guildId}:${userId}`;
    const now = Date.now();
    const rememberedUntil = this.#notMembers.get(key);
    if (rememberedUntil !== undefined && rememberedUntil > now) {
      return null;
    }

    try {
      const member = await guild.members.fetch(userId);
      this.#notMembers.delete(key);
      return member;
    } catch {
      if (this.#notMembers.size > MAX_REMEMBERED) {
        this.#notMembers.clear();
      }
      this.#notMembers.set(key, now + NOT_MEMBER_MEMORY_MS);
      return null;
    }
  }
}
