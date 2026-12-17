/**
 * NativeVoiceStateSync — the mobile apps' counterpart of VoiceStateManager's volume sync. Voice runs in the
 * native room there, so per-user volume, local mute, master volume and the user's own deafen reach
 * it through the plugin, as the same gains the page's LiveKit room gets everywhere else. A moderator's
 * deafen is not folded in: the native engines read it from their participant attribute, so a lift
 * applies while this page sleeps, and folded here the gains they fall back to would still be zero. Noise
 * reduction, mic sensitivity and input volume reach its mic chain; the shares being watched decide
 * what it receives. The ping in the user bar and the room's published shares come back the other way.
 */

import { useEffect } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { channelNameIn, useChannelStore } from "../../stores/channelStore";
import {
  nativeVoiceSetAudioProcessing,
  nativeVoiceSetCallName,
  nativeVoiceSetRemoteVolumes,
  nativeVoiceSetWatchedScreenShares,
  onNativeVoiceScreenShares,
} from "../../utils/nativePlugins";
import { getCapacitorPlatform } from "../../utils/constants";
import { remoteAudioGains } from "../../utils/remoteAudioGain";
import { useNativeVoiceRtt } from "../../hooks/useNativeVoiceRtt";
import { useShareWatchGrace } from "../../hooks/useShareWatchGrace";

function NativeVoiceStateSync() {
  const userVolumes = useVoiceStore((s) => s.userVolumes);
  const screenShareVolumes = useVoiceStore((s) => s.screenShareVolumes);
  const masterVolume = useVoiceStore((s) => s.masterVolume);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const noiseReductionMode = useVoiceStore((s) => s.noiseReductionMode);
  const micSensitivity = useVoiceStore((s) => s.micSensitivity);
  const inputVolume = useVoiceStore((s) => s.inputVolume);
  const callId = useVoiceStore((s) => s.voiceTarget?.kind === "call" ? s.voiceTarget.callId : undefined);
  const watchingScreenShares = useVoiceStore((s) => s.watchingScreenShares);
  const shareWatchGrace = useShareWatchGrace();
  useNativeVoiceRtt();
  // iOS shows the call to CallKit under the channel's name (a channel of another server is not listed:
  // the call keeps the name it has).
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const callName = useChannelStore((s) => channelNameIn(s.categories, currentVoiceChannelId));

  useEffect(() => {
    if (!callName) return;
    nativeVoiceSetCallName(callName).catch((err: unknown) => {
      console.error("[NativeVoiceStateSync] setCallName failed:", err);
    });
  }, [callName]);

  useEffect(() => {
    nativeVoiceSetAudioProcessing({ mode: noiseReductionMode, sensitivity: micSensitivity, inputVolume }).catch((err: unknown) => {
      // The iOS plugin has no mic chain yet.
      if ((err as { code?: string })?.code === "UNIMPLEMENTED") return;
      console.error("[NativeVoiceStateSync] setAudioProcessing failed:", err);
    });
  }, [noiseReductionMode, micSensitivity, inputVolume]);

  useEffect(() => {
    // iOS also needs gains between rooms for a locked-screen answer (NativeDirectCall).
    if (getCapacitorPlatform() === "ios") return;
    const gains = remoteAudioGains({ userVolumes, screenShareVolumes, masterVolume, isDeafened, isServerDeafened: false });
    nativeVoiceSetRemoteVolumes(gains).catch((err: unknown) => {
      console.error("[NativeVoiceStateSync] setRemoteVolumes failed:", err);
    });
  }, [userVolumes, screenShareVolumes, masterVolume, isDeafened]);

  useEffect(() => {
    const users = Object.keys(watchingScreenShares);
    const sync = callId ? nativeVoiceSetWatchedScreenShares(users, callId) : nativeVoiceSetWatchedScreenShares(users);
    sync.catch((err: unknown) => {
      console.error("[NativeVoiceStateSync] setWatchedScreenShares failed:", err);
    });
  }, [watchingScreenShares, callId]);

  // A share that goes away while watched is kept for a restart's grace, as on the web path.
  useEffect(() => {
    let previous = new Set<string>();
    let stop: (() => void) | null = null;
    let cancelled = false;
    onNativeVoiceScreenShares((shares) => {
      const current = new Set(shares.map((share) => share.userId));
      for (const userId of previous) if (!current.has(userId)) shareWatchGrace.shareGone(userId);
      for (const userId of current) if (!previous.has(userId)) shareWatchGrace.shareBack(userId);
      previous = current;
      useVoiceStore.getState().setNativeScreenShares(shares);
    })
      .then((remove) => {
        if (cancelled) remove();
        else stop = remove;
      })
      .catch((err: unknown) => console.error("[NativeVoiceStateSync] screen share listener failed:", err));
    return () => {
      cancelled = true;
      stop?.();
      useVoiceStore.getState().setNativeScreenShares([]);
    };
  }, [shareWatchGrace]);

  return null;
}

export default NativeVoiceStateSync;
