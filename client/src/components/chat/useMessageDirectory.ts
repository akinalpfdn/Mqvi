import { useMemo } from "react";
import { useRolesForServer } from "../../stores/roleStore";
import type { MemberWithRoles } from "../../types";

// Shared by the whole conversation. Building four lookup tables per message
// multiplied the cost of appending a row by the size of the server.
export function useMessageDirectory(members: MemberWithRoles[], serverId?: string) {
  const roles = useRolesForServer(serverId);
  return useMemo(() => ({
    roles,
    roleById: new Map(roles.map((role) => [role.id, role])),
    roleByName: new Map(roles.map((role) => [role.name.toLowerCase(), role])),
    memberById: new Map(members.map((member) => [member.id, member])),
    memberByName: new Map(members.map((member) => [member.username.toLowerCase(), member])),
  }), [members, roles]);
}
