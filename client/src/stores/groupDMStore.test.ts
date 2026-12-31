import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUIStore } from "./uiStore";
import { groupThread } from "./groupThread";
import { getGroupDM, listGroupDMs } from "../api/groupDM";
import { groupHistory, sendGroupMessage, updateGroupMessage, type GroupHistory } from "../api/groupChat";
import { useGroupDMStore } from "./groupDMStore";
import { stickerPutBack } from "./shared/fileLinks";

vi.mock("../api/groupChat", () => ({ groupHistory: vi.fn(), sendGroupMessage: vi.fn(), updateGroupMessage: vi.fn() }));
const history = vi.mocked(groupHistory);
vi.mock("../api/groupDM", () => ({ listGroupDMs: vi.fn(), getGroupDM: vi.fn() }));
const list = vi.mocked(listGroupDMs);
const state = useGroupDMStore.getState;
const member = { id: "a", name: "Ekip", membership_id: "m1", revision: 1 };
const invitation = { id: "b", name: "New", invitation_id: "invite", invited_by: "friend" };
const page = { success: true, data: { items: [member] } };

beforeEach(() => {
  vi.useFakeTimers();
  list.mockReset();
  history.mockReset();
  vi.mocked(getGroupDM).mockResolvedValue({ success: true, data: { id: "a", name: "Ekip", revision: 1, description: "", owner_id: "u", created_at: "", avatar_url: null,
    members: [{ user_id: "u", id: "m1", username: "user", avatar_url: null, display_name: null, is_admin: false, joined_at: "" }] } });
});

afterEach(() => {
  state().ready(false);
  vi.useRealTimers();
});

