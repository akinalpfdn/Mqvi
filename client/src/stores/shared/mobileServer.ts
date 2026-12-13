import { useChannelStore } from "../channelStore";
import { useMemberStore } from "../memberStore";
import { useMobileStore } from "../mobileStore";
import { useRoleStore } from "../roleStore";
import { useServerStore } from "../serverStore";

// AppLayout refreshes changed IDs. A second visit to the same server needs
// its own refresh, without selecting a channel or marking anything as read.
export function openMobileServer(id: string) {
  const store = useServerStore.getState();
  if (!store.servers.some((s) => s.id === id)) return;
  if (store.activeServerId !== id) store.setActiveServer(id);
  else {
    void store.fetchActiveServer();
    void useChannelStore.getState().fetchChannels(id);
    void useMemberStore.getState().fetchMembers(id);
    void useRoleStore.getState().fetchRoles(id);
  }
  useMobileStore.getState().showServer(id);
}
