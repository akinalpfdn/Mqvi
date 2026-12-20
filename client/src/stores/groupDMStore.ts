import { create } from "zustand";
import { listGroupDMs, type GroupDMEntry } from "../api/groupDM";
import { groupHistory, type GroupHistory, type GroupTarget } from "../api/groupChat";

type GroupDMState = {
  selected?: GroupTarget;
  history?: GroupHistory;
  historyFailed: boolean;
  select: (group?: GroupTarget) => void;
  changed: (id: string) => void;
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
  let dirty = new Set<string>();
  let scheduled = false;
  let page: AbortController | undefined;
  let pageDirty = false;

  function clearPage() {
    page?.abort();
    page = undefined;
    pageDirty = false;
  }

  async function loadPage(group: GroupTarget) {
    if (page) {
      pageDirty = true;
      return;
    }
    const request = new AbortController();
    page = request;
    const timeout = setTimeout(() => {
      if (page !== request) return;
      clearPage();
      set({ history: undefined, historyFailed: true });
    }, 15000);
    try {
      const response = await groupHistory(group.id, {}, request.signal);
      if (page !== request) return;
      if (response.success && response.data?.membership_id === group.membership_id) {
        set({ history: response.data, historyFailed: false });
      } else {
        set({ history: undefined, historyFailed: true });
      }
    } catch {
      if (page === request) set({ history: undefined, historyFailed: true });
    } finally {
      clearTimeout(timeout);
      if (page === request) {
        page = undefined;
        if (pageDirty) {
          pageDirty = false;
          void loadPage(group);
        }
      }
    }
  }

  function schedule(ms: number) {
    if (scheduled) return;
    scheduled = true;
    timer = setTimeout(refresh, ms);
  }

  function cancel() {
    clearTimeout(timer);
    scheduled = false;
    current?.abort();
    current = undefined;
  }

  function retry() {
    cancel();
    const selected = get().selected;
    if (selected) dirty.add(selected.id);
    schedule(delay);
    delay = Math.min(delay * 2, 30000);
  }

  async function refresh() {
    scheduled = false;
    const changes = dirty;
    dirty = new Set();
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
      const selected = get().selected;
      if (selected && !entries.some((e) => e.id === selected.id && "membership_id" in e && e.membership_id === selected.membership_id)) {
        get().select();
      }
      set({ entries, synced: true });
      if (selected && get().selected === selected && (changes.has(selected.id) || !get().history)) {
        void loadPage(selected);
      }
      if (dirty.size && !current) schedule(100);
    } catch {
      if (current === request) retry();
    }
  }

  return {
    supported: false,
    entries: [],
    synced: false,
    historyFailed: false,
    select: (group) => {
      clearPage();
      const valid = group && get().entries.some((e) => e.id === group.id && "membership_id" in e && e.membership_id === group.membership_id);
      set({ selected: valid ? group : undefined, history: undefined, historyFailed: false });
      if (valid) void loadPage(group);
    },
    changed: (id) => {
      if (!get().supported) return;
      // Do not cancel an in-flight index on every message or receipt. A
      // continuous stream must still allow intermediate pages to complete.
      dirty.add(id);
      if (!current) schedule(100);
    },
    ready: (supported) => {
      clearPage();
      dirty.clear();
      cancel();
      delay = 1000;
      set({ supported, entries: [], synced: false, history: undefined, historyFailed: false,
        selected: supported ? get().selected : undefined });
      if (supported) void refresh();
    },
    invalidate: () => {
      if (!get().supported) return;
      cancel();
      // Discard older pages immediately. Coalesce simultaneous roster changes
      // before starting another full read.
      clearPage();
      set({ entries: [], history: undefined, synced: false });
      schedule(75);
    },
  };
});
