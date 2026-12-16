/** Whether a live screen share in the current voice channel is being watched. */
import { useVoiceStore } from "../stores/voiceStore";

export function useIsWatchingShare(): boolean {
  return useVoiceStore((s) => {
    if (s.voiceTarget?.kind === "call") return Object.values(s.watchingScreenShares).some(Boolean);
    const states = s.currentVoiceChannelId ? s.voiceStates[s.currentVoiceChannelId] : undefined;
    return !!states?.some((v) => v.is_streaming && s.watchingScreenShares[v.user_id]);
  });
}
