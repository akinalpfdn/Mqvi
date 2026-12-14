import { useLayoutEffect } from "react";
import { useAuthStore } from "../stores/authStore";
import { useChannelStore } from "../stores/channelStore";
import { useChannelPermissionStore } from "../stores/channelPermissionStore";
import { useMemberStore } from "../stores/memberStore";
import { useUIStore, type Tab } from "../stores/uiStore";
import { useMobileStore } from "../stores/mobileStore";
import { hasPermission, Permissions, resolveChannelPermissions } from "../utils/permissions";

// Check the conversation's own server. A partial WS override list cannot establish access.
export function useChannelReadDenied(id?: string, server?: string) {
  const me = useAuthStore((s) => s.user?.id);
  const member = useMemberStore((s) => server && me ? s.membersByServer[server]?.find((m) => m.id === me) : undefined);
  const overrides = useChannelPermissionStore((s) => id && s.fetchedChannels.has(id) ? s.overridesByChannel[id] : undefined);
  const permissions = member && overrides
    ? resolveChannelPermissions(member.effective_permissions, member.roles.map((r) => r.id), overrides) : undefined;
  return permissions !== undefined &&
    (!hasPermission(permissions, Permissions.ReadMessages) || !hasPermission(permissions, Permissions.ViewChannel));
}

export function usePhoneChannelAccess(tab: Tab | undefined) {
  const id = tab?.type === "text" ? tab.channelId : undefined;
  const server = id ? tab?.serverInfo?.serverId : undefined;
  const denied = useChannelReadDenied(id, server);

  useLayoutEffect(() => {
    if (!denied || !tab || !id) return;
    useUIStore.getState().backFromMobileTab(tab.id);
    useMobileStore.getState().closeRightDrawer();
    if (useChannelStore.getState().selectedChannelId === id) useChannelStore.getState().selectChannel(null);
  }, [denied, id, tab]);
  return !denied;
}
