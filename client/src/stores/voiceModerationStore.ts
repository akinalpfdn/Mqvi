/**
 * Voice Moderation Store — members' server mute and server deafen per server. The server keeps them
 * until a moderator lifts them, across leaving, rejoining and moves; this mirrors its list and follows
 * voice_moderation_update.
 */

import { create } from "zustand";
import i18n from "../i18n";
import * as voiceModerationApi from "../api/voiceModeration";
import { useToastStore } from "./toastStore";
import type { VoiceModeration, VoiceModerationChange, VoiceModerationUpdateData } from "../types";

/** Stable "neither" for selectors and members without a row. */
export const NO_VOICE_MODERATION: VoiceModeration = Object.freeze({ server_muted: false, server_deafened: false });

type VoiceModerationState = {
  /** serverId → userId → flags; only members with a flag set. A server is absent until fetched. */
  byServer: Record<string, Record<string, VoiceModeration>>;

  fetchServer: (serverId: string) => Promise<void>;
  /** Applies or lifts flags; false (after an error toast) when the server refused. */
  setModeration: (serverId: string, userId: string, change: VoiceModerationChange) => Promise<boolean>;
  handleUpdate: (data: VoiceModerationUpdateData) => void;
  clearServer: (serverId: string) => void;
};

/** Tracks in-flight fetches to prevent duplicate requests. */
const fetchingServers = new Set<string>();

function withFlags(
  byServer: VoiceModerationState["byServer"],
  serverId: string,
  userId: string,
  flags: VoiceModeration
): VoiceModerationState["byServer"] {
  const members = { ...(byServer[serverId] ?? {}) };
  if (flags.server_muted || flags.server_deafened) {
    members[userId] = { server_muted: flags.server_muted, server_deafened: flags.server_deafened };
  } else {
    delete members[userId];
  }
  return { ...byServer, [serverId]: members };
}

export const useVoiceModerationStore = create<VoiceModerationState>((set) => ({
  byServer: {},

  fetchServer: async (serverId) => {
    if (fetchingServers.has(serverId)) return;
    fetchingServers.add(serverId);
    try {
      const res = await voiceModerationApi.listVoiceModeration(serverId);
      if (res.success && res.data) {
        const members = res.data;
        set((s) => ({ byServer: { ...s.byServer, [serverId]: members } }));
      }
    } finally {
      fetchingServers.delete(serverId);
    }
  },

  setModeration: async (serverId, userId, change) => {
    const res = await voiceModerationApi.setVoiceModeration(serverId, userId, change);
    if (!res.success || !res.data) {
      useToastStore.getState().addToast("error", i18n.t("common:voiceModerationFailed"));
      return false;
    }
    const stored = res.data;
    set((s) => ({ byServer: withFlags(s.byServer, serverId, userId, stored) }));
    return true;
  },

  handleUpdate: (data) => {
    set((s) => ({ byServer: withFlags(s.byServer, data.server_id, data.user_id, data) }));
  },

  clearServer: (serverId) => {
    set((s) => {
      if (!(serverId in s.byServer)) return s;
      const next = { ...s.byServer };
      delete next[serverId];
      return { byServer: next };
    });
  },
}));

/** The member's stored flags, or null while the server's list has not been fetched. */
export function storedVoiceModeration(serverId: string, userId: string): VoiceModeration | null {
  const members = useVoiceModerationStore.getState().byServer[serverId];
  if (!members) return null;
  return members[userId] ?? NO_VOICE_MODERATION;
}

/** The member's flags for rendering; "neither" until the server's list arrives. */
export function useVoiceModeration(serverId: string | null | undefined, userId: string): VoiceModeration {
  return useVoiceModerationStore((s) => (serverId ? s.byServer[serverId]?.[userId] : undefined) ?? NO_VOICE_MODERATION);
}
