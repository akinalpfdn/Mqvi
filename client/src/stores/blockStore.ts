/**
 * Block Store — User blocking state management.
 */

import { create } from "zustand";
import i18n from "../i18n";
import * as blockApi from "../api/block";
import { useToastStore } from "./toastStore";
import { useFriendStore } from "./friendStore";
import { useAuthStore } from "./authStore";
import { snapshots } from "./shared/snapshots";

/** Stable empty ref to prevent infinite re-renders in selectors */
const EMPTY_BLOCKED: string[] = [];

type BlockState = {
  blockedUserIds: string[];
  isLoading: boolean;
  hasLoaded: boolean;

  fetchBlocked: () => Promise<void>;
  blockUser: (userId: string) => Promise<boolean>;
  unblockUser: (userId: string) => Promise<boolean>;
  isBlocked: (userId: string) => boolean;

  // ─── WS Event Handlers ───
  handleUserBlock: (data: { user_id: string; blocked_user_id: string }) => void;
  handleUserUnblock: (data: { user_id: string; unblocked_user_id: string }) => void;
};

const reads = snapshots<string[]>();
function changeBlock(id: string, blocked: boolean) {
  const apply = (ids: string[]) => blocked
    ? ids.includes(id) ? ids : [...ids, id]
    : ids.filter((other) => other !== id);
  reads.record("blocks", apply);
  return (state: BlockState) => ({ blockedUserIds: apply(state.blockedUserIds) });
}

export const useBlockStore = create<BlockState>((set, get) => ({
  blockedUserIds: EMPTY_BLOCKED,
  isLoading: false,
  hasLoaded: false,

  fetchBlocked: async () => {
    const owner = useAuthStore.getState().user?.id;
    const read = reads.begin("blocks");
    set({ isLoading: true });
    try {
      const res = await blockApi.listBlocked().catch(() => null);
      if (owner !== useAuthStore.getState().user?.id || !read.pending()) return;
      if (res?.success && res.data) {
        set({ hasLoaded: true, blockedUserIds: read.apply(res.data.map((f) => f.user_id)) });
      }
    } finally {
      if (read.pending() && owner === useAuthStore.getState().user?.id) set({ isLoading: false });
      read.close();
    }
  },

  blockUser: async (userId) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await blockApi.blockUser(userId);
    if (owner !== useAuthStore.getState().user?.id) return false;
    // 409: blocked already, from another device this one has not heard of yet.
    if (res.success || res.httpStatus === 409) {
      set(changeBlock(userId, true));
      // Backend already removes friendship
      useFriendStore.getState().handleFriendRemove({ user_id: userId });
      useToastStore.getState().addToast("success", i18n.t("dm:userBlocked"));
      return true;
    }
    useToastStore.getState().addToast("error", i18n.t("dm:blockFailed"));
    return false;
  },

  unblockUser: async (userId) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await blockApi.unblockUser(userId);
    if (owner !== useAuthStore.getState().user?.id) return false;
    if (res.success) {
      set(changeBlock(userId, false));
      useToastStore.getState().addToast("success", i18n.t("dm:userUnblocked"));
      return true;
    }
    useToastStore.getState().addToast("error", i18n.t("dm:unblockFailed"));
    return false;
  },

  isBlocked: (userId) => {
    return get().blockedUserIds.includes(userId);
  },

  // ─── WS Event Handlers ───

  /**
   * Backend broadcasts to both parties.
   * If we blocked: add to list + remove from friends.
   * If they blocked us: just remove from friends.
   */
  handleUserBlock: (data) => {
    const myId = useAuthStore.getState().user?.id;

    if (data.user_id === myId) {
      set(changeBlock(data.blocked_user_id, true));
      useFriendStore.getState().handleFriendRemove({ user_id: data.blocked_user_id });
    } else if (data.blocked_user_id === myId) {
      useFriendStore.getState().handleFriendRemove({ user_id: data.user_id });
    }
  },

  handleUserUnblock: (data) => {
    const myId = useAuthStore.getState().user?.id;

    if (data.user_id === myId) {
      set(changeBlock(data.unblocked_user_id, false));
    }
  },
}));
