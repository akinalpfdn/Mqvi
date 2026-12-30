import { snapshots } from "./shared/snapshots";
/**
 * Friend Store — Friendship system state management.
 *
 * Stable empty refs (EMPTY_*) prevent infinite re-renders in selectors.
 */

import { create } from "zustand";
import { useAuthStore } from "./authStore";
import * as friendsApi from "../api/friends";
import type { FoundPerson, FriendRelation, FriendshipWithUser, FriendSuggestion, UserStatus } from "../types";

const EMPTY_FRIENDS: FriendshipWithUser[] = [];
const EMPTY_INCOMING: FriendshipWithUser[] = [];
const EMPTY_OUTGOING: FriendshipWithUser[] = [];
const EMPTY_SUGGESTIONS: ListedSuggestion[] = [];
/** Well under the hour the signed avatar links in the answer live. */
const SUGGESTIONS_KEPT_MS = 30 * 60_000;

/** `asked`: the request was sent from the list, so the row stays and says so instead of moving the others. */
export type ListedSuggestion = FriendSuggestion & { asked?: boolean };

type FriendState = {
  friends: FriendshipWithUser[];
  incoming: FriendshipWithUser[];
  outgoing: FriendshipWithUser[];
  /** Only until the list was read once; a later read replaces it quietly. */
  isLoading: boolean;
  loadingRequests: boolean;
  friendsFailed: boolean;
  requestsFailed: boolean;
  /** The list was read once: an empty one means no friends, not that nothing came yet. */
  friendsLoaded: boolean;
  requestsLoaded: boolean;
  /** People the user may know. Kept in step with friends, requests and blocks. */
  suggestions: ListedSuggestion[];
  /** When they were read, and over which connection. */
  suggestionsRead: { at: number; connection: number } | null;
  /** Counts how often the socket came up, for what a screen has to read again. */
  connections: number;

  // ─── Actions ───
  fetchFriends: () => Promise<void>;
  fetchRequests: () => Promise<void>;
  /** `code` names a refusal the UI words itself (server `friend_*` codes). */
  sendRequest: (username: string) => Promise<{ success: boolean; code?: string }>;
  acceptRequest: (requestId: string) => Promise<boolean>;
  declineRequest: (requestId: string) => Promise<boolean>;
  removeFriend: (userId: string) => Promise<boolean>;
  /** Asks the server only when the list is old, used up, or a lost connection may have kept news from it. */
  loadSuggestions: () => Promise<void>;
  /** The list went off screen: those asked from it need not hold their place any more. */
  settleSuggestions: () => void;
  addSuggested: (person: FriendSuggestion) => Promise<{ success: boolean; code?: string }>;
  /** False when the server did not take it; the person is back in the list then. */
  dismissSuggestion: (userId: string) => Promise<boolean>;

  // ─── WS Event Handlers ───
  handleFriendRequestCreate: (data: FriendshipWithUser) => void;
  handleFriendRequestAccept: (data: FriendshipWithUser) => void;
  handleFriendRequestDecline: (data: { id: string; user_id: string }) => void;
  handleFriendRemove: (data: { user_id: string }) => void;
  /** The user did something about a friend or a request on one of their devices. */
  handleFriendsChanged: () => void;
  handleSuggestionDismissed: (data: { user_id: string }) => void;
  connected: () => void;
  /** Live presence update for a friend — keeps sidebar online/offline filter accurate. */
  handlePresenceUpdate: (userId: string, status: UserStatus) => void;
};

// Index each immutable list once. A presence event should only redraw the affected DM avatars.
const presenceByList = new WeakMap<FriendshipWithUser[], Map<string, UserStatus>>();
export function friendStatus({ friends }: FriendState, userId: string): UserStatus | undefined {
  let index = presenceByList.get(friends);
  if (!index) {
    index = new Map();
    for (const friend of friends) {
      if (friend.status === "accepted") index.set(friend.user_id, friend.user_status);
    }
    presenceByList.set(friends, index);
  }
  return index.get(userId);
}

type Known = Pick<FriendState, "friends" | "incoming" | "outgoing" | "friendsLoaded" | "requestsLoaded" | "friendsFailed" | "requestsFailed">;

