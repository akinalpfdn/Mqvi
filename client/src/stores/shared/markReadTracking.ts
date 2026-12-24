/**
 * Mark-read bookkeeping that has to outlive a store instance: which watermark we have already
 * asked the server for, which one it has confirmed, and the coalescing timer.
 *
 * It lives here, with no imports, so authStore can clear it on logout without an import cycle —
 * and it MUST be cleared. The SPA does not reload between logout and login, so without this a
 * second user on the same desktop inherits the first user's dedupe state: they open a shared
 * conversation whose newest message is the one the first user already marked read, the guard
 * returns early, and their badge never clears while their phone keeps buzzing for the chat on
 * their screen.
 */

export type MarkReadTracker = {
  timers: Record<string, ReturnType<typeof setTimeout>>;
  /** The newest watermark we have asked the server for — in flight or confirmed. */
  asked: Record<string, string>;
  /** The newest watermark the server has confirmed. */
  sent: Record<string, string>;
};

function newTracker(): MarkReadTracker {
  return { timers: {}, asked: {}, sent: {} };
}

/**
 * Takes in the server's answer to a mark. Answers can arrive out of order: only the one about the newest mark counts,
 * or an older one hides that the newest was confirmed, or drops it while it still waits to be sent.
 * No messageId: the conversation was marked read as a whole.
 */
export function settleMarkRead(
  tracker: MarkReadTracker,
  conversationId: string,
  messageId: string | undefined,
  confirmed: boolean
): void {
  if (messageId && tracker.asked[conversationId] !== messageId) return;
  if (confirmed) {
    if (messageId) tracker.sent[conversationId] = messageId;
    return;
  }
  // Forget that we asked, or the dedupe guard blocks every retry and the server goes on counting the conversation
  // unread with nothing left to correct it.
  delete tracker.asked[conversationId];
  delete tracker.sent[conversationId];
}

export const dmMarkRead = newTracker();
export const channelMarkRead = newTracker();

/** serverId → a count of its unread messages that is due; see readStateStore.recountUnread. */
export const recountTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clear(t: MarkReadTracker): void {
  for (const k of Object.keys(t.timers)) {
    clearTimeout(t.timers[k]);
    delete t.timers[k];
  }
  for (const k of Object.keys(t.asked)) delete t.asked[k];
  for (const k of Object.keys(t.sent)) delete t.sent[k];
}

/** Called on logout, and by tests. */
export function resetMarkReadTracking(): void {
  clear(dmMarkRead);
  clear(channelMarkRead);
  for (const timer of recountTimers.values()) clearTimeout(timer);
  recountTimers.clear();
}
