const ROLE_OVERWRITE = 0;
const MEMBER_OVERWRITE = 1;
const ALL_PERMISSIONS = (1n << 64n) - 1n;

const apply = (permissions, overwrite) => (permissions & ~BigInt(overwrite.deny)) | BigInt(overwrite.allow);

export function permissionsFromSnapshot({ basePermissions, isAdministrator, guildId, memberId, roleIds, overwrites }) {
  if (isAdministrator) return ALL_PERMISSIONS;
  if (!Array.isArray(overwrites)) return 0n;

  try {
    let permissions = basePermissions;

    const everyone = overwrites.find((overwrite) => overwrite.id === guildId);
    if (everyone) permissions = apply(permissions, everyone);

    let allow = 0n;
    let deny = 0n;
    for (const overwrite of overwrites) {
      if (overwrite.type !== ROLE_OVERWRITE || overwrite.id === guildId || !roleIds.has(overwrite.id)) continue;
      allow |= BigInt(overwrite.allow);
      deny |= BigInt(overwrite.deny);
    }
    permissions = (permissions & ~deny) | allow;

    const personal = overwrites.find((overwrite) => overwrite.type === MEMBER_OVERWRITE && overwrite.id === memberId);
    if (personal) permissions = apply(permissions, personal);

    return permissions;
  } catch {
    return 0n;
  }
}

export const hasAll = (permissions, required) => required.every((bit) => (permissions & bit) === bit);
