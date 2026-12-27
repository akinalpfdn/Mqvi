/**
 * The double tick: the recipient's app reports how far it received a DM, and the sender marks
 * its own messages up to there — including one whose send is confirmed after the report.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DMChannelWithUser, DMMessage, User } from "../types";

const dmApi = vi.hoisted(() => ({
  markDMDelivered: vi.fn(async () => ({ success: true })),
  markDMsDeliveredLatest: vi.fn<(ids: string[]) => Promise<{ success: boolean }>>(async () => ({ success: true })),
  listDMChannels: vi.fn(),
  getDMMessages: vi.fn(),
}));
vi.mock("../api/dm", () => dmApi);
vi.mock("../crypto/dmEncryption", () => ({ decryptDMMessages: vi.fn(async (m: unknown[]) => m) }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

const { useUIStore } = await import("./uiStore");
const { useDMStore } = await import("./dmStore");
const { dmSync } = await import("./dmSync");
const { conversationsInterrupted, readOpenConversations } = await import("./shared/openConversations");
const { useAuthStore } = await import("./authStore");
const { reportDMDelivered, resetDMDeliveryReports, REPORT_DELAY_MS } = await import("./shared/dmDeliveryReports");
const { deliveryState } = await import("../utils/deliveryState");

const at = (s: number) => new Date(Date.UTC(2026, 9, 22, 10, 0, s)).toISOString();
const dm = (id: string, user: string, s: number) => ({ id, dm_channel_id: "d1", user_id: user, created_at: at(s) }) as DMMessage;
const delivered = () => Object.fromEntries((useDMStore.getState().messagesByChannel["d1"] ?? []).map((m) => [m.id, !!m.delivered]));
const settle = () => new Promise((r) => setTimeout(r, REPORT_DELAY_MS + 50));

/** What a return to the app does, without the batching around it. */
function resumeApp() {
  conversationsInterrupted();
  void readOpenConversations();
  return useDMStore.getState().fetchChannels();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDMDeliveryReports();
  useAuthStore.setState({ user: { id: "me" } as User });
  useDMStore.setState({ messagesByChannel: {}, deliveredMarks: {}, readMarks: {}, channels: [] });
});

describe("sender: applying dm_delivered", () => {
  it("should mark own messages up to the reported one, and nobody else's", () => {
    useDMStore.setState({ messagesByChannel: { d1: [dm("a", "me", 1), dm("b", "them", 2), dm("c", "me", 3), dm("d", "me", 4)] } });

    useDMStore.getState().handleDMDelivered({ dm_channel_id: "d1", message_id: "c", created_at: at(3) });

    expect(delivered()).toEqual({ a: true, b: false, c: true, d: false });
  });

  it("should judge a mark it does not hold by time, leaving its own second undecided", () => {
    useDMStore.setState({ messagesByChannel: { d1: [dm("a", "me", 1), dm("b", "me", 5)] } });

    useDMStore.getState().handleDMDelivered({ dm_channel_id: "d1", message_id: "elsewhere", created_at: at(5) });

    expect(delivered()).toEqual({ a: true, b: false });
  });

  it("should tick an own send confirmed after the other app already reported it", () => {
    useDMStore.setState({ messagesByChannel: { d1: [dm("a", "me", 1)] } });
    useDMStore.getState().handleDMDelivered({ dm_channel_id: "d1", message_id: "late", created_at: at(2) });

    useDMStore.getState().handleDMMessageCreate(dm("late", "me", 2));

    expect(delivered()).toEqual({ a: true, late: true });
  });
});