describe("group DM reconciliation", () => {
  const target = { id: member.id, membership_id: member.membership_id };
  const snapshot: GroupHistory = { membership_id: "m1", messages: [], receipts: [], more: false };

  it("ignores peer receipts without an open chat but syncs the reader's own devices", async () => {
    list.mockResolvedValue(page);
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    state().changed(member.id, "thread");
    await vi.advanceTimersByTimeAsync(100);
    expect(list).toHaveBeenCalledTimes(1);
    const refresh = vi.fn();
    const stop = state().watch(target, refresh);
    state().changed(member.id, "receipts");
    state().changed(member.id, "thread");
    await vi.advanceTimersByTimeAsync(100);
    expect(list).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledWith("receipts");
    state().changed(member.id, "thread");
    stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("reads an open thread again when a sticker in it was put back, and only then", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const message = { seq: 1, content: "Sticker", kind: "message" as const, user_id: "u", group_id: "a", id: "1", created_at: "", pinned: false,
      author: { username: "user", display_name: null, avatar_url: null }, attachments: [], reactions: [],
      sticker: { id: "x", file_url: "", width: 1, height: 1, animated: false, removed: true } };
    list.mockResolvedValue({ success: true, data: { items: [{ ...member, last_message: { ...message, sticker: true } }] } });
    history.mockResolvedValue({ success: true, data: { ...snapshot, messages: [message] } });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const unmount = groupThread(target, "u").mount();
    await vi.advanceTimersByTimeAsync(0);
    history.mockClear();
    stickerPutBack("other");
    await vi.advanceTimersByTimeAsync(10);
    expect(history).not.toHaveBeenCalled();
    stickerPutBack("x");
    await vi.advanceTimersByTimeAsync(10);
    expect(history).toHaveBeenCalledTimes(1);
    unmount();
    stickerPutBack("x");
    await vi.advanceTimersByTimeAsync(10);
    expect(history).toHaveBeenCalledTimes(1);
    vi.mocked(Math.random).mockRestore();
  });

  it("refreshes a burst of receipts once without reloading 1,000 messages, but keeps edits", async () => {
    const messages = Array.from({ length: 1000 }, (_, i) => ({
      seq: i + 1, content: "text", kind: "message" as const, user_id: "u", group_id: "a",
      author: { username: "user", display_name: null, avatar_url: null }, id: String(i + 1), created_at: "",
      pinned: false, attachments: [], reactions: [],
    }));
    list.mockResolvedValue({ success: true, data: { items: [{ ...member, last_message: messages[999] }] } });
    let read = 0;
    history.mockImplementation(async (_, filter) => {
      const end = filter?.after ? Math.min(messages.length, filter.after + 50) : (filter?.before ?? messages.length + 1) - 1;
      const start = filter?.after ?? Math.max(0, end - 50);
      return { success: true, data: {
        ...snapshot, messages: messages.slice(start, end), more: filter?.after ? end < messages.length : start > 0,
        receipts: [{ user_id: "other", start_seq: 0, read_seq: read, delivered_seq: read }],
      } };
    });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 1; i < 20; i++) await thread.load(true);
      const held = thread.store.getState().history?.messages;
      expect(held).toHaveLength(1000);
      history.mockClear();
      read = 1000;
      for (let i = 0; i < 62; i++) state().changed(member.id, "thread");
      await vi.advanceTimersByTimeAsync(100);
      expect(thread.store.getState().history?.receipts[0].read_seq).toBe(read);
      expect(history).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
      expect(thread.store.getState().history?.messages).toBe(held);
      const append = (count: number) => {
        for (let i = 0; i < count; i++) {
          const seq = messages.length + 1;
          messages.push({ ...messages[0], seq, id: String(seq) });
        }
        list.mockResolvedValue({ success: true, data: { items: [{ ...member, last_message: messages.at(-1) }] } });
        state().changed(member.id, "append");
      };
      history.mockClear();
      append(1);
      state().changed(member.id, "receipts");
      await vi.advanceTimersByTimeAsync(100);
      expect(history.mock.calls.map((call) => call[1])).toEqual([{ after: 1000 }]);
      expect(thread.store.getState().history?.messages.at(-1)?.seq).toBe(1001);
      history.mockClear();
      append(51);
      await vi.advanceTimersByTimeAsync(100);
      expect(history.mock.calls.map((call) => call[1])).toEqual([{ after: 1001 }, { after: 1051 }]);
      expect(thread.store.getState().history?.messages).toHaveLength(1052);
      expect(thread.store.getState().history?.more).toBe(false);
      messages[0] = { ...messages[0], content: "edited" };
      append(1);
      state().changed(member.id);
      state().changed(member.id, "receipts");
      await vi.advanceTimersByTimeAsync(100);
      expect(thread.store.getState().history?.messages[0].content).toBe("edited");
    } finally {
      unmount();
    }
  });

  it("sends what was on its way when the thread was closed, but nothing to a group the user is no longer in", async () => {
    list.mockResolvedValueOnce(page).mockResolvedValueOnce({ success: true, data: { items: [] } });
    history.mockResolvedValue({ success: true, data: snapshot });
    const post = vi.mocked(sendGroupMessage).mockReset().mockResolvedValue({ success: true });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    thread.mount()();
    expect(await thread.send("late")).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    state().invalidate();
    await vi.advanceTimersByTimeAsync(80);
    expect(await thread.send("later")).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("does not take a list that is being read again for being out of the group", async () => {
    list.mockResolvedValue(page);
    history.mockResolvedValue({ success: true, data: snapshot });
    const post = vi.mocked(sendGroupMessage).mockReset().mockResolvedValue({ success: true });
    const change = vi.mocked(updateGroupMessage).mockReset().mockResolvedValue({ success: true });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    try {
      state().invalidate();
      expect(await thread.send("hi")).toBe(true);
      expect(await thread.modify("m", { kind: "delete" })).toBe(true);
      state().ready(false);
      expect(await thread.send("no groups here")).toBe(false);
      expect([post, change].map((call) => call.mock.calls.length)).toEqual([1, 1]);
    } finally {
      unmount();
    }
  });

  it("sends under the number the message has, and gives one to each that has none", async () => {
    list.mockResolvedValue(page);
    history.mockResolvedValue({ success: true, data: snapshot });
    const post = vi.mocked(sendGroupMessage).mockReset().mockResolvedValue({ success: false, httpStatus: 0 });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    const sticker = (id: string) => ({ id, file_url: "/f", width: 1, height: 1, animated: false });
    try {
      await vi.advanceTimersByTimeAsync(0);
      await thread.sendSticker(sticker("a"), undefined, "n1");
      await thread.send("text", [], undefined, undefined, "n2");
      await thread.sendSticker(sticker("a"));
      await thread.sendSticker(sticker("a"));
      expect(post.mock.calls.map((call) => call[6])).toEqual(["a", undefined, "a", "a"]);
      const nonces = post.mock.calls.map((call) => call[1]);
      expect(nonces.slice(0, 2)).toEqual(["n1", "n2"]);
      expect(new Set(nonces).size).toBe(4);
    } finally {
      unmount();
    }
  });

  it("never publishes a partial catch-up, and falls back on a sequence gap", async () => {
    const message = (seq: number) => ({ seq, id: String(seq), content: "message", kind: "message" as const,
      user_id: "u", group_id: "a", created_at: "", pinned: false, attachments: [], reactions: [],
      author: { username: "user", display_name: null, avatar_url: null } });
    const inbox = (seq: number) => list.mockResolvedValue({ success: true,
      data: { items: [{ ...member, last_message: message(seq) }] } });
    const range = (seqs: number[], more = false) => ({ success: true, data: {
      ...snapshot, messages: seqs.map(message), more,
    } });
    inbox(1);
    history.mockResolvedValueOnce(range([1]));
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    try {
      await vi.advanceTimersByTimeAsync(0);
      inbox(3);
      history.mockResolvedValueOnce(range([2], true)).mockResolvedValueOnce({ success: false, httpStatus: 503 });
      state().changed("a", "append");
      await vi.advanceTimersByTimeAsync(100);
      expect(thread.store.getState().failed).toBe(true);
      expect(thread.store.getState().history?.messages.map((m) => m.seq)).toEqual([1]);
      history.mockResolvedValueOnce(range([1, 2, 3]));
      state().changed("a", "append");
      await vi.advanceTimersByTimeAsync(100);
      expect(history.mock.calls.at(-1)?.[1]).toEqual({ before: undefined });
      inbox(5);
      history.mockResolvedValueOnce(range([5])).mockResolvedValueOnce(range([1, 3, 5]));
      state().changed("a", "append");
      await vi.advanceTimersByTimeAsync(100);
      expect(thread.store.getState().history?.messages.map((m) => m.seq)).toEqual([1, 3, 5]);
    } finally {
      unmount();
    }
  });

  it("drops delayed history if the same account leaves and rejoins", async () => {
    let finish!: (result: { success: true; data: GroupHistory }) => void;
    history.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    list.mockResolvedValueOnce(page).mockResolvedValueOnce({
      success: true, data: { items: [{ ...member, membership_id: "m2" }] },
    });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    state().select(target);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    await vi.advanceTimersByTimeAsync(0);
    state().invalidate();
    unmount();
    await vi.advanceTimersByTimeAsync(80);
    finish({ success: true, data: snapshot });
    await vi.advanceTimersByTimeAsync(0);
    expect(thread.store.getState().history).toBeUndefined();
    expect(Object.values(useUIStore.getState().panels).flatMap((p) => p.tabs).some((t) => t.type === "group")).toBe(false);
    expect(history.mock.calls[0][2]?.aborted).toBe(true);
  });

  it("refreshes the full range if a message arrives during a receipt check", async () => {
    const first = { seq: 1, content: "first", kind: "message" as const, user_id: "u", group_id: "a",
      author: { username: "user", display_name: null, avatar_url: null }, id: "1", created_at: "",
      pinned: false, attachments: [], reactions: [] };
    const second = { ...first, id: "2", seq: 2, content: "new" };
    list.mockResolvedValue({ success: true, data: { items: [{ ...member, last_message: first }] } });
    history.mockResolvedValueOnce({ success: true, data: { ...snapshot, messages: [first] } })
      .mockResolvedValueOnce({ success: true, data: { ...snapshot, messages: [second] } })
      .mockResolvedValueOnce({ success: true, data: { ...snapshot, messages: [first, second] } });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    try {
      await vi.advanceTimersByTimeAsync(0);
      state().changed(member.id, "receipts");
      await vi.advanceTimersByTimeAsync(100);
      expect(history.mock.calls[1][1]).toEqual({ after: 1 });
      expect(thread.store.getState().history?.messages).toEqual([first, second]);
    } finally {
      unmount();
    }
  });

  it("preserves older navigation during a refresh and removes deleted rows on the next sync", async () => {
    const pageAt = (seq: number, more: boolean) => ({ success: true, data: {
      ...snapshot, more, messages: [{ seq, content: "text", kind: "message" as const, user_id: "u", group_id: "a",
        author: { username: "user", display_name: null, avatar_url: null }, id: String(seq), created_at: "",
        pinned: false, attachments: [], reactions: [] }],
    } });
    list.mockResolvedValue(page);
    history.mockResolvedValueOnce(pageAt(3, true)).mockResolvedValueOnce(pageAt(3, true))
      .mockResolvedValueOnce(pageAt(2, true)).mockResolvedValueOnce(pageAt(4, true))
      .mockResolvedValueOnce(pageAt(3, true)).mockResolvedValueOnce(pageAt(1, false));
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    await vi.advanceTimersByTimeAsync(0);
    const refresh = thread.load();
    const jump = thread.load(true);
    await refresh;
    expect(await jump).toBe("loaded");
    const loaded = () => thread.store.getState().history?.messages.map((m) => m.seq);
    expect(loaded()).toEqual([2, 3]);
    expect(history.mock.calls[2][1]).toEqual({ before: 3 });
    await thread.load();
    expect(loaded()).toEqual([3, 4]);
    expect(thread.store.getState().history?.more).toBe(true);
    unmount();
  });

  it("coalesces receipts and retries a failed index before refreshing the active chat", async () => {
    list.mockResolvedValueOnce(page).mockResolvedValueOnce({ success: false, httpStatus: 503 }).mockResolvedValue(page);
    history.mockResolvedValue({ success: true, data: snapshot });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    state().select(target);
    const thread = groupThread(target, "u");
    const unmount = thread.mount();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 32; i++) state().changed(member.id);
    await vi.advanceTimersByTimeAsync(100);
    expect(thread.store.getState().history).toEqual(snapshot);
    expect(list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(history).toHaveBeenCalledTimes(2);
    state().ready(false);
    unmount();
    expect(state().entries).toEqual([]);
  });

  it("does not query old servers or retain groups after a capability change", async () => {
    list.mockResolvedValue(page);
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(state().entries).toEqual([member]);
    state().ready(false);
    state().invalidate();
    await vi.advanceTimersByTimeAsync(1000);
    expect(state().entries).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("does not publish a partial list or let a removed membership return from a late page", async () => {
    let resolve!: (value: typeof page) => void;
    list.mockResolvedValueOnce({ success: true, data: { items: [member], next: "a" } })
      .mockReturnValueOnce(new Promise((done) => { resolve = done; }))
      .mockResolvedValueOnce({ success: true, data: { items: [invitation] } });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(list.mock.calls[1][0]).toBe("a");
    expect(state().entries).toEqual([]);
    state().invalidate();
    state().invalidate();
    await vi.advanceTimersByTimeAsync(100);
    resolve(page);
    await vi.advanceTimersByTimeAsync(0);
    expect(state().entries).toEqual([invitation]);
    expect(state().synced).toBe(true);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("recovers from a stalled request and stops retrying on sign-out", async () => {
    list.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(page)
      .mockResolvedValueOnce({ success: false, httpStatus: 503 });
    state().ready(true);
    await vi.advanceTimersByTimeAsync(16000);
    expect(list.mock.calls[0][1].aborted).toBe(true);
    expect(state().entries).toEqual([member]);
    state().invalidate();
    await vi.advanceTimersByTimeAsync(100);
    state().ready(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(state().entries).toEqual([]);
    expect(list).toHaveBeenCalledTimes(3);
  });
});
