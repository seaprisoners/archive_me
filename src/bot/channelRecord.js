export function channelRecord(channel) {
  const overwrites = [];
  for (const overwrite of channel.permissionOverwrites.cache.values()) {
    overwrites.push({
      id: overwrite.id,
      type: overwrite.type,
      allow: overwrite.allow.bitfield.toString(),
      deny: overwrite.deny.bitfield.toString(),
    });
  }

  return {
    id: channel.id,
    guildId: channel.guildId,
    name: channel.name,
    type: channel.type,
    parentId: channel.parentId,
    position: channel.rawPosition,
    permissionOverwrites: overwrites,
  };
}
