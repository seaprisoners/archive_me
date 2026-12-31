import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { permissionsFromSnapshot, hasAll } from './snapshotPermissions.js';

const CAN_READ_HISTORY = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const NO_ROLE = Object.freeze({ isMember: false, isAdmin: false, isOwner: false });
const OWNER_ROLE = Object.freeze({ isMember: true, isAdmin: true, isOwner: true });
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
      if (member !== null || this.#ownsRemovedGuild(guildId, userId)) {
        guildIds.push(guildId);
      }
    }
    return guildIds;
  }

  async getRole(guildId, userId) {
    const member = await this.#getMember(guildId, userId);
    if (member === null) {
      if (this.#ownsRemovedGuild(guildId, userId)) {
        return OWNER_ROLE;
      }
      return NO_ROLE;
    }
    return {
      isMember: true,
      isAdmin: member.permissions.has(PermissionFlagsBits.Administrator),
      isOwner: member.guild.ownerId === userId,
    };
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

  async getVisibleChannels(guildId, userId) {
    const member = await this.#getMember(guildId, userId);
    const ownsRemovedGuild = member === null && this.#ownsRemovedGuild(guildId, userId);
    if (member === null && !ownsRemovedGuild) {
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
      if (ownsRemovedGuild || this.#canRead(member, stored)) {
        allowed.push(stored);
      }
    }
    return allowed;
  }

  // Discord knows nothing about a server that is gone, so only its last known owner still gets in
  #ownsRemovedGuild(guildId, userId) {
    if (this.#client.guilds.cache.has(guildId)) {
      return false;
    }
    const guild = this.#database.getGuild(guildId);
    return guild !== null && guild.removedAt !== null && guild.ownerId === userId;
  }

  #canRead(member, stored) {
    const live = member.guild.channels.cache.get(stored.id);
    if (live) {
      const permissions = live.permissionsFor(member);
      if (!permissions) {
        return false;
      }
      return permissions.has(CAN_READ_HISTORY);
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
    return hasAll(permissions, CAN_READ_HISTORY);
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