describe("sender: applying dm_read_receipt", () => {
  const read = () => Object.fromEntries((useDMStore.getState().messagesByChannel["d1"] ?? []).map((m) => [m.id, !!m.read]));
  const mark = (id: string, s: number) => ({ dm_channel_id: "d1", message_id: id, created_at: at(s) });

  it("should mark own messages up to the read one, and nobody else's", () => {
    useDMStore.setState({ messagesByChannel: { d1: [dm("a", "me", 1), dm("b", "them", 2), dm("c", "me", 3), dm("d", "me", 3)] } });

    useDMStore.getState().handleDMReadReceipt(mark("c", 3));

    expect(read()).toEqual({ a: true, b: false, c: true, d: false });
    expect(delivered()).toEqual({ a: false, b: false, c: false, d: false });
  });

  it("should keep the latest position when an older report comes late", () => {
    useDMStore.getState().handleDMReadReceipt(mark("late", 5));
    useDMStore.getState().handleDMReadReceipt(mark("old", 2));

    useDMStore.setState({ messagesByChannel: { d1: [] } });
    useDMStore.getState().handleDMMessageCreate(dm("earlier", "me", 4));
    useDMStore.getState().handleDMMessageCreate(dm("late", "me", 5));
    useDMStore.getState().handleDMMessageCreate(dm("new", "me", 6));

    expect(read()).toEqual({ earlier: true, late: true, new: false });
  });

  it("should put no tick on the other side's message, however late it comes", () => {
    useDMStore.setState({ messagesByChannel: { d1: [] } });
    useDMStore.getState().handleDMReadReceipt(mark("theirs", 5));
    useDMStore.getState().handleDMDelivered(mark("theirs", 5));

    useDMStore.getState().handleDMMessageCreate(dm("theirs", "them", 5));

    expect([read(), delivered()]).toEqual([{ theirs: false }, { theirs: false }]);
  });

  it("should survive an edit, which says nothing about the ticks", () => {
    useDMStore.setState({ messagesByChannel: { d1: [dm("a", "me", 1)] } });
    useDMStore.getState().handleDMReadReceipt(mark("a", 1));

    useDMStore.getState().handleDMMessageUpdate({ ...dm("a", "me", 1), content: "v2" });

    expect(useDMStore.getState().messagesByChannel.d1[0]).toMatchObject({ content: "v2", read: true });
  });

  it("should learn from the list what was received and read while this app was away", async () => {
    useDMStore.setState({ messagesByChannel: { d1: [dm("a", "me", 1), dm("b", "me", 2), dm("c", "me", 3)] } });
    dmApi.listDMChannels.mockResolvedValue({ success: true, data: [{
      id: "d1", last_message_at: at(3), unread_count: 0,
      peer_delivered: { message_id: "b", created_at: at(2) }, peer_read: { message_id: "a", created_at: at(1) },
    } as DMChannelWithUser] });

    await useDMStore.getState().fetchChannels();

    expect(delivered()).toEqual({ a: true, b: true, c: false });
    expect(read()).toEqual({ a: true, b: false, c: false });
  });

  it("should not go back when the list was read before the last receipt", async () => {
    let answer: (value: unknown) => void = () => {};
    dmApi.listDMChannels.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const list = useDMStore.getState().fetchChannels();
    useDMStore.getState().handleDMReadReceipt(mark("c", 3));
    answer({ success: true, data: [{ id: "d1", unread_count: 0, peer_read: { message_id: "a", created_at: at(1) } } as DMChannelWithUser] });
    await list;

    expect(useDMStore.getState().readMarks.d1.message_id).toBe("c");
  });
});

