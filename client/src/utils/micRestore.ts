/**
 * Sets the mic back to what the user wants after LiveKit's own reconnect, once the peer connection
 * has settled. What the user wants is read when it is applied, not when the reconnect happened: a
 * mute pressed in between must hold. A mic that does not come back is tried once more and then
 * shown to the user instead of only being logged.
 */

const SETTLE_MS = 1_000;

type Deps = {
  /** Whether the mic should be on now: mute, push-to-talk and server mute folded in. */
  wanted: () => boolean;
  setEnabled: (on: boolean) => Promise<unknown>;
  isEnabled: () => boolean;
  /** The mic should be on and still is not after the retry. */
  onGaveUp: () => void;
};

/** Starts the restore; returns a cancel for when the room or the component goes away first. */
export function restoreMicAfterReconnect(deps: Deps): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function apply(): Promise<boolean> {
    const want = deps.wanted();
    try {
      await deps.setEnabled(want);
    } catch (err) {
      console.error("[micRestore] Failed to restore mic after reconnect:", err);
    }
    return deps.isEnabled() === want;
  }

  timer = setTimeout(async () => {
    if (cancelled || (await apply()) || cancelled) return;
    timer = setTimeout(async () => {
      if (cancelled || (await apply()) || cancelled) return;
      if (deps.wanted()) deps.onGaveUp();
    }, SETTLE_MS);
  }, SETTLE_MS);

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}