/** What somebody is to the user now. What the search said counts while the lists are missing or could not be read. */
export function relationTo(state: Known, person: Pick<FoundPerson, "user_id" | "relation">): FriendRelation {
  const same = (f: FriendshipWithUser) => f.user_id === person.user_id;
  if (state.friends.some(same)) return "friend";
  if (state.incoming.some(same)) return "incoming";
  if (state.outgoing.some(same)) return "outgoing";
  const known = state.friendsLoaded && state.requestsLoaded && !state.friendsFailed && !state.requestsFailed;
  return known ? "none" : person.relation;
}

/** Suggestions without those who are more than strangers by now. */
function onlyStrangers(list: ListedSuggestion[], known: FriendshipWithUser[]): ListedSuggestion[] {
  const ids = new Set(known.map((f) => f.user_id));
  return list.some((p) => !p.asked && ids.has(p.user_id)) ? list.filter((p) => p.asked || !ids.has(p.user_id)) : list;
}

function without(list: ListedSuggestion[], userId: string): ListedSuggestion[] {
  return list.some((p) => p.user_id === userId) ? list.filter((p) => p.user_id !== userId) : list;
}

const reads = snapshots<FriendState>();
function live(change: (state: FriendState) => Partial<FriendState>) {
  reads.record("friends", (state) => ({ ...state, ...change(state) }));
  return change;
}