describe("recipient: reporting", () => {
  it("should report a burst once, with its newest message", async () => {
    reportDMDelivered("d1", "m1");
    reportDMDelivered("d1", "m2");
    await settle();

    expect(dmApi.markDMDelivered).toHaveBeenCalledTimes(1);
    expect(dmApi.markDMDelivered).toHaveBeenCalledWith("d1", "m2");
  });

  it("should not report the same message twice, but should after a failure", async () => {
    reportDMDelivered("d1", "m1");
    await settle();
    reportDMDelivered("d1", "m1");
    await settle();
    expect(dmApi.markDMDelivered).toHaveBeenCalledTimes(1);

    dmApi.markDMDelivered.mockResolvedValueOnce({ success: false });
    reportDMDelivered("d1", "m2");
    await settle();
    reportDMDelivered("d1", "m2");
    await settle();
    expect(dmApi.markDMDelivered).toHaveBeenCalledTimes(3);
  });

  it("should report a fetched page's newest message from the other participant", async () => {
    dmApi.getDMMessages.mockResolvedValue({ success: true, data: { messages: [dm("x", "them", 1), dm("y", "me", 2)], has_more: false } });

    await useDMStore.getState().fetchMessages("d1");
    await settle();

    expect(dmApi.markDMDelivered).toHaveBeenCalledWith("d1", "x");
  });

  it("should report every conversation with news in one request after connecting", async () => {
    dmApi.listDMChannels.mockResolvedValue({
      success: true,
      data: [{ id: "d1", unread_count: 2 }, { id: "d2", unread_count: 0 }, { id: "d3", unread_count: 1 }] as DMChannelWithUser[],
    });

    await useDMStore.getState().fetchChannels();

    expect(dmApi.markDMsDeliveredLatest).toHaveBeenCalledTimes(1);
    expect(dmApi.markDMsDeliveredLatest).toHaveBeenCalledWith(["d1", "d3"]);
  });

  it("should not report again a conversation whose newest message has not changed", async () => {
    const list = (d1At: string) => ({
      success: true,
      data: [{ id: "d1", unread_count: 2, last_message_at: d1At }, { id: "d3", unread_count: 1, last_message_at: at(3) }] as DMChannelWithUser[],
    });
    dmApi.listDMChannels.mockResolvedValue(list(at(1)));
    await useDMStore.getState().fetchChannels();

    dmApi.listDMChannels.mockResolvedValue(list(at(1)));
    await useDMStore.getState().fetchChannels(); // a reconnect with nothing new

    dmApi.listDMChannels.mockResolvedValue(list(at(9)));
    await useDMStore.getState().fetchChannels(); // d1 got a new message

    expect(dmApi.markDMsDeliveredLatest.mock.calls.map((c) => c[0])).toEqual([["d1", "d3"], ["d1"]]);
  });
});

describe("deliveryState", () => {
  it("should show the double tick in a DM only", () => {
    expect(deliveryState(true, "dm", undefined, { delivered: true })).toBe("delivered");
    expect(deliveryState(true, "channel", undefined, { delivered: true })).toBe("sent");
    expect(deliveryState(true, "dm", undefined, { delivered: false })).toBe("sent");
  });
});

