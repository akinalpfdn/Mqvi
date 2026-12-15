/**
 * useIdleVisibility — true until the mouse has been still for `delayMs`, true again on the next
 * move. While `enabled` is false, or while `isPinned` (the pointer rests on the thing itself), it
 * stays true.
 */

import { useEffect, useState } from "react";

export function useIdleVisibility(enabled: boolean, isPinned: boolean, delayMs: number, activity?: number): boolean {
  const [isIdle, setIsIdle] = useState(false);
  const isActive = enabled && !isPinned;

  useEffect(() => {
    if (!isActive) return;
    let timer = window.setTimeout(() => setIsIdle(true), delayMs);
    function handleMove() {
      setIsIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIsIdle(true), delayMs);
    }
    document.addEventListener("mousemove", handleMove);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousemove", handleMove);
      // Next time it starts from shown, not from the idle state it was left in.
      setIsIdle(false);
    };
  }, [isActive, delayMs, activity]);

  return !isActive || !isIdle;
}
