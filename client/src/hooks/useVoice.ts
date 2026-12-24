/**
 * useVoice — Voice join/leave orchestration hook.
 *
 * Coordinates between voiceStore (state) and useWebSocket (WS events).
 * Orchestration layer — neither store handles both concerns alone.
 */

import { useCallback, useRef } from "react";
import { useVoiceStore } from "../stores/voiceStore";
import { announceVoiceLeave } from "../stores/shared/voiceLeaveOutbox";
import { switchVoiceChannel } from "../stores/shared/voiceSwitch";
import { useToastStore } from "../stores/toastStore";
import i18n from "../i18n";
import type { VoiceJoinIntent, VoiceLeaveReason, VoiceSwitchLeaveReason } from "../types";

type VoiceActions = {
  joinVoice: (channelId: string) => Promise<void>;
  /** The hang-up buttons. Takes no argument: it is used as a click handler. */
  leaveVoice: () => void;
  /** Every other way this app ends the call, saying why. */
  endVoice: (reason: VoiceLeaveReason) => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  toggleScreenShare: () => void;
};

type UseVoiceParams = {
  sendVoiceJoin: (channelId: string, intent: VoiceJoinIntent) => void;
  /** A channel switch's leave, websocket only: the join that follows moves the call anyway. joinId names the call left. */
  sendVoiceLeave: (channelId: string, reason: VoiceSwitchLeaveReason, joinId?: string | null) => void;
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

  const startJoin = useCallback(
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
        const remaining = useVoiceStore.getState().currentVoiceChannelId;
        if (remaining) {
          sendVoiceLeave(remaining, "switch_fallback");
          leaveVoiceChannel();
        }
      }

      const tokenData = await joinVoiceChannel(channelId);
      if (!tokenData) return;

      // The user asking for this call: it moves here from any other app of theirs.
      sendVoiceJoin(channelId, "join");
    },
    [joinVoiceChannel, leaveVoiceChannel, sendVoiceJoin, sendVoiceLeave]
  );

  // The list can remount while the microphone prompt is pending. Share the
  // original attempt so a second tap cannot request another token or WS join.
  const pending = useRef<{ id: string; promise: Promise<void> } | null>(null);
  const joinVoice = useCallback((id: string) => {
    if (pending.current?.id === id) return pending.current.promise;
    const promise = startJoin(id).finally(() => {
      if (pending.current?.promise === promise) pending.current = null;
    });
    pending.current = { id, promise };
    return promise;
  }, [startJoin]);

  const endVoice = useCallback((reason: VoiceLeaveReason) => {
    const channelId = useVoiceStore.getState().currentVoiceChannelId;
    if (channelId) announceVoiceLeave(channelId, reason);
    leaveVoiceChannel();
  }, [leaveVoiceChannel]);

  const leaveVoice = useCallback(() => endVoice("hang_up"), [endVoice]);

  const toggleMute = useCallback(() => {
    storeToggleMute();

    const { isMuted, isDeafened } = useVoiceStore.getState();
    if (useVoiceStore.getState().voiceTarget?.kind === "call") return;
    sendVoiceStateUpdate({ is_muted: isMuted, is_deafened: isDeafened });
  }, [storeToggleMute, sendVoiceStateUpdate]);

  const toggleDeafen = useCallback(() => {
    storeToggleDeafen();

    const { isMuted, isDeafened } = useVoiceStore.getState();
    if (useVoiceStore.getState().voiceTarget?.kind === "call") return;
    sendVoiceStateUpdate({ is_muted: isMuted, is_deafened: isDeafened });
  }, [storeToggleDeafen, sendVoiceStateUpdate]);

  const toggleScreenShare = useCallback(() => {
    // Server notification is centralized in VoiceStateManager (fires on every
    // isStreaming change), so all stop paths reach other clients — not just this.
    const { isStreaming } = useVoiceStore.getState();
    storeSetStreaming(!isStreaming);
  }, [storeSetStreaming]);

  return { joinVoice, leaveVoice, endVoice, toggleMute, toggleDeafen, toggleScreenShare };
}
