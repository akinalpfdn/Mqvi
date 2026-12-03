/**
 * When a watched share's track or `{id}_ss` participant goes away, the viewer keeps watching while
 * the streamer's presence still says the share is on: a quality restart republishes within seconds,
 * and the new track is subscribed because the watch is still there. A real stop turns presence off,
 * which drops the watch at once (voiceEventHandlers). The grace only bounds a presence that never
 * comes, so a share that is gone does not hold the grid in its watching layout.
 */

export const SHARE_REPUBLISH_GRACE_MS = 15_000;

export function createShareWatchGrace(deps: {
  /** The streamer's presence still says they are sharing. */
  isStillSharing: (userId: string) => boolean;
  dropWatch: (userId: string) => void;
  graceMs?: number;
}) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  function cancel(userId: string): void {
    const timer = pending.get(userId);
    if (timer === undefined) return;
    clearTimeout(timer);
    pending.delete(userId);
  }

  return {
    /** The share's track or helper went away. */
    shareGone(userId: string): void {
      cancel(userId);
      if (!deps.isStillSharing(userId)) {
        deps.dropWatch(userId);
        return;
      }
      pending.set(
        userId,
        setTimeout(() => {
          pending.delete(userId);
          deps.dropWatch(userId);
        }, deps.graceMs ?? SHARE_REPUBLISH_GRACE_MS)
      );
    },
    /** A share track from this user was published again. */
    shareBack: cancel,
    dispose(): void {
      pending.forEach((timer) => clearTimeout(timer));
      pending.clear();
    },
  };
}
