/** Lets the stores end the channel voice call: a closed voice tab, a sign-out, a starting DM call. */
import { useEffect } from "react";
import { useVoiceStore } from "../stores/voiceStore";
import { registerVoiceLeave } from "../stores/shared/voiceControl";
import type { VoiceLeaveReason } from "../types";

export function useRegisterVoiceLeave(endVoice: (reason: VoiceLeaveReason) => void): void {
  useEffect(() => {
    useVoiceStore.getState().registerOnLeave(endVoice);
    // A starting call needs the audio session channel voice is holding.
    registerVoiceLeave(() => {
      if (useVoiceStore.getState().currentVoiceChannelId) endVoice("dm_call");
    });
    return () => {
      useVoiceStore.getState().registerOnLeave(null);
      registerVoiceLeave(null);
    };
  }, [endVoice]);
}
