import { syncGroupRingNames } from "../native/groupRingNames";
import { create } from "zustand";
import { listGroupDMs, type GroupDMEntry, type JoinedGroup } from "../api/groupDM";
import type { GroupTarget } from "../api/groupChat";
import { useMobileStore } from "./mobileStore";
import { endSends } from "./composerSendStore";
import { useUIStore } from "./uiStore";

export const groupTab = (g: GroupTarget) => "group:" + g.membership_id;
export const joined = (e: GroupDMEntry): e is JoinedGroup => "membership_id" in e;

export type GroupChange = "full" | "append" | "receipts";

// Both the inbox and each open history can accumulate events during a read.
export function mergeGroupChange(held: GroupChange | undefined, next: GroupChange): GroupChange {
  if (held === "full" || next === "full") return "full";
  return held === "append" ? held : next;
}

// A thread hint never changes unread counts. Legacy receipt events
// still need an index read because they can include our own reads.
type IndexChange = GroupChange | "thread";

type GroupDMState = {
  select: (group: GroupTarget) => void;
  changed: (id: string, change?: IndexChange) => void;
  supported: boolean;
  entries: GroupDMEntry[];
  synced: boolean;
  failed: boolean;
  ready: (supported: boolean) => void;
  invalidate: (openAfter?: string) => void;
  watch: (target: GroupTarget, refresh: (change: GroupChange) => void) => () => void;
};

function reconcile(entries: GroupDMEntry[]) {
  const active = new Map(entries.filter(joined).map((g) => [groupTab(g), g]));
  const ui = useUIStore.getState();
  for (const panel of Object.values(ui.panels)) {
    for (const tab of panel.tabs) {
      if (tab.type !== "group") continue;
      const group = active.get(tab.channelId);
      if (!group) ui.closeTab(panel.id, tab.id);
      else if (group.name !== tab.label) ui.updateTabLabel(tab.channelId, group.name);
    }
  }
  function isOver(key: string) {
    let draftKey: unknown;
    try { draftKey = JSON.parse(key); } catch { return false; }
    if (!Array.isArray(draftKey)) return false;
    const [, mode, id] = draftKey;
    return mode === "group" && !active.has(id);
  }
  const mobile = useMobileStore.getState();
  for (const key of Object.keys(mobile.drafts).filter(isOver)) mobile.updateDraft(key, (draft) => ({ ...draft, text: "", reply: null }));
  endSends(isOver);
}

export const useGroupDMStore = create<GroupDMState>((set, get) => {
  let current: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let dirty = new Map<string, IndexChange>();
  let scheduled = false;
  let pending: { id: string; panels: ReturnType<typeof useUIStore.getState>["panels"] } | undefined;
  const readers = new Map<string, (change: GroupChange) => void>();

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
    for (const e of get().entries) if (joined(e) && readers.has(groupTab(e))) dirty.set(e.id, "full");
    set({ failed: true });
    schedule(delay);
    delay = Math.min(delay * 2, 30000);
  }

  async function refresh() {
    scheduled = false;
    const changes = dirty;
    dirty = new Map();
    const { synced, failed, entries: heldEntries } = get();
    if (synced && !failed && changes.size && [...changes.values()].every((v) => v === "thread")) {
      for (const g of heldEntries) {
        if (joined(g) && changes.has(g.id)) readers.get(groupTab(g))?.("receipts");
      }
      return;
    }
    const request = new AbortController();
    current = request;
    const entries: GroupDMEntry[] = [];
    let after = "";
    try {
      do {
        timer = setTimeout(retry, 15000);
        const res = await listGroupDMs(after, request.signal);
        if (current !== request) return;
        clearTimeout(timer);
        if (!res.success || !Array.isArray(res.data?.items)) return retry();
        entries.push(...res.data.items);
        const next = res.data.next;
        if (next && next <= after) return retry();
        after = next ?? "";
      } while (after);
    } catch {
      if (current === request) retry();
      return;
    }
    current = undefined;
    delay = 1000;
    const open = pending;
    pending = undefined;
    const previous = new Map(get().entries.filter(joined).map((g) => [groupTab(g), g]));
    reconcile(entries);
    set({ entries, synced: true, failed: false });
    syncGroupRingNames(entries);
    if (open && useUIStore.getState().panels === open.panels) {
      const found = entries.find((e) => e.id === open.id);
      if (found && joined(found)) get().select(found);
    }
    for (const g of entries) {
      if (!joined(g)) continue;
      const held = previous.get(groupTab(g));
      const sameRevision = held?.revision === g.revision;
      const sameRange = sameRevision && held.last_message?.seq === g.last_message?.seq;
      const hint = changes.get(g.id);
      const change = hint === "thread" ? "receipts" : hint;
      if (change || !sameRange) {
        const incremental = sameRevision && (change === "append" || (change === "receipts" && sameRange));
        readers.get(groupTab(g))?.(incremental ? change : "full");
      }
    }
    if (dirty.size && !current) schedule(100);
  }

  return {
    supported: false, entries: [], synced: false, failed: false,
    select: (group) => {
      const entry = get().entries.find((e) => e.id === group.id);
      if (!entry || !joined(entry) || entry.membership_id !== group.membership_id) return;
      useUIStore.getState().openTab(groupTab(entry), "group", entry.name);
      useMobileStore.getState().closeAllDrawers();
    },
    watch: (group, refresh) => {
      const key = groupTab(group);
      readers.set(key, refresh);
      return () => { if (readers.get(key) === refresh) readers.delete(key); };
    },
    changed: (id, change = "full") => {
      if (!get().supported) return;
      const held = dirty.get(id);
      if (change === "thread") {
        if (held || !readers.size) return;
        dirty.set(id, change);
      } else {
        dirty.set(id, mergeGroupChange(held === "thread" ? undefined : held, change));
      }
      if (!current) schedule(100);
    },
    ready: (supported) => {
      dirty.clear();
      cancel();
      pending = undefined;
      delay = 1000;
      set({ supported, entries: [], synced: false, failed: false });
      if (supported) void refresh();
      else { reconcile([]); syncGroupRingNames([]); }
    },
    invalidate: (openAfter) => {
      if (!get().supported) return;
      if (openAfter) pending = { id: openAfter, panels: useUIStore.getState().panels };
      cancel();
      set({ entries: [], synced: false });
      schedule(75);
    },
  };
});
