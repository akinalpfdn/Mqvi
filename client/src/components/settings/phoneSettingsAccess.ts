import { useAuthStore } from "../../stores/authStore";
import { useActiveMembers } from "../../stores/memberStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useServerStore } from "../../stores/serverStore";
import type { SettingsTab } from "../../stores/settingsStore";
import { hasPermission, Permissions } from "../../utils/permissions";
import { isElectron } from "../../utils/constants";

const serverPermissions = {
  "server-general": [Permissions.Admin],
  channels: [Permissions.ManageChannels],
  roles: [Permissions.ManageRoles],
  members: [Permissions.ManageRoles, Permissions.KickMembers, Permissions.BanMembers],
  invites: [Permissions.ManageInvites],
  "join-requests": [Permissions.ApproveMembers],
} as const;

export function isServerTab(tab: SettingsTab): tab is keyof typeof serverPermissions {
  return Object.hasOwn(serverPermissions, tab);
}

export const serverTabs = Object.keys(serverPermissions) as (keyof typeof serverPermissions)[];

export function usePhoneSettingsAccess() {
  const user = useAuthStore((s) => s.user);
  const server = useServerStore((s) => s.servers.find((item) => item.id === s.activeServerId));
  const hasKeys = useE2EEStore((s) => s.initStatus === "ready");
  const member = useActiveMembers().find((item) => item.id === user?.id);

  function allowed(tab: SettingsTab) {
    if (!user) return false;
    if (tab === "general") return isElectron();
    if (tab === "encryption") return hasKeys;
    if (tab.startsWith("platform")) return !!user.is_platform_admin;
    if (isServerTab(tab)) {
      return !!server && !!member && serverPermissions[tab].some((flag) => hasPermission(member.effective_permissions, flag));
    }
    return true;
  }

  return { user, server, allowed };
}