export const useFriendStore = create<FriendState>((set, get) => ({
  friends: EMPTY_FRIENDS,
  incoming: EMPTY_INCOMING,
  outgoing: EMPTY_OUTGOING,
  isLoading: false,
  loadingRequests: false,
  friendsFailed: false,
  requestsFailed: false,
  friendsLoaded: false,
  requestsLoaded: false,
  suggestions: EMPTY_SUGGESTIONS,
  suggestionsRead: null,
  connections: 0,

  // ─── Actions ───

  fetchFriends: async () => {
    const owner = useAuthStore.getState().user?.id;
    const read = reads.begin("friends", "list");
    set({ isLoading: !get().friendsLoaded, friendsFailed: false });
    try {
      const res = await friendsApi.listFriends().catch(() => null);
      if (!read.pending() || owner !== useAuthStore.getState().user?.id) return;
      const friends = res?.success && res.data ? read.apply({ ...get(), friends: res.data }).friends : get().friends;
      set((s) => ({
        friends, isLoading: false, friendsFailed: !res?.success, friendsLoaded: s.friendsLoaded || !!res?.success,
        suggestions: onlyStrangers(s.suggestions, friends),
      }));
    } finally {
      read.close();
    }
  },

  fetchRequests: async () => {
    const owner = useAuthStore.getState().user?.id;
    const read = reads.begin("friends", "requests");
    set({ loadingRequests: !get().requestsLoaded, requestsFailed: false });
    try {
      const res = await friendsApi.listRequests().catch(() => null);
      if (!read.pending() || owner !== useAuthStore.getState().user?.id) return;
      const { incoming, outgoing } = res?.success && res.data
        ? read.apply({ ...get(), incoming: res.data.incoming ?? [], outgoing: res.data.outgoing ?? [] })
        : get();
      set((s) => ({
        incoming, outgoing, loadingRequests: false, requestsFailed: !res?.success, requestsLoaded: s.requestsLoaded || !!res?.success,
        suggestions: onlyStrangers(s.suggestions, [...incoming, ...outgoing]),
      }));
    } finally {
      read.close();
    }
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
          set(live((s) => ({
            outgoing: [request, ...s.outgoing.filter((r) => r.user_id !== request.user_id)],
            suggestions: onlyStrangers(s.suggestions, [request]),
          })));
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
      set(live((s) => ({
        // Remove from both lists (user could be on either side)
        incoming: s.incoming.filter((r) => r.id !== requestId),
        outgoing: s.outgoing.filter((r) => r.id !== requestId),
      })));
      return true;
    }
    return false;
  },

  removeFriend: async (userId: string) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await friendsApi.removeFriend(userId);
    if (owner !== useAuthStore.getState().user?.id) return false;
    if (res.success) {
      set(live((s) => ({
        friends: s.friends.filter((f) => f.user_id !== userId),
      })));
      return true;
    }
    return false;
  },

  loadSuggestions: async () => {
    const { suggestions: held, suggestionsRead: last, connections: connection } = get();
    if (held.length && last?.connection === connection && Date.now() - last.at < SUGGESTIONS_KEPT_MS) return;
    const owner = useAuthStore.getState().user?.id;
    const read = reads.begin("friends", "suggestions");
    try {
      const res = await friendsApi.listSuggestions().catch(() => null);
      if (!read.pending() || owner !== useAuthStore.getState().user?.id) return;
      // Nobody waits for suggestions: a failed read, or a server without them, leaves the list as it is.
      if (!res?.success || !res.data) return;
      const { friends, incoming, outgoing } = get();
      const { suggestions } = read.apply({ ...get(), suggestions: res.data });
      set({
        suggestions: onlyStrangers(suggestions, [...friends, ...incoming, ...outgoing]),
        suggestionsRead: { at: Date.now(), connection },
      });
    } finally {
      read.close();
    }
  },

  settleSuggestions: () => set((s) => s.suggestions.some((p) => p.asked) ? {
    suggestions: onlyStrangers(s.suggestions.map((p) => ({ ...p, asked: false })), [...s.friends, ...s.incoming, ...s.outgoing]),
  } : s),

  addSuggested: async (person) => {
    const owner = useAuthStore.getState().user?.id;
    const mark = (asked: boolean) => set(live((s) => ({
      suggestions: s.suggestions.map((p) => p.user_id === person.user_id ? { ...p, asked } : p),
    })));
    // Before the answer: the socket may tell of the request first.
    mark(true);
    const res = await get().sendRequest(person.username).catch(() => ({ success: false, code: undefined }));
    if (res.success || owner !== useAuthStore.getState().user?.id) return res;
    if (res.code === "friend_user_not_found") get().handleSuggestionDismissed({ user_id: person.user_id });
    else mark(false);
    return res;
  },

  dismissSuggestion: async (userId) => {
    const owner = useAuthStore.getState().user?.id;
    const at = get().suggestions.findIndex((p) => p.user_id === userId);
    const person = get().suggestions[at];
    if (!person) return true;
    get().handleSuggestionDismissed({ user_id: userId });
    const res = await friendsApi.dismissSuggestion(userId).catch(() => null);
    if (owner !== useAuthStore.getState().user?.id) return false;
    if (res?.success) return true;
    set(live((s) => {
      const rest = without(s.suggestions, userId);
      return { suggestions: onlyStrangers([...rest.slice(0, at), person, ...rest.slice(at)], [...s.friends, ...s.incoming, ...s.outgoing]) };
    }));
    return false;
  },

  // ─── WS Event Handlers ───

  handleFriendRequestCreate: (data: FriendshipWithUser) => {
    // A friend does not ask: this came late, or the friendship ended unheard. The server knows which.
    if (get().friends.some((f) => f.user_id === data.user_id)) return get().handleFriendsChanged();
    set(live((s) => ({
      incoming: [data, ...s.incoming.filter((r) => r.user_id !== data.user_id)],
      suggestions: onlyStrangers(s.suggestions, [data]),
    })));
  },

  handleFriendRequestAccept: (data: FriendshipWithUser) => {
    const other = (r: FriendshipWithUser) => r.user_id !== data.user_id;
    set(live((s) => ({
      incoming: s.incoming.filter(other),
      outgoing: s.outgoing.filter(other),
      friends: [data, ...s.friends.filter(other)],
      suggestions: onlyStrangers(s.suggestions, [data]),
    })));
  },

  handleFriendRequestDecline: (data: { id: string; user_id: string }) => {
    set(live((s) => ({
      incoming: s.incoming.filter((r) => r.id !== data.id),
      outgoing: s.outgoing.filter((r) => r.id !== data.id),
      suggestions: without(s.suggestions, data.user_id),
    })));
  },

  handleFriendRemove: (data: { user_id: string }) => {
    set(live((s) => ({
      friends: s.friends.filter((f) => f.user_id !== data.user_id),
      incoming: s.incoming.filter((r) => r.user_id !== data.user_id),
      outgoing: s.outgoing.filter((r) => r.user_id !== data.user_id),
      suggestions: without(s.suggestions, data.user_id),
    })));
  },

  handleFriendsChanged: () => {
    void get().fetchFriends();
    void get().fetchRequests();
  },

  handleSuggestionDismissed: (data) => {
    set(live((s) => ({ suggestions: without(s.suggestions, data.user_id) })));
  },

  connected: () => set((s) => ({ connections: s.connections + 1 })),

  handlePresenceUpdate: (userId, status) => {
    set(live((s) => {
      let changed = false;
      const next = s.friends.map((f) => {
        if (f.user_id === userId && f.user_status !== status) {
          changed = true;
          return { ...f, user_status: status };
        }
        return f;
      });
      return changed ? { friends: next } : s;
    }));
  },
}));
