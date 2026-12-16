/**
 * voiceWsSlice — WebSocket event handlers for voice state.
 *
 * Pure state transformers — no side effects beyond updating Zustand state,
 * except the disconnect handlers, which also tear down the native voice
 * session (iOS room + mobile foreground service) the way leaveVoiceChannel does.
 * Handlers cross-slice: disconnect handlers also reset screenshare fields
 * owned by voiceScreenShareSlice. Legal because slices share a single store.
 */

import type { StateCreator } from "zustand";
import type { VoiceState, VoiceStateUpdateData } from "../../types";
import type { VoiceStore } from "../voiceStore";
import { useToastStore } from "../toastStore";
import i18n from "../../i18n";

export type VoiceWsSlice = {
  afkKickInfo: { channelName: string; serverName: string } | null;

  handleVoiceStateUpdate: (data: VoiceStateUpdateData) => void;
  handleVoiceStatesSync: (states: VoiceState[]) => void;
  /**
   * Replace one server's voice states and timers, leaving other servers alone. Sent when what this
   * user may see in that server changed, so channels they lost view of disappear.
   */
  handleVoiceServerStatesSync: (
    serverId: string,
    states: VoiceState[],
    timers: Record<string, number>
  ) => void;
  /** Replace all channel timers (called on voice_states_sync to populate fresh state). */
  applyChannelTimers: (timers: Record<string, number>) => void;
  /** Server says channel went 0 → 1 participant. */
  handleVoiceChannelTimerStart: (channelId: string, startedAt: number) => void;
  /** Server says channel went to 0 participants. */
  handleVoiceChannelTimerStop: (channelId: string) => void;
  updateUserInfo: (userId: string, displayName: string, avatarUrl: string) => void;
  handleForceDisconnect: () => void;
  handleAFKKick: (channelName: string, serverName: string) => void;
  /** Another app of the user took the call in channelId over; a call this app has since moved on to stays. */
  handleVoiceReplaced: (channelId: string) => void;
  handleScreenShareViewerUpdate: (data: {
    streamer_user_id: string;
    channel_id: string;
    viewer_count: number;
    viewer_user_id: string;
    action: string;
  }) => void;
  dismissAFKKick: () => void;
};

export const createVoiceWsSlice: StateCreator<
  VoiceStore,
  [],
  [],
  VoiceWsSlice
