import { create } from "zustand";
import { listGroupDMs, type GroupDMEntry } from "../api/groupDM";

type GroupDMState = {
  supported: boolean;
  entries: GroupDMEntry[];
  synced: boolean;
  ready: (supported: boolean) => void;
  invalidate: () => void;
};

// The server sends no roster data over WS. A fresh index also reconciles
// missed removals, rejected invitations and ownership changes on reconnect.
export const useGroupDMStore = create<GroupDMState>((set, get) => {
  let current: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;

  function cancel() {
    clearTimeout(timer);
    current?.abort();
    current = undefined;
  }

  function retry() {
    cancel();
    timer = setTimeout(refresh, delay);
    delay = Math.min(delay * 2, 30000);
  }

  async function refresh() {
    const request = new AbortController();
    current = request;
    const entries: GroupDMEntry[] = [];
    let after = "";
    try {
      do {
        // Bound even a page waiting for a shared access-token refresh.
        timer = setTimeout(retry, 15000);
        const res = await listGroupDMs(after, request.signal);
        if (current !== request) return;
        clearTimeout(timer);
        if (!res.success || !Array.isArray(res.data?.items)) {
          retry();
          return;
        }
        entries.push(...res.data.items);
        const next = res.data.next;
        if (next && next <= after) {
          retry();
          return;
        }
        after = next ?? "";
      } while (after);
      current = undefined;
      delay = 1000;
      set({ entries, synced: true });
    } catch {
      if (current === request) retry();
    }
  }

  return {
    supported: false,
    entries: [],
    synced: false,
    ready: (supported) => {
      cancel();
      delay = 1000;
      set({ supported, entries: [], synced: false });
      if (supported) void refresh();
    },
    invalidate: () => {
      if (!get().supported) return;
      cancel();
      // Discard older pages immediately. Coalesce simultaneous roster changes
      // before starting another full read.
      set({ entries: [], synced: false });
      timer = setTimeout(refresh, 75);
    },
  };
});
