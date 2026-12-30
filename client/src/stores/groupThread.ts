import { createStore } from "zustand/vanilla";
import { getGroupDM, type GroupDM } from "../api/groupDM";
import { groupHistory, sendGroupMessage, updateGroupMessage, type GroupTarget, type GroupHistory, type GroupAction } from "../api/groupChat";
import type { UploadOptions } from "../api/client";
import type { Sticker } from "../types";
import { randomId } from "../utils/randomId";
import { useStickerStore } from "./stickerStore";
import type { OlderPageResult } from "./shared/conversationSync";
import { onLinksRenewed } from "./shared/fileLinks";
import { joined, mergeGroupChange, useGroupDMStore, type GroupChange } from "./groupDMStore";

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
  let dirty: GroupChange | undefined;
  let queuedPage: ((result: OlderPageResult | PromiseLike<OlderPageResult>) => void) | undefined;
  let last: { text: string; files: File[]; reply?: string; sticker?: string; nonce: string } | undefined;

  async function load(older = false, change: GroupChange = "full"): Promise<OlderPageResult> {
    if (!mounted || !active()) return "skipped";
    if (current) {
      // A search jump can arrive during an ordinary refresh. "skipped" would
      // make the navigator report that a real message is missing.
      if (older && !store.getState().loadingMore && !queuedPage) {
        return new Promise<OlderPageResult>((resolve) => { queuedPage = resolve; });
      }
      if (!older) dirty = mergeGroupChange(dirty, change);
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
      const tail = held.history?.messages.at(-1)?.seq;
      const expected = latest && joined(latest) ? latest.last_message?.seq : undefined;
      let after = change !== "full" && !held.failed && group === held.group && tail && expected &&
        (change === "append" ? expected >= tail : expected === tail) ? tail : undefined;
      const added: GroupHistory["messages"] = [];
      let before = older ? floor : undefined;
      let history: GroupHistory | undefined;
      let overlap = false;
      // Edits and deletes can affect an older loaded page. Replace the visible
      // range together so a deleted row cannot survive a fresh last page.
      for (;;) {
        const r = await groupHistory(id, after ? { after } : { before }, request.signal);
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
        if (after && held.history && expected) {
          // Publish the entire suffix together. A gap can be a concurrent
          // deletion. Re-read the visible range rather than guessing.
          const cursor = after;
          const end = page.messages.at(-1)?.seq ?? cursor;
          if ((change === "receipts" && page.messages.length) ||
              page.messages.some((m, i) => m.seq !== cursor + i + 1) ||
              (page.more ? end === cursor : end < expected)) {
            after = undefined;
            continue;
          }
          added.push(...page.messages);
          if (page.more) {
            after = end;
            continue;
          }
          const messages = held.history.messages;
          store.setState({ history: { ...held.history, receipts: page.receipts,
            messages: added.length ? [...messages, ...added] : messages } });
          return "loaded";
        }
        const next = page.messages[0]?.seq;
        if (page.more && (!next || (before && next >= before))) return "failed";
        overlap = !!history;
        history = { ...page, messages: [...page.messages, ...(history?.messages ?? (older ? held.history?.messages : undefined) ?? [])] };
        before = next;
        if (older || !history.more || !floor || !before || before <= floor) break;
      }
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
          const pending = dirty;
          dirty = undefined;
          void load(false, pending);
        }
      }
    }
  }

  function mount() {
    mounted = true;
    const release = index().watch(target, (change) => void load(false, change));
    const releaseLinks = onLinksRenewed((concerns, wait) => {
      if (store.getState().history?.messages.some(concerns)) setTimeout(() => void load(), wait);
    });
    void load();
    return () => {
      mounted = false;
      release();
      releaseLinks();
      queuedPage?.("skipped");
      queuedPage = undefined;
      current?.abort();
      current = undefined;
      dirty = undefined;
    };
  }

  /** The server's answer; nothing when the user is no longer in the group. What was on its way goes out also after the thread is closed. */
  async function post(text: string, files: File[], reply?: string, upload?: UploadOptions, sticker?: string) {
    if (!active()) return undefined;
    // The same send again keeps its nonce: the answer to the first may only have been lost.
    if (!last || last.text !== text || last.reply !== reply || last.sticker !== sticker ||
        last.files.length !== files.length || files.some((f, i) => f !== last?.files[i])) {
      last = { text, files, reply, sticker, nonce: randomId() };
    }
    const result = await sendGroupMessage(target, last.nonce, text, reply, files, upload, sticker);
    if (!result.success) {
      if (active() && [403, 404].includes(result.httpStatus ?? 0)) index().invalidate();
      return result;
    }
    last = undefined;
    if (active()) index().changed(id, "append");
    return result;
  }

  async function send(text: string, files: File[] = [], reply?: string, upload?: UploadOptions) {
    return !!(await post(text, files, reply, upload))?.success;
  }

  async function sendSticker(sticker: Sticker, reply?: string) {
    const result = await post("", [], reply, undefined, sticker.id);
    if (result?.success) useStickerStore.getState().used(sticker.id);
    return result;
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

  return { store, mount, send, sendSticker, modify, load };
}