> = (set, get) => ({
  afkKickInfo: null,

  handleVoiceStateUpdate: (data: VoiceStateUpdateData) => {
    set((state) => {
      const newStates = { ...state.voiceStates };

      switch (data.action) {
        case "join": {
          // Remove user from all channels (can only be in one)
          for (const channelId of Object.keys(newStates)) {
            newStates[channelId] = newStates[channelId].filter(
              (s) => s.user_id !== data.user_id
            );
            if (newStates[channelId].length === 0) {
              delete newStates[channelId];
            }
          }

          const channelStates = newStates[data.channel_id] ?? [];
          newStates[data.channel_id] = [
            ...channelStates,
            {
              user_id: data.user_id,
              channel_id: data.channel_id,
              channel_name: data.channel_name,
              server_id: data.server_id,
              username: data.username,
              display_name: data.display_name,
              avatar_url: data.avatar_url,
              is_muted: data.is_muted,
              is_deafened: data.is_deafened,
              is_streaming: data.is_streaming,
              is_camera_on: data.is_camera_on,
              share_quality: data.share_quality,
              is_server_muted: data.is_server_muted,
              is_server_deafened: data.is_server_deafened,
            },
          ];
          break;
        }

        case "leave": {
          if (newStates[data.channel_id]) {
            newStates[data.channel_id] = newStates[data.channel_id].filter(
              (s) => s.user_id !== data.user_id
            );
            if (newStates[data.channel_id].length === 0) {
              delete newStates[data.channel_id];
            }
          }
          break;
        }

        case "update": {
          if (newStates[data.channel_id]) {
            newStates[data.channel_id] = newStates[data.channel_id].map((s) =>
              s.user_id === data.user_id
                ? {
                    ...s,
                    is_muted: data.is_muted,
                    is_deafened: data.is_deafened,
                    is_streaming: data.is_streaming,
                    is_camera_on: data.is_camera_on,
                    share_quality: data.share_quality,
                    is_server_muted: data.is_server_muted,
                    is_server_deafened: data.is_server_deafened,
                  }
                : s
            );
          }
          break;
        }
      }

      return { voiceStates: newStates };
    });
  },

  handleVoiceStatesSync: (states: VoiceState[]) => {
    const grouped: Record<string, VoiceState[]> = {};

    for (const state of states) {
      if (!grouped[state.channel_id]) {
        grouped[state.channel_id] = [];
      }
      grouped[state.channel_id].push(state);
    }

    set({ voiceStates: grouped });
  },

  handleVoiceServerStatesSync: (serverId, states, timers) => {
    set((state) => {
      const nextStates: Record<string, VoiceState[]> = {};
      // The server's channels are the ones this client holds participants of for it — a timer only
      // runs where someone is, so these cover the timers to drop as well.
      const serverChannels = new Set<string>();
      for (const [channelId, list] of Object.entries(state.voiceStates)) {
        const kept = list.filter((s) => s.server_id !== serverId);
        if (kept.length !== list.length) serverChannels.add(channelId);
        if (kept.length > 0) nextStates[channelId] = kept;
      }
      for (const s of states) {
        nextStates[s.channel_id] = [...(nextStates[s.channel_id] ?? []), s];
      }

      const nextTimers = { ...state.channelTimers };
      for (const channelId of serverChannels) delete nextTimers[channelId];
      Object.assign(nextTimers, timers);

      return { voiceStates: nextStates, channelTimers: nextTimers };
    });
  },

  applyChannelTimers: (timers: Record<string, number>) => {
    set({ channelTimers: { ...timers } });
  },

  handleVoiceChannelTimerStart: (channelId, startedAt) => {
    set((state) => ({
      channelTimers: { ...state.channelTimers, [channelId]: startedAt },
    }));
  },

  handleVoiceChannelTimerStop: (channelId) => {
    set((state) => {
      if (!(channelId in state.channelTimers)) return state;
      const next = { ...state.channelTimers };
      delete next[channelId];
      return { channelTimers: next };
    });
  },

  updateUserInfo: (userId, displayName, avatarUrl) => {
    set((state) => {
      let changed = false;
      const newStates = { ...state.voiceStates };

      for (const channelId of Object.keys(newStates)) {
        const idx = newStates[channelId].findIndex((s) => s.user_id === userId);
        if (idx !== -1) {
          const entry = newStates[channelId][idx];
          if (entry.display_name !== displayName || entry.avatar_url !== avatarUrl) {
            const newArr = [...newStates[channelId]];
            newArr[idx] = { ...entry, display_name: displayName, avatar_url: avatarUrl };
            newStates[channelId] = newArr;
            changed = true;
          }
        }
      }

      return changed ? { voiceStates: newStates } : {};
    });
  },

  // Forced exits do not bump _joinGeneration: the event does not say which session it is about, and
  // a late one would cancel a join the user has just started for another channel.
  handleForceDisconnect: () => {
    // Admin force-disconnected us — same cleanup as leave but no WS event sent
    // (server already cleared state). isMuted/isDeafened preserved.
    if (get().voiceTarget?.kind === "call") return;
    get()._teardownSession();
  },

  handleAFKKick: (channelName: string, serverName: string) => {
    if (get().voiceTarget?.kind === "call") return;
    get()._teardownSession({ afkKickInfo: { channelName, serverName } });
  },

  dismissAFKKick: () => set({ afkKickInfo: null }),

  handleVoiceReplaced: (channelId: string) => {
    // No leave is sent: the call is the other app's now, and a leave would end it.
    if (get().currentVoiceChannelId !== channelId) return;
    if (get().voiceTarget?.kind === "call") return;
    get()._teardownSession({ wasReplaced: true });
    useToastStore.getState().addToast("info", i18n.t("voice:voiceMovedToAnotherDevice"), 6000);
  },

  handleScreenShareViewerUpdate: (data) => {
    set((state) => {
      const next = { ...state.screenShareViewers };
      if (data.viewer_count > 0) {
        next[data.streamer_user_id] = data.viewer_count;
      } else {
        delete next[data.streamer_user_id];
      }
      return { screenShareViewers: next };
    });
  },
});
