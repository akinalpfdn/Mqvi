/**
 * Whether the voice room's control bar floats over a stream: only while one is being watched on a
 * mouse-driven screen. On touch screens a native share view is drawn over the page and would hide a
 * floating bar, so there it always stays in the layout.
 */

import { useVoiceStore } from "../stores/voiceStore";
import { useMediaQuery } from "./useMediaQuery";

export function useControlBarFloats(): boolean {
  const hasMouse = useMediaQuery("(hover: hover) and (pointer: fine)");
  const isWatchingShare = useVoiceStore((s) => {
    const states = s.currentVoiceChannelId ? s.voiceStates[s.currentVoiceChannelId] : undefined;
    return !!states?.some((v) => v.is_streaming && s.watchingScreenShares[v.user_id]);
  });
  return hasMouse && isWatchingShare;
}
