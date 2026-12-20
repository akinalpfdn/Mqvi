import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listGroupDMs } from "../api/groupDM";
import { useGroupDMStore } from "./groupDMStore";

vi.mock("../api/groupDM", () => ({ listGroupDMs: vi.fn() }));
const list = vi.mocked(listGroupDMs);
const state = useGroupDMStore.getState;
const member = { id: "a", name: "Ekip", membership_id: "m1", revision: 1 };
const invitation = { id: "b", name: "New", invitation_id: "invite", invited_by: "friend" };
const page = { success: true, data: { items: [member] } };

beforeEach(() => {
  vi.useFakeTimers();
  list.mockReset();
});

afterEach(() => {
  state().ready(false);
  vi.useRealTimers();
});

describe("group DM reconciliation", () => {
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