describe("a cached DM closed while the socket missed text", () => {
  const a = dm("a", "them", 1);
  const b = { ...dm("b", "them", 2), content: "missed text" };
  const c = dm("c", "them", 3);
  const inbox = { success: true, data: [{ id: "d1", last_message_at: b.created_at,
    last_message: { kind: "text", id: b.id, user_id: b.user_id, content: b.content } }] };
  const page = { success: true, data: { messages: [a, b], has_more: false } };

  beforeEach(() => {
    useDMStore.getState().invalidateFetchCache();
    useDMStore.setState({ messagesByChannel: { d1: [a] } });
  });

  describe("automatic recovery while reading", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      const ui = useUIStore.getState();
      ui.openTab("d1", "dm", "Peer");
      return () => {
        useDMStore.getState().invalidateFetchCache();
        useUIStore.setState(ui);
        resetDMDeliveryReports();
        dmApi.getDMMessages.mockReset();
        vi.useRealTimers();
      };
    });

    it("keeps the missing page reachable when only a live tail overlaps", async () => {
      const store = useDMStore.getState();
      const latest = Array.from({ length: 50 }, (_, i) => dm(String(i + 3), "them", i + 3));
      const last = latest[49];
      useDMStore.setState({ hasMoreByChannel: { d1: false } });
      dmApi.listDMChannels.mockResolvedValueOnce({ success: true, data: [{
        id: "d1", last_message_at: last.created_at, last_message: { id: last.id, user_id: "them" },
      }] });
      dmApi.getDMMessages.mockResolvedValueOnce({ success: true, data: { messages: latest, has_more: true } })
        .mockResolvedValueOnce(page);
      store.handleDMMessageCreate(last);
      await resumeApp();
      await vi.advanceTimersByTimeAsync(0);
      expect(await store.fetchOlderMessages("d1")).toBe("loaded");
      expect(dmApi.getDMMessages).toHaveBeenLastCalledWith("d1", latest[0].id, 50);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b, ...latest]);
    });

    it("fills a hidden gap without a second open, even if the live tail matches", async () => {
      const store = useDMStore.getState();
      dmApi.listDMChannels.mockResolvedValueOnce(inbox);
      dmApi.getDMMessages.mockResolvedValueOnce({ success: false, httpStatus: 503 })
        .mockResolvedValueOnce({ success: true, data: { messages: [a, b, c], has_more: false } });
      const list = resumeApp();
      store.handleDMMessageCreate(c);
      await list;
      await vi.advanceTimersByTimeAsync(999);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, c]);
      await vi.advanceTimersByTimeAsync(1);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b, c]);
      expect(dmApi.getDMMessages).toHaveBeenCalledTimes(2);
    });

    it("repairs a page that started before a newer inbox snapshot", async () => {
      dmApi.listDMChannels.mockResolvedValueOnce(inbox);
      let finish!: (value: typeof page) => void;
      dmApi.getDMMessages.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce(page);
      await resumeApp();
      finish({ success: true, data: { messages: [a], has_more: false } });
      await vi.advanceTimersByTimeAsync(5000);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b]);
      expect(dmApi.getDMMessages).toHaveBeenCalledTimes(2);
    });

    it.each(["missing", "edited"])("keeps checking the same inbox revision after two stale pages (%s)", async reason => {
      const revision = { ...b, edited_at: at(4), content: "edited" };
      const stale = { success: true, data: { messages: reason === "missing" ? [a] : [a, b], has_more: false } };
      dmApi.listDMChannels.mockResolvedValueOnce({ success: true, data: [{
        ...inbox.data[0], last_message: { ...inbox.data[0].last_message, edited_at: revision.edited_at },
      }] });
      dmApi.getDMMessages.mockResolvedValueOnce(stale).mockResolvedValueOnce(stale)
        .mockResolvedValueOnce({ success: true, data: { messages: [a, revision], has_more: false } });
      await useDMStore.getState().fetchChannels();
      await vi.advanceTimersByTimeAsync(60000);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, revision]);
      expect(dmApi.getDMMessages).toHaveBeenCalledTimes(3);
    });

    it("does not resurrect a preview deleted on another device during recovery", async () => {
      dmApi.listDMChannels.mockResolvedValueOnce(inbox).mockResolvedValueOnce({
        success: true, data: [{ id: "d1", last_message_at: a.created_at, last_message: { id: a.id, user_id: a.user_id } }],
      });
      dmApi.getDMMessages.mockResolvedValueOnce(page);
      const store = useDMStore.getState();
      await store.fetchChannels();
      store.handleDMMessageDelete({ dm_channel_id: "d1", id: b.id });
      await vi.advanceTimersByTimeAsync(60000);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a]);
      expect(dmApi.getDMMessages).toHaveBeenCalledOnce();
    });

    it.each(["closed", "logout", "forbidden", "reconnected"])("cancels the retry when %s", async reason => {
      const store = useDMStore.getState();
      dmApi.getDMMessages.mockResolvedValue({ success: false, httpStatus: reason === "forbidden" ? 403 : 429 });
      await store.resyncChannel("d1");
      if (reason === "closed") useUIStore.getState().closeDMTab("d1");
      if (reason === "logout") useAuthStore.setState({ user: null });
      if (reason === "reconnected") {
        dmApi.listDMChannels.mockResolvedValueOnce(inbox);
        dmApi.getDMMessages.mockResolvedValueOnce(page);
        await resumeApp();
      }
      await vi.advanceTimersByTimeAsync(60000);
      // The new connection reads once itself; the old schedule adds nothing to it.
      expect(dmApi.getDMMessages).toHaveBeenCalledTimes(reason === "reconnected" ? 2 : 1);
    });

    it("does not flash an empty conversation between a failed replacement and its retry", async () => {
      const dm = useDMStore.getState();
      dmSync.forget("d1");
      dmApi.listDMChannels.mockResolvedValueOnce(inbox);
      dmApi.getDMMessages.mockResolvedValueOnce(page).mockResolvedValueOnce({ success: false, httpStatus: 408 })
        .mockResolvedValueOnce(page);
      const first = dm.fetchMessages("d1");
      await resumeApp();
      await first;
      await vi.advanceTimersByTimeAsync(999);
      expect(useDMStore.getState().loadingByChannel.d1).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b]);
      expect(useDMStore.getState().loadingByChannel.d1).toBeUndefined();
    });

    it("bounds automatic attempts on a stalled first page and allows a later open", async () => {
      const store = useDMStore.getState();
      dmSync.forget("d1");
      dmApi.getDMMessages.mockResolvedValue({ success: false, httpStatus: 408 });
      await store.fetchMessages("d1");
      await vi.advanceTimersByTimeAsync(120000);
      expect(dmApi.getDMMessages).toHaveBeenCalledTimes(5);
      dmApi.getDMMessages.mockResolvedValueOnce(page);
      await store.fetchMessages("d1");
      expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b]);
    });
  });

  it.each([undefined, "ready"] as const)("checks a newer inbox summary once on reopen (%s)", async (source) => {
    const store = useDMStore.getState();
    dmApi.listDMChannels.mockResolvedValueOnce(inbox);
    await store.fetchChannels(source);
    expect(dmApi.getDMMessages).not.toHaveBeenCalled();
    dmApi.getDMMessages.mockResolvedValueOnce(page);
    await Promise.all([store.fetchMessages("d1"), store.fetchMessages("d1")]);
    await store.fetchMessages("d1");
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b]);
    expect(dmApi.getDMMessages).toHaveBeenCalledTimes(1);
  });

  it("refreshes a DM that was opened before the newer list arrived", async () => {
    const store = useDMStore.getState();
    dmApi.listDMChannels.mockResolvedValueOnce(inbox);
    const list = store.fetchChannels();
    const { panels } = useUIStore.getState();
    const tab = { id: "tab", channelId: "d1", type: "dm" as const, label: "DM" };
    useUIStore.setState({ panels: { p: { id: "p", activeTabId: "tab", tabs: [tab] } } });
    try {
      dmApi.getDMMessages.mockResolvedValueOnce(page);
      await list;
      await vi.waitFor(() => expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b]));
    } finally {
      useUIStore.setState({ panels });
    }
  });

  it("keeps a second disconnect stale when the previous read finishes late", async () => {
    const store = useDMStore.getState();
    dmApi.listDMChannels.mockResolvedValue({ success: false });
    conversationsInterrupted();
    await store.fetchChannels("ready");
    let finish!: (value: typeof page) => void;
    dmApi.getDMMessages.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = store.fetchMessages("d1");
    conversationsInterrupted();
    await store.fetchChannels("ready");
    finish(page);
    await first;
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([a]);
    dmApi.getDMMessages.mockResolvedValueOnce(page);
    await store.fetchMessages("d1");
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b]);
  });

  it("repairs a gap even when live text arrives before the inbox, retrying a failed read", async () => {
    const store = useDMStore.getState();
    dmApi.listDMChannels.mockResolvedValueOnce(inbox);
    conversationsInterrupted();
    const list = store.fetchChannels("ready");
    store.handleDMMessageCreate(c);
    dmApi.getDMMessages.mockResolvedValueOnce({ success: false, httpStatus: 503 })
      .mockResolvedValueOnce({ success: true, data: { messages: [a, b, c], has_more: false } });
    await store.fetchMessages("d1");
    await list;
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, c]);
    await store.fetchMessages("d1");
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([a, b, c]);
  });
});
