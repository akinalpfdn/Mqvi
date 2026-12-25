import { useSyncExternalStore } from "react";
import { ENTER_SHARE } from "./story";
import type { Playhead } from "./useStory";

/** The part of the text written so far. The scroll writes it, and scrolling back takes it away. */
export function useTyped(text: string | null, head: Playhead): string {
  const count = useSyncExternalStore(head.subscribe, () => (text ? Math.min(text.length, Math.ceil((head.share / ENTER_SHARE) * text.length)) : 0));
  return text ? text.slice(0, count) : "";
}
