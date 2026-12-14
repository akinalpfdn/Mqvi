import { useMemo } from "react";
import { useChannelStore } from "../stores/channelStore";
import { useReadStateStore } from "../stores/readStateStore";
import { useServerStore } from "../stores/serverStore";

/** Both the tab badge and server rows follow the same live, unmuted memberships. */
export function useServerUnreadTotals() {
  const servers = useServerStore((s) => s.servers);
  const muted = useServerStore((s) => s.mutedServerIds);
  const unread = useReadStateStore((s) => s.unreadCounts);
  const mapping = useReadStateStore((s) => s.channelServerMap);
  const silent = useChannelStore((s) => s.mutedChannelIds);
  return useMemo(() => {
    const ids = new Set(servers.map((s) => s.id));
    const byServer = new Map<string, number>();
    let total = 0;
    for (const [channel, count] of Object.entries(unread)) {
      const id = mapping[channel];
      if (!ids.has(id) || silent.has(channel) || muted.has(id)) continue;
      byServer.set(id, (byServer.get(id) ?? 0) + count);
      total += count;
    }
    return { total, byServer };
  }, [servers, unread, mapping, silent, muted]);
}
