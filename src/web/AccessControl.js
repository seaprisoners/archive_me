import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { permissionsFromSnapshot, hasAll } from './snapshotPermissions.js';

const CAN_READ_HISTORY = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const CAN_MODERATE = [...CAN_READ_HISTORY, PermissionFlagsBits.ManageMessages];
const NO_ROLE = Object.freeze({ isMember: false, isAdmin: false, isOwner: false });

export class AccessControl {
  #client;
  #database;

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
      if (await this.#getMember(guildId, userId)) guildIds.push(guildId);
    }
    return guildIds;
  }

  async getRole(guildId, userId) {
    const member = await this.#getMember(guildId, userId);
    if (!member) return NO_ROLE;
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
    if (!stored) return false;
    const visible = await this.getVisibleChannels(stored.guildId, userId);
    return visible.some((channel) => channel.id === channelId);
  }

  async #channelsWhere(guildId, userId, required) {
    const member = await this.#getMember(guildId, userId);
    if (!member) return [];

    return this.#database
      .getChannels(guildId)
      .filter((stored) => stored.type !== ChannelType.GuildCategory && (stored.isArchived || stored.hasMessages))
      .filter((stored) => this.#allows(member, stored, required));
  }

  #allows(member, stored, required) {
    const live = member.guild.channels.cache.get(stored.id);
    if (live) return Boolean(live.permissionsFor(member)?.has(required));
    if (!stored.deletedAt) return false;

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
    if (!guild) return null;
    return guild.members.fetch(userId).catch(() => null);
  }
}
