/** Closes a voice channel's tabs once the call is no longer in it: a leave, or a move. */
import { useEffect, useRef } from "react";
import { useVoiceStore } from "../stores/voiceStore";
import { useUIStore } from "../stores/uiStore";

export function useVoiceTabCleanup(): void {
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const previous = useRef(currentVoiceChannelId);

  useEffect(() => {
    const prev = previous.current;
    previous.current = currentVoiceChannelId;
    // A move made by the native engine goes from channel to channel without a leave in between; the
    // target's tab is open by then, so closing the old one shows no other tab first.
    if (prev && prev !== currentVoiceChannelId) useUIStore.getState().closeVoiceTabs(prev);
  }, [currentVoiceChannelId]);
}
