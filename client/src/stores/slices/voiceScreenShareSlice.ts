/**
 * voiceScreenShareSlice — screen share watch/focus state.
 *
 * Watch state is intentionally not persisted: subscriptions are per-session,
 * opt-in per click to avoid unnecessary bandwidth on join.
 */

import type { StateCreator } from "zustand";
import { playJoinSound, playLeaveSound } from "../../utils/sounds";
import type { NativeScreenShare } from "../../utils/nativePlugins";
import type { VoiceStore } from "../voiceStore";

export type VoiceScreenShareSlice = {
  /** streamer user IDs we're actively subscribed to */
  watchingScreenShares: Record<string, boolean>;
  /** streamerUserID -> viewer count (maintained via WS events) */
  screenShareViewers: Record<string, number>;
  /** Screen shares published in the native voice room (mobile apps); the page's room has none there. */
  nativeScreenShares: NativeScreenShare[];

  toggleWatchScreenShare: (userId: string) => void;
  focusScreenShare: (userId: string) => void;
  /** Clear watch state for a streamer who has stopped sharing or disconnected. */
  removeWatchScreenShare: (userId: string) => void;
  /** Stop watching a share that went away while its streamer still shows as sharing; tells the server. */
  dropWatchScreenShare: (userId: string) => void;
  /** After a presence resync: stop watching anyone not sharing in our channel any more. */
  pruneWatchesToLiveShares: () => void;
  setNativeScreenShares: (shares: NativeScreenShare[]) => void;
};

export const createVoiceScreenShareSlice: StateCreator<
  VoiceStore,
  [],
  [],
  VoiceScreenShareSlice
> = (set, get) => ({
  watchingScreenShares: {},
  screenShareViewers: {},
  nativeScreenShares: [],

  setNativeScreenShares: (shares) => set({ nativeScreenShares: shares }),

  toggleWatchScreenShare: (userId: string) => {
    const { watchingScreenShares, _wsSend } = get();
    const isWatching = watchingScreenShares[userId] ?? false;

    if (isWatching) {
      const next = { ...watchingScreenShares };
      delete next[userId];
      set({ watchingScreenShares: next });
      playLeaveSound();
    } else {
      set({ watchingScreenShares: { ...watchingScreenShares, [userId]: true } });
      playJoinSound();
    }

    if (_wsSend && get().voiceTarget?.kind !== "call") {
      _wsSend("screen_share_watch", {
        streamer_user_id: userId,
        watching: !isWatching,
      });
    }
  },

  removeWatchScreenShare: (userId: string) => {
    const { watchingScreenShares } = get();
    if (!watchingScreenShares[userId]) return;
    const next = { ...watchingScreenShares };
    delete next[userId];
    set({ watchingScreenShares: next });
  },

  dropWatchScreenShare: (userId: string) => {
    const { watchingScreenShares, _wsSend } = get();
    if (!watchingScreenShares[userId]) return;
    get().removeWatchScreenShare(userId);
    if (get().voiceTarget?.kind === "call") return;
    _wsSend?.("screen_share_watch", { streamer_user_id: userId, watching: false });
  },

  pruneWatchesToLiveShares: () => {
    if (get().voiceTarget?.kind === "call") return;
    const { watchingScreenShares, voiceStates, currentVoiceChannelId } = get();
    const sharing = new Set(
      (currentVoiceChannelId ? voiceStates[currentVoiceChannelId] ?? [] : [])
        .filter((s) => s.is_streaming)
        .map((s) => s.user_id)
    );
    for (const userId of Object.keys(watchingScreenShares)) {
      if (!sharing.has(userId)) get().removeWatchScreenShare(userId);
    }
  },

  focusScreenShare: (userId: string) => {
    const { watchingScreenShares, _wsSend } = get();
    const watchingIds = Object.keys(watchingScreenShares);

    if (watchingIds.length === 1 && watchingScreenShares[userId]) return;

    if (_wsSend && get().voiceTarget?.kind !== "call") {
      for (const id of watchingIds) {
        if (id !== userId) {
          _wsSend("screen_share_watch", { streamer_user_id: id, watching: false });
        }
      }
      if (!watchingScreenShares[userId]) {
        _wsSend("screen_share_watch", { streamer_user_id: userId, watching: true });
      }
    }

    set({ watchingScreenShares: { [userId]: true } });
    playLeaveSound();
  },
});
