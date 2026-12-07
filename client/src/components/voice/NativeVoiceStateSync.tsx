/**
 * NativeVoiceStateSync — the mobile apps' counterpart of VoiceStateManager's volume sync. Voice runs in the
 * native room there, so per-user volume, local mute, master volume and a moderator's deafen reach
 * it through the plugin, as the same gains the page's LiveKit room gets everywhere else; noise
 * reduction, mic sensitivity and input volume reach its mic chain. The ping in the user bar comes
 * back the other way (useNativeVoiceRtt).
 */

import { useEffect } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { nativeVoiceSetAudioProcessing, nativeVoiceSetRemoteVolumes } from "../../utils/nativePlugins";
import { remoteAudioGains } from "../../utils/remoteAudioGain";
import { useNativeVoiceRtt } from "../../hooks/useNativeVoiceRtt";

function NativeVoiceStateSync() {
  const userVolumes = useVoiceStore((s) => s.userVolumes);
  const screenShareVolumes = useVoiceStore((s) => s.screenShareVolumes);
  const masterVolume = useVoiceStore((s) => s.masterVolume);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const isServerDeafened = useVoiceStore((s) => s.isServerDeafened);
  const noiseReductionMode = useVoiceStore((s) => s.noiseReductionMode);
  const micSensitivity = useVoiceStore((s) => s.micSensitivity);
  const inputVolume = useVoiceStore((s) => s.inputVolume);
  useNativeVoiceRtt();

  useEffect(() => {
    nativeVoiceSetAudioProcessing({ mode: noiseReductionMode, sensitivity: micSensitivity, inputVolume }).catch((err: unknown) => {
      // The iOS plugin has no mic chain yet.
      if ((err as { code?: string })?.code === "UNIMPLEMENTED") return;
      console.error("[NativeVoiceStateSync] setAudioProcessing failed:", err);
    });
  }, [noiseReductionMode, micSensitivity, inputVolume]);

  useEffect(() => {
    const gains = remoteAudioGains({ userVolumes, screenShareVolumes, masterVolume, isDeafened, isServerDeafened });
    nativeVoiceSetRemoteVolumes(gains).catch((err: unknown) => {
      console.error("[NativeVoiceStateSync] setRemoteVolumes failed:", err);
    });
  }, [userVolumes, screenShareVolumes, masterVolume, isDeafened, isServerDeafened]);

  return null;
}

export default NativeVoiceStateSync;
