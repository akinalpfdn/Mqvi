import { useEffect, useState } from "react";

/** How long the ring stays after speech stops, so it does not flicker between syllables (~Discord's 250-350 ms). */
export const SPEAKING_HOLD_MS = 150;

/** Speaking as shown: on at once, off only after SPEAKING_HOLD_MS without speech. */
export function useSpeakingHold(rawSpeaking: boolean): boolean {
  const [prevRaw, setPrevRaw] = useState(rawSpeaking);
  const [isHolding, setIsHolding] = useState(false);
  // Derived during render: speech that just stopped is held, speech that started needs no hold.
  if (rawSpeaking !== prevRaw) {
    setPrevRaw(rawSpeaking);
    setIsHolding(!rawSpeaking);
  }

  useEffect(() => {
    if (!isHolding) return;
    const timer = window.setTimeout(() => setIsHolding(false), SPEAKING_HOLD_MS);
    return () => clearTimeout(timer);
  }, [isHolding]);

  return rawSpeaking || isHolding;
}
