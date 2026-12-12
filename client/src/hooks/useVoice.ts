/**
 * useVoice — Voice join/leave orchestration hook.
 *
 * Coordinates between voiceStore (state) and useWebSocket (WS events).
 * Orchestration layer — neither store handles both concerns alone.
 */

import { useCallback } from "react";
import { useVoiceStore } from "../stores/voiceStore";
import { announceVoiceLeave } from "../stores/shared/voiceLeaveOutbox";
import { switchVoiceChannel } from "../stores/shared/voiceSwitch";
import { useToastStore } from "../stores/toastStore";
import i18n from "../i18n";
import type { VoiceJoinIntent } from "../types";

type VoiceActions = {
  joinVoice: (channelId: string) => Promise<void>;
  leaveVoice: () => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  toggleScreenShare: () => void;
};

type UseVoiceParams = {
  sendVoiceJoin: (channelId: string, intent: VoiceJoinIntent) => void;
  /** A channel switch's leave, websocket only: the join that follows moves the call anyway. joinId names the call left. */
  sendVoiceLeave: (channelId: string, joinId?: string | null) => void;
  sendVoiceStateUpdate: (state: {
    is_muted?: boolean;
    is_deafened?: boolean;
    is_streaming?: boolean;
  }) => void;
};

export function useVoice({
  sendVoiceJoin,
  sendVoiceLeave,
  sendVoiceStateUpdate,
}: UseVoiceParams): VoiceActions {
  const joinVoiceChannel = useVoiceStore((s) => s.joinVoiceChannel);
  const leaveVoiceChannel = useVoiceStore((s) => s.leaveVoiceChannel);
  const storeToggleMute = useVoiceStore((s) => s.toggleMute);
  const storeToggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const storeSetStreaming = useVoiceStore((s) => s.setStreaming);

  const joinVoice = useCallback(
    async (channelId: string) => {
      const currentChannel = useVoiceStore.getState().currentVoiceChannelId;

      // Already in this channel
      if (currentChannel === channelId) return;

      // In a different channel: the call's room is swapped under it, so nothing on screen closes and
      // reopens. Without the target's token it leaves first and joins, as before.
      if (currentChannel) {
        const outcome = await switchVoiceChannel(channelId, sendVoiceLeave);
        if (outcome === "switched") sendVoiceJoin(channelId, "join");
        if (outcome === "kept") useToastStore.getState().addToast("error", i18n.t("voice:channelSwitchFailed"), 6000);
        if (outcome === "failed") useToastStore.getState().addToast("error", i18n.t("voice:youWereDisconnected"), 6000);
        if (outcome !== "unavailable") return;
        sendVoiceLeave(currentChannel);
        leaveVoiceChannel();
      }

      const tokenData = await joinVoiceChannel(channelId);
      if (!tokenData) return;

      // The user asking for this call: it moves here from any other app of theirs.
      sendVoiceJoin(channelId, "join");
    },
    [joinVoiceChannel, leaveVoiceChannel, sendVoiceJoin, sendVoiceLeave]
  );

  const leaveVoice = useCallback(() => {
    const channelId = useVoiceStore.getState().currentVoiceChannelId;
    if (channelId) announceVoiceLeave(channelId);
    leaveVoiceChannel();
  }, [leaveVoiceChannel]);

  const toggleMute = useCallback(() => {
    storeToggleMute();

    const { isMuted, isDeafened } = useVoiceStore.getState();
    sendVoiceStateUpdate({ is_muted: isMuted, is_deafened: isDeafened });
  }, [storeToggleMute, sendVoiceStateUpdate]);

  const toggleDeafen = useCallback(() => {
    storeToggleDeafen();

    const { isMuted, isDeafened } = useVoiceStore.getState();
    sendVoiceStateUpdate({ is_muted: isMuted, is_deafened: isDeafened });
  }, [storeToggleDeafen, sendVoiceStateUpdate]);

  const toggleScreenShare = useCallback(() => {
    // Server notification is centralized in VoiceStateManager (fires on every
    // isStreaming change), so all stop paths reach other clients — not just this.
    const { isStreaming } = useVoiceStore.getState();
    storeSetStreaming(!isStreaming);
  }, [storeSetStreaming]);

  return { joinVoice, leaveVoice, toggleMute, toggleDeafen, toggleScreenShare };
}
