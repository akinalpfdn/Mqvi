import { useEffect, useRef, useState } from "react";
import { BackPriority, pushBackHandler } from "../utils/backStack";

/**
 * Closes this layer when the Android back button is pressed, for as long as it is mounted
 * and `enabled`. Pass `enabled` when the component stays mounted while hidden — a handler
 * registered by an invisible layer would swallow the gesture and the app could never be
 * backed out of. No-op on desktop and web, where nothing dispatches the back gesture.
 *
 * The back stack uses a handler up when it runs it. A layer that stays open after its back (a
 * drawer closed inside settings, a sheet page stepping back to its list) registers again, or the
 * next back would skip it and leave the app.
 */
export function useBackHandler(onBack: () => void, enabled = true, priority: number = BackPriority.Layer): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    return pushBackHandler(() => {
      latest.current();
      setGeneration((g) => g + 1);
    }, priority);
  }, [enabled, priority, generation]);
}
