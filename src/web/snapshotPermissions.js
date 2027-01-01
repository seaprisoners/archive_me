const ROLE_OVERWRITE = 0;
const MEMBER_OVERWRITE = 1;
const ALL_PERMISSIONS = (1n << 64n) - 1n;

function applyOverwrite(permissions, allow, deny) {
  const withoutDenied = permissions & ~deny;
  return withoutDenied | allow;
}

// same order as discord: first @everyone, then all your roles together, then you. the last one wins
export function permissionsFromSnapshot({ basePermissions, isAdministrator, guildId, memberId, roleIds, overwrites }) {
  if (isAdministrator) {
    return ALL_PERMISSIONS;
  }
  if (!Array.isArray(overwrites)) {
    return 0n;
  }

  try {
    let permissions = basePermissions;

    for (const overwrite of overwrites) {
      if (overwrite.id === guildId) {
        permissions = applyOverwrite(permissions, BigInt(overwrite.allow), BigInt(overwrite.deny));
      }
    }

    let roleAllow = 0n;
    let roleDeny = 0n;
    for (const overwrite of overwrites) {
      const isRole = overwrite.type === ROLE_OVERWRITE;
      const isEveryone = overwrite.id === guildId;
      if (isRole && !isEveryone && roleIds.has(overwrite.id)) {
        roleAllow = roleAllow | BigInt(overwrite.allow);
        roleDeny = roleDeny | BigInt(overwrite.deny);
      }
    }
    permissions = applyOverwrite(permissions, roleAllow, roleDeny);

    for (const overwrite of overwrites) {
      if (overwrite.type === MEMBER_OVERWRITE && overwrite.id === memberId) {
        permissions = applyOverwrite(permissions, BigInt(overwrite.allow), BigInt(overwrite.deny));
      }
    }

    return permissions;
  } catch {
    return 0n;
  }
}

export function hasAll(permissions, required) {
  for (const bit of required) {
    if ((permissions & bit) !== bit) {
      return false;
    }
  }
  return true;
}
