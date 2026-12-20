import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUIStore } from "./uiStore";
import { groupThread } from "./groupThread";
import { getGroupDM, listGroupDMs } from "../api/groupDM";
import { groupHistory, type GroupHistory } from "../api/groupChat";
import { useGroupDMStore } from "./groupDMStore";

vi.mock("../api/groupChat", () => ({ groupHistory: vi.fn() }));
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
