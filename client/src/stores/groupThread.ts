import { createStore } from "zustand/vanilla";
import { getGroupDM, type GroupDM } from "../api/groupDM";
import { groupHistory, sendGroupMessage, updateGroupMessage, type GroupTarget, type GroupHistory, type GroupAction } from "../api/groupChat";
import type { UploadOptions } from "../api/client";
import { randomId } from "../utils/randomId";
import type { OlderPageResult } from "./shared/messagePages";
import { joined, useGroupDMStore } from "./groupDMStore";

type Thread = {
  group?: GroupDM;
  history?: GroupHistory;
  failed: boolean;
  loadingMore: boolean;
};

// Each visible split pane owns its history. Hidden tabs start fresh when reopened.
export function groupThread(target: GroupTarget, owner: string) {
  const { id, membership_id } = target;
  const store = createStore<Thread>(() => ({ failed: false, loadingMore: false }));
  const index = useGroupDMStore.getState;
  const entry = () => index().entries.find((g) => joined(g) && g.id === id && g.membership_id === membership_id);
  const active = () => !!entry();
  let mounted = false;
  let current: AbortController | undefined;
  let dirty = false;
  let queuedPage: ((result: OlderPageResult | PromiseLike<OlderPageResult>) => void) | undefined;
  let last: { text: string; files: File[]; reply?: string; nonce: string } | undefined;

  async function load(older = false): Promise<OlderPageResult> {
    if (!mounted || !active()) return "skipped";
    if (current) {
      // A search jump can arrive during an ordinary refresh. "skipped" would
      // make the navigator report that a real message is missing.
      if (older && !store.getState().loadingMore && !queuedPage) {
        return new Promise<OlderPageResult>((resolve) => { queuedPage = resolve; });
      }
      if (!older) dirty = true;
      return "skipped";
    }
    const held = store.getState();
    if (older && !held.history?.more) return "skipped";
    const request = new AbortController();
    current = request;
    const valid = () => current === request && active();
    const timeout = setTimeout(() => request.abort(), 15000);
    if (older) store.setState({ loadingMore: true });
    try {
      let group = held.group;
      const latest = entry();
      if (!group || (latest && joined(latest) && latest.revision !== group.revision)) {
        const r = await getGroupDM(id, request.signal);
        if (!valid()) return "skipped";
        if (!r.success || !r.data) {
          if (r.httpStatus === 404 || r.httpStatus === 403) index().invalidate();
          return "failed";
        }
        if (!r.data.members.some((m) => m.user_id === owner && m.id === membership_id)) {
          index().invalidate();
          return "skipped";
        }
        group = r.data;
      }
      const floor = held.history?.messages[0]?.seq;
      let before = older ? floor : undefined;
      let history: GroupHistory | undefined;
      let overlap = false;
      // Edits and deletes can affect an older loaded page. Replace the visible
      // range together so a deleted row cannot survive a fresh last page.
      do {
        const r = await groupHistory(id, { before }, request.signal);
        if (!valid()) return "skipped";
        const page = r.data;
        if (!r.success || !page) {
          if (r.httpStatus === 403 || r.httpStatus === 404) index().invalidate();
          return "failed";
        }
        if (page.membership_id !== membership_id) {
          index().invalidate();
          return "skipped";
        }
        const next = page.messages[0]?.seq;
        if (page.more && (!next || (before && next >= before))) return "failed";
        overlap = !!history;
        history = { ...page, messages: [...page.messages, ...(history?.messages ?? (older ? held.history?.messages : undefined) ?? [])] };
        before = next;
      } while (!older && history.more && floor && before && before > floor);
      // A full page straddling the old boundary must not silently extend
      // the loaded range with every new message.
      if (overlap && floor) {
        const start = history.messages.findIndex((m) => m.seq >= floor);
        if (start > 0) history = { ...history, messages: history.messages.slice(start), more: true };
      }
      store.setState({ group, history, failed: false });
      return "loaded";
    } catch {
      return valid() ? "failed" : "skipped";
    } finally {
      clearTimeout(timeout);
      if (current === request) {
        current = undefined;
        if (older) store.setState({ loadingMore: false });
        else if (store.getState().history === held.history) store.setState({ failed: true });
        if (queuedPage) {
          const next = queuedPage;
          queuedPage = undefined;
          next(load(true));
        }
        if (!current && dirty) {
          dirty = false;
          void load();
        }
      }
    }
  }

  function mount() {
    mounted = true;
    const release = index().watch(target, () => void load());
    void load();
    return () => {
      mounted = false;
      release();
      queuedPage?.("skipped");
      queuedPage = undefined;
      current?.abort();
      current = undefined;
      dirty = false;
    };
  }

  async function send(text: string, files: File[] = [], reply?: string, upload?: UploadOptions) {
    if (!mounted || !active()) return false;
    if (!last || last.text !== text || last.reply !== reply || last.files.length !== files.length ||
        files.some((f, i) => f !== last?.files[i])) {
      last = { text, files, reply, nonce: randomId() };
    }
    const result = await sendGroupMessage(target, last.nonce, text, reply, files, upload);
    if (!result.success) {
      if (active() && [403, 404].includes(result.httpStatus ?? 0)) index().invalidate();
      return false;
    }
    last = undefined;
    if (active()) index().changed(id);
    return true;
  }

  async function modify(message: string, action: GroupAction) {
    if (!mounted || !active()) return false;
    const result = await updateGroupMessage(target, message, action);
    if (active() && (result.httpStatus === 403 || (action.kind === "receipt" && result.httpStatus === 404))) {
      index().invalidate();
    }
    if (result.success && active() && action.kind !== "receipt") index().changed(id);
    return result.success;
  }

  return { store, mount, send, modify, load };
}
