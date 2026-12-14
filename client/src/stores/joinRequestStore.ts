/**
 * joinRequestStore — per-server pending join-request counts for PermApproveMembers holders.
 * Drives the sidebar badge and the requests screen's live refresh. Kept in sync by the
 * `join_request_update` WS event and by explicit count/list fetches.
 */

import { create } from "zustand";
import {
  getJoinRequestCount,
  approveJoinRequest,
  rejectJoinRequest,
} from "../api/joinRequests";
import type { MutationResult } from "../types";

type JoinRequestState = {
  /** serverId -> number of pending join requests. */
  pendingCounts: Record<string, number>;
  revisions: Record<string, number>;
  receiveCount: (serverId: string, count: number) => void;
  setPendingCount: (serverId: string, count: number) => void;
  fetchCount: (serverId: string) => Promise<void>;

  /**
   * Deciding a request drops the badge count by one straight away.
   *
   * The screen used to call the api directly and filter its own list, leaving the count untouched:
   * the row disappeared while the sidebar still claimed a request was pending, until the
   * join_request_update event arrived to correct it.
   */
  approve: (serverId: string, userId: string) => Promise<MutationResult>;
  reject: (serverId: string, userId: string) => Promise<MutationResult>;

  clear: () => void;
};

export const useJoinRequestStore = create<JoinRequestState>((set, get) => ({
  pendingCounts: {},
  revisions: {},
  // The count can stay unchanged while the underlying membership changes.
  receiveCount: (serverId, count) => set((s) => ({
    pendingCounts: { ...s.pendingCounts, [serverId]: count },
    revisions: { ...s.revisions, [serverId]: (s.revisions[serverId] ?? 0) + 1 },
  })),

  setPendingCount: (serverId, count) =>
    set((s) => ({ pendingCounts: { ...s.pendingCounts, [serverId]: count } })),

  fetchCount: async (serverId) => {
    const revision = get().revisions[serverId];
    const res = await getJoinRequestCount(serverId);
    if (res.success && res.data && get().revisions[serverId] === revision) {
      get().receiveCount(serverId, res.data.count);
    }
  },

  approve: async (serverId, userId) => {
    const revision = get().revisions[serverId];
    const res = await approveJoinRequest(serverId, userId);
    if (!res.success) return { ok: false, error: res.error };
    if (get().revisions[serverId] === revision) decrement(set, serverId);
    return { ok: true };
  },

  reject: async (serverId, userId) => {
    const revision = get().revisions[serverId];
    const res = await rejectJoinRequest(serverId, userId);
    if (!res.success) return { ok: false, error: res.error };
    if (get().revisions[serverId] === revision) decrement(set, serverId);
    return { ok: true };
  },

  clear: () => set({ pendingCounts: {}, revisions: {} }),
}));

/**
 * Drop one from the badge, never below zero.
 *
 * The authoritative count arrives in join_request_update; this only has to be right until then, and
 * two moderators deciding at once must not push it negative.
 */
function decrement(
  set: (fn: (s: JoinRequestState) => Partial<JoinRequestState>) => void,
  serverId: string
): void {
  set((s) => ({
    pendingCounts: {
      ...s.pendingCounts,
      [serverId]: Math.max(0, (s.pendingCounts[serverId] ?? 0) - 1),
    },
  }));
}
