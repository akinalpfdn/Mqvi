import { useDMStore } from "../stores/dmStore";
import { useMessageStore } from "../stores/messageStore";
import { channelSync } from "../stores/channelSync";
import { forEachOpenConversation } from "../stores/shared/openConversations";
import { beginDMRefresh } from "../stores/dmSync";
import { APP_RESUME_EVENT } from "../utils/nativePlugins";
import { recoveryRetry } from "../utils/recoveryRetry";

const minimumAbsenceMs = 1000;
const batchMs = 16;
// How long a resume leaves recovery to the reconnect it triggers. A healthy one is ready well
// within this; a slow one must not hold back messages that plain HTTP can already deliver.
const reconnectGraceMs = 2000;

type InboxWatch = {
  current: () => boolean;
  isSocketOpen: () => boolean;
  /** A tapped notification is waiting for a list that holds its conversation. */
  waiting: () => boolean;
  exhausted: () => void;
};

// An OPEN socket can survive a background gap without replaying missing events.
// Keep this listener independent of push permissions and the selected screen.
export function watchDMInbox({ current, isSocketOpen, waiting, exhausted }: InboxWatch) {
  let wake: ReturnType<typeof setTimeout> | undefined;
  let awaitingSocket = false;
  let tapped = false;
  let stopRefresh: (() => void) | undefined;
  let lastTap = -Infinity;
  let lastResume = -Infinity;

  function refresh(preparedSync?: number) {
    if (!current()) return;
    const retry = recoveryRetry();
    // A normal list read may supersede ours. Follow the winning request
    // through backoff instead of tying recovery to a single promise.
    const unsubscribe = useDMStore.subscribe((state, previous) => {
      if (!previous.isLoading || state.isLoading) return;
      if (!current() || !state.listFailed || !state.listRetryable) return stop();
      if (!retry.schedule(() => {
        const dm = useDMStore.getState();
        if (current() && !dm.isLoading && dm.listFailed && dm.listRetryable) void dm.fetchChannels();
      })) {
        stop();
        exhausted();
      }
    });
    function stop() {
      retry.cancel();
      unsubscribe();
      stopRefresh = undefined;
    }
    stopRefresh = stop;
    void useDMStore.getState().fetchChannels("resume", preparedSync);
    // Asks nothing for a channel a ready socket has brought up to date meanwhile.
    void forEachOpenConversation(async ({ type, channelId, serverId }) => {
      if (type === "text") await useMessageStore.getState().fetchMessages(channelId, serverId);
    });
  }

  // Tap and foreground can arrive in either order. A socket ready in the
  // same frame already refreshes the inbox and all open conversations.
  function request(tap: boolean) {
    if (!current()) return;
    if (wake !== undefined && !awaitingSocket) {
      tapped ||= tap;
      return;
    }
    // A tap ends the wait for the socket. A second resume starts over: a ready
    // from before the app went away again says nothing about this return.
    clearTimeout(wake);
    awaitingSocket = false;
    tapped = tap;
    stopRefresh?.();
    const since = performance.now() - batchMs;
    const prepared = useDMStore.getState()._socketReadyAt < since ? beginDMRefresh() : undefined;
    if (prepared !== undefined) channelSync.interrupted();
    function settle() {
      wake = undefined;
      const waited = awaitingSocket;
      awaitingSocket = false;
      const state = useDMStore.getState();
      if (state._socketReadyAt >= since && !(waiting() && !state.isLoading)) return;
      // This resume also reconnects a closed socket, and its ready reads the
      // same list and pages. Reading them here first would fetch them twice.
      if (!waited && !tapped && !isSocketOpen()) {
        awaitingSocket = true;
        wake = setTimeout(settle, reconnectGraceMs);
        return;
      }
      refresh(prepared);
    }
    wake = setTimeout(settle, batchMs);
  }
  function resume(event: Event) {
    const detail = (event as CustomEvent<{ inactiveMs?: number; resumedAt?: number }>).detail;
    const elapsed = detail?.inactiveMs;
    if (elapsed !== undefined && elapsed >= 0 && elapsed < minimumAbsenceMs) return;
    // Token renewal can delay dispatch until well after the notification tap.
    if (detail?.resumedAt !== undefined && detail.resumedAt <= lastTap) return;
    lastResume = performance.now();
    request(false);
  }
  window.addEventListener(APP_RESUME_EVENT, resume);
  return {
    request() {
      lastTap = performance.now();
      // A native action can follow the foreground event by several frames.
      // Join that wake's pending list for a known target. A first message
      // may need a fresher list than the one started before its notification.
      if (!waiting() && stopRefresh && lastTap - lastResume < minimumAbsenceMs && useDMStore.getState().isLoading) return;
      request(true);
    },
    queued: () => wake !== undefined,
    dispose() {
      window.removeEventListener(APP_RESUME_EVENT, resume);
      clearTimeout(wake);
      stopRefresh?.();
    },
  };
}
