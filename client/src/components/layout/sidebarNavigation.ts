import { useServerUnreadTotals } from "../../hooks/useServerUnreadTotals";
import { useAuthStore } from "../../stores/authStore";
import { joined, useGroupDMStore } from "../../stores/groupDMStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { SERVER_URL } from "../../utils/constants";

export const sidebarRoots = [
  { id: "chats", tour: undefined, path: "M21 11a9 9 0 0 1-13 8l-5 1.5L4.5 16A9 9 0 1 1 21 11ZM8 10h8M8 14h5" },
  { id: "servers", tour: "servers-section", path: "M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5" },
  { id: "friends", tour: "friends", path: "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M17 5a3.5 3.5 0 0 1 0 7M18 15q4 1 4 5" },
] as const;

export type SidebarRoot = typeof sidebarRoots[number]["id"];

// Only explicit navigation persists. A notification or a restored workspace can
// temporarily open a different conversation without changing the next launch.
export function navigationPreference<T extends string>(
  layout: "desktop" | "phone", roots: readonly { id: T }[],
) {
  const userId = useAuthStore.getState().user?.id;
  const key = userId && `mqvi_navigation:${layout}:${SERVER_URL}:${userId}`;
  let initial: T | undefined;
  if (key) {
    try {
      const saved = localStorage.getItem(key);
      initial = roots.find(({ id }) => id === saved)?.id;
    } catch { /* Storage is optional. */ }
  }
  return {
    initial,
    remember(root: T) {
      if (!key) return;
      try {
        localStorage.setItem(key, root);
      } catch { /* Keep navigating even if storage is blocked or full. */ }
    },
  };
}

// Both layouts count only unmuted conversations and incoming friend requests.
export function useNavigationBadges() {
  const chats = useDMStore((s) => s.channels.reduce((sum, dm) =>
    sum + (dm.is_muted ? 0 : s.dmUnreadCounts[dm.id] ?? 0), 0));
  const friends = useFriendStore((s) => s.incoming.length);
  const { total: servers } = useServerUnreadTotals();
  const groups = useGroupDMStore((s) => s.entries.reduce((n, g) =>
    n + (joined(g) ? g.muted ? 0 : g.unread ?? 0 : 1), 0));
  return { chats: chats + groups, servers, friends };
}
