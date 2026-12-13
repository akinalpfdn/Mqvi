/**
 * Friend Store — Friendship system state management.
 *
 * Stable empty refs (EMPTY_*) prevent infinite re-renders in selectors.
 */

import { create } from "zustand";
import { useAuthStore } from "./authStore";
import * as friendsApi from "../api/friends";
import type { FriendshipWithUser, UserStatus } from "../types";

const EMPTY_FRIENDS: FriendshipWithUser[] = [];
const EMPTY_INCOMING: FriendshipWithUser[] = [];
const EMPTY_OUTGOING: FriendshipWithUser[] = [];

type FriendState = {
  friends: FriendshipWithUser[];
  incoming: FriendshipWithUser[];
  outgoing: FriendshipWithUser[];
  isLoading: boolean;
  loadingRequests: boolean;
  friendsFailed: boolean;
  requestsFailed: boolean;

  // ─── Actions ───
  fetchFriends: () => Promise<void>;
  fetchRequests: () => Promise<void>;
  /** `code` names a refusal the UI words itself (server `friend_*` codes). */
  sendRequest: (username: string) => Promise<{ success: boolean; code?: string }>;
  acceptRequest: (requestId: string) => Promise<boolean>;
  declineRequest: (requestId: string) => Promise<boolean>;
  removeFriend: (userId: string) => Promise<boolean>;

  // ─── WS Event Handlers ───
  handleFriendRequestCreate: (data: FriendshipWithUser) => void;
  handleFriendRequestAccept: (data: FriendshipWithUser) => void;
  handleFriendRequestDecline: (data: { id: string; user_id: string }) => void;
  handleFriendRemove: (data: { user_id: string }) => void;
  /** Live presence update for a friend — keeps sidebar online/offline filter accurate. */
  handlePresenceUpdate: (userId: string, status: UserStatus) => void;
};

export const useFriendStore = create<FriendState>((set, get) => ({
  friends: EMPTY_FRIENDS,
  incoming: EMPTY_INCOMING,
  outgoing: EMPTY_OUTGOING,
  isLoading: false,
  loadingRequests: false,
  friendsFailed: false,
  requestsFailed: false,

  // ─── Actions ───

  fetchFriends: async () => {
    const owner = useAuthStore.getState().user?.id;
    const before = get().friends;
    set({ isLoading: true, friendsFailed: false });
    const res = await friendsApi.listFriends().catch(() => null);
    if (owner !== useAuthStore.getState().user?.id) return;
    // A socket update or a block during the fetch takes precedence over this snapshot.
    if (get().friends === before && res?.success && res.data) set({ friends: res.data });
    set({ isLoading: false, friendsFailed: !res?.success });
  },

  fetchRequests: async () => {
    const owner = useAuthStore.getState().user?.id;
    const { incoming, outgoing } = get();
    set({ loadingRequests: true, requestsFailed: false });
    const res = await friendsApi.listRequests().catch(() => null);
    if (owner !== useAuthStore.getState().user?.id) return;
    if (incoming === get().incoming && outgoing === get().outgoing && res?.success && res.data) {
      set({ incoming: res.data.incoming ?? [], outgoing: res.data.outgoing ?? [] });
    }
    set({ loadingRequests: false, requestsFailed: !res?.success });
  },

  sendRequest: async (username: string) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await friendsApi.sendRequest(username);
    if (owner !== useAuthStore.getState().user?.id) return { success: false };
    if (res.success && res.data) {
      if (res.data.status === "accepted") {
        get().handleFriendRequestAccept(res.data);
      } else {
        const request = res.data;
        if (!get().friends.some((f) => f.user_id === request.user_id)) {
          set((s) => ({ outgoing: [request, ...s.outgoing.filter((r) => r.user_id !== request.user_id)] }));
        }
      }
      return { success: true };
    }
    return { success: false, code: res.code };
  },

  acceptRequest: async (requestId: string) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await friendsApi.acceptRequest(requestId);
    if (owner !== useAuthStore.getState().user?.id) return false;
    if (res.success && res.data) {
      get().handleFriendRequestAccept(res.data);
      return true;
    }
    return false;
  },

  declineRequest: async (requestId: string) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await friendsApi.declineRequest(requestId);
    if (owner !== useAuthStore.getState().user?.id) return false;
    if (res.success) {
      set((s) => ({
        // Remove from both lists (user could be on either side)
        incoming: s.incoming.filter((r) => r.id !== requestId),
        outgoing: s.outgoing.filter((r) => r.id !== requestId),
      }));
      return true;
    }
    return false;
  },

  removeFriend: async (userId: string) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await friendsApi.removeFriend(userId);
    if (owner !== useAuthStore.getState().user?.id) return false;
    if (res.success) {
      set((s) => ({
        friends: s.friends.filter((f) => f.user_id !== userId),
      }));
      return true;
    }
    return false;
  },

  // ─── WS Event Handlers ───

  handleFriendRequestCreate: (data: FriendshipWithUser) => {
    set((s) => ({
      incoming: [data, ...s.incoming.filter((r) => r.user_id !== data.user_id)],
    }));
  },

  handleFriendRequestAccept: (data: FriendshipWithUser) => {
    const other = (r: FriendshipWithUser) => r.user_id !== data.user_id;
    set((s) => ({
      incoming: s.incoming.filter(other),
      outgoing: s.outgoing.filter(other),
      friends: [data, ...s.friends.filter(other)],
    }));
  },

  handleFriendRequestDecline: (data: { id: string; user_id: string }) => {
    set((s) => ({
      incoming: s.incoming.filter((r) => r.id !== data.id),
      outgoing: s.outgoing.filter((r) => r.id !== data.id),
    }));
  },

  handleFriendRemove: (data: { user_id: string }) => {
    set((s) => ({
      friends: s.friends.filter((f) => f.user_id !== data.user_id),
      incoming: s.incoming.filter((r) => r.user_id !== data.user_id),
      outgoing: s.outgoing.filter((r) => r.user_id !== data.user_id),
    }));
  },

  handlePresenceUpdate: (userId, status) => {
    set((s) => {
      let changed = false;
      const next = s.friends.map((f) => {
        if (f.user_id === userId && f.user_status !== status) {
          changed = true;
          return { ...f, user_status: status };
        }
        return f;
      });
      return changed ? { friends: next } : s;
    });
  },
}));
