/** How long a call may take to end after its share did, before the share counts as ended on its own. */
export const CALL_END_GRACE_MS = 3_000;

/**
 * Runs only for a share the call outlived. A call that ends closes its room, and the share can be gone
 * before the end reaches this app: that is the call ending, not the share failing.
 */
export function ifCallOutlives(callId: string, currentCallId: () => string | null, run: () => void): void {
  setTimeout(() => {
    if (currentCallId() === callId) run();
  }, CALL_END_GRACE_MS);
}
