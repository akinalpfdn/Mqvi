/**
 * LIFO registry of "close the top-most UI layer" handlers.
 *
 * The Android hardware back button consults this before navigating or minimizing, so a
 * full-screen panel can never trap the user. Layers register while they are mounted.
 */

type BackHandler = () => void;

/** Back reaches a higher priority first, then the most recent layer within a priority. */
export const BackPriority = {
  Server: -3,
  Page: -2,
  /** Blocks gestures on the underlying call, but permits replies inside the conversation. */
  VoiceChat: -1,
  Settings: -0.5,
  /** Panels, sheets, dialogs. */
  Layer: 0,
  /** Something drawn above every layer (the guide spotlight), even ones opened after it. */
  Overlay: 1,
} as const;

type Entry = { handler: BackHandler; priority: number };

const entries: Entry[] = [];

/** An edge drag must not pull the page out from beneath a sheet or dialog. */
export function hasBackLayer(minimum: number = BackPriority.VoiceChat): boolean {
  return entries.some((entry) => entry.priority >= minimum);
}

/** Registers a handler for as long as the layer is open. Returns the unregister function. */
export function pushBackHandler(handler: BackHandler, priority: number = BackPriority.Layer): () => void {
  const entry: Entry = { handler, priority };
  entries.push(entry);

  return () => {
    const index = entries.lastIndexOf(entry);
    if (index !== -1) entries.splice(index, 1);
  };
}

/** Closes the top-most layer. Returns false when nothing was open. */
export function handleBack(): boolean {
  let top = -1;
  for (let i = 0; i < entries.length; i++) {
    if (top === -1 || entries[i].priority >= entries[top].priority) top = i;
  }
  if (top === -1) return false;

  // Used up as it runs: a second back pressed before React has re-rendered must reach the next
  // layer, not close this one again. A layer that stays open registers again (useBackHandler).
  const [entry] = entries.splice(top, 1);
  entry.handler();
  return true;
}
