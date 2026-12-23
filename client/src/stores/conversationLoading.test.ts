/**
 * Loading is per conversation: one conversation fetching must not blank another that already holds
 * messages, and an older-page fetch runs once however many scroll events ask for it. A reconnect
 * re-reads the whole held window (up to the server's page cap) so a delete anywhere in it is seen.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DMChannelWithUser, DMMessage, Message, User } from "../types";

const messageApi = vi.hoisted(() => ({ getMessages: vi.fn() }));
vi.mock("../api/messages", () => messageApi);
const dmApi = vi.hoisted(() => ({ getDMMessages: vi.fn(), listDMChannels: vi.fn(async () => ({ success: false })) }));
vi.mock("../api/dm", () => dmApi);
vi.mock("../api/readState", () => ({ markRead: vi.fn(async () => ({ success: true })) }));
vi.mock("../crypto/channelEncryption", () => ({ decryptChannelMessages: vi.fn(async (m: unknown[]) => m) }));
vi.mock("../crypto/dmEncryption", () => ({ decryptDMMessages: vi.fn(async (m: unknown[]) => m) }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

const { useUIStore, getOpenConversations } = await import("./uiStore");
const { useMessageStore } = await import("./messageStore");
const { useDMStore } = await import("./dmStore");
const { channelSync } = await import("./channelSync");
const { conversationsInterrupted } = await import("./shared/openConversations");
const { useServerStore } = await import("./serverStore");
const { useE2EEStore } = await import("./e2eeStore");
const { useAuthStore } = await import("./authStore");

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const at = (i: number) => new Date(Date.UTC(2026, 9, 21, 10, 0, i)).toISOString();
const chMsg = (id: string, i: number) => ({ id, channel_id: "c1", created_at: at(i) }) as Message;
const dmMsg = (id: string, i: number) => ({ id, dm_channel_id: "d1", created_at: at(i) }) as DMMessage;
const page = <T,>(messages: T[], has_more = false) => ({ success: true, data: { messages, has_more } });

beforeEach(() => {
  vi.clearAllMocks();
  useServerStore.setState({ activeServerId: "s1" });
  useE2EEStore.setState({ initStatus: "ready" });
  useMessageStore.getState().invalidateFetchCache();
  useMessageStore.setState({ loadingByChannel: {}, loadingMoreByChannel: {} });
  useDMStore.setState({ messagesByChannel: {}, hasMoreByChannel: {}, loadingByChannel: {}, loadingMoreByChannel: {} });
});

describe("per-conversation loading", () => {
  it("keeps a create during the first DM read, without duplicating an echo or reviving a delete", async () => {
    const pending = deferred<unknown>();
    dmApi.getDMMessages.mockReturnValueOnce(pending.promise);
    const dm = useDMStore.getState();
    const loading = dm.fetchMessages("d1");
    dm.handleDMMessageCreate(dmMsg("m1", 1));
    dm.handleDMMessageCreate(dmMsg("m2", 2));
    dm.handleDMMessageCreate(dmMsg("m3", 3));
    dm.handleDMMessageDelete({ id: "m2", dm_channel_id: "d1" });
    pending.resolve(page([dmMsg("m1", 1)]));
    await loading;
    expect(useDMStore.getState().messagesByChannel.d1.map((m) => m.id)).toEqual(["m1", "m3"]);
  });

  it("should mark only the conversation being fetched as loading", async () => {
    const pending = deferred<unknown>();
    messageApi.getMessages.mockReturnValue(pending.promise);

    const fetching = useMessageStore.getState().fetchMessages("b", "s1");

    expect(useMessageStore.getState().loadingByChannel).toEqual({ b: true });
    pending.resolve(page([]));
    await fetching;
    expect(useMessageStore.getState().loadingByChannel).toEqual({});
  });

  it("should clear a DM's loading flag when its fetch fails", async () => {
    dmApi.getDMMessages.mockResolvedValue({ success: false });

    await useDMStore.getState().fetchMessages("d1");

    expect(useDMStore.getState().loadingByChannel).toEqual({});
  });

  it("should not fall back to the skeleton while a DM known to be empty is checked again", async () => {
    vi.useFakeTimers();
    try {
      useAuthStore.setState({ user: { id: "me" } as User });
      useUIStore.getState().openTab("d1", "dm", "DM");
      useDMStore.setState({ channels: [{ id: "d1" } as DMChannelWithUser], messagesByChannel: { d1: [] } });
      const pending = deferred<unknown>();
      dmApi.getDMMessages.mockReturnValueOnce(pending.promise);
      const checking = useDMStore.getState().resyncChannel("d1");
      expect(useDMStore.getState().loadingByChannel).toEqual({});
      // Offline: the retry backoff must not hide the conversation either.
      pending.resolve({ success: false, httpStatus: 0 });
      await checking;
      expect(useDMStore.getState().loadingByChannel).toEqual({});
    } finally {
      useDMStore.getState().invalidateFetchCache();
      useUIStore.setState(useUIStore.getInitialState());
      useAuthStore.setState({ user: null });
      useDMStore.setState({ channels: [] });
      vi.useRealTimers();
    }
  });

  it("should show an empty DM as loading once the inbox knows of a message in it", async () => {
    const last_message = { id: "m1", kind: "text", user_id: "peer", edited_at: null };
    useDMStore.setState({ channels: [{ id: "d1", last_message } as DMChannelWithUser], messagesByChannel: { d1: [] } });
    const pending = deferred<unknown>();
    dmApi.getDMMessages.mockReturnValueOnce(pending.promise);
    const loading = useDMStore.getState().resyncChannel("d1");
    expect(useDMStore.getState().loadingByChannel).toEqual({ d1: true });
    pending.resolve(page([dmMsg("m1", 1)]));
    await loading;
    expect(useDMStore.getState().loadingByChannel).toEqual({});
    useDMStore.setState({ channels: [] });
  });

  it("should fetch a DM's first page once when two views ask at the same time", async () => {
    dmApi.getDMMessages.mockResolvedValue(page([dmMsg("m1", 1)]));

    await Promise.all([useDMStore.getState().fetchMessages("d1"), useDMStore.getState().fetchMessages("d1")]);

    expect(dmApi.getDMMessages).toHaveBeenCalledTimes(1);
  });
});

describe("older pages", () => {
  it("distinguishes a channel HTTP failure from cancellation and releases the paging guard", async () => {
    const held = [chMsg("m10", 10)];
    useMessageStore.setState({ messagesByChannel: { c1: held }, hasMoreByChannel: { c1: true } });
    messageApi.getMessages
      .mockResolvedValueOnce({ success: false, httpStatus: 503 })
      .mockResolvedValueOnce({ success: false, code: "UPLOAD_ABORTED" })
      .mockResolvedValueOnce(page([chMsg("m1", 1)]));
    const load = () => useMessageStore.getState().fetchOlderMessages("c1", "s1");
    await expect(load()).resolves.toBe("failed");
    expect(useMessageStore.getState().loadingMoreByChannel).toEqual({});
    await expect(load()).resolves.toBe("skipped");
    expect(useMessageStore.getState().messagesByChannel.c1).toBe(held);
    await expect(load()).resolves.toBe("loaded");
    expect(useMessageStore.getState().messagesByChannel.c1.map(m => m.id)).toEqual(["m1", "m10"]);
  });

  it("ignores a failed older DM request after the cursor is replaced", async () => {
    useDMStore.setState({ messagesByChannel: { d1: [dmMsg("m10", 10)] }, hasMoreByChannel: { d1: true } });
    const older = deferred<unknown>();
    dmApi.getDMMessages.mockReturnValueOnce(older.promise);
    const loading = useDMStore.getState().fetchOlderMessages("d1");
    useDMStore.setState({ messagesByChannel: { d1: [dmMsg("m50", 50)] } });
    older.resolve({ success: false, httpStatus: 500 });
    await expect(loading).resolves.toBe("skipped");
  });

  it.each([403, 404])("still retires the conversation on %i after the oldest message changes", async (httpStatus) => {
    useMessageStore.setState({ messagesByChannel: { c1: [chMsg("m10", 10)] }, hasMoreByChannel: { c1: true } });
    const older = deferred<unknown>();
    messageApi.getMessages.mockReturnValueOnce(older.promise);
    const loading = useMessageStore.getState().fetchOlderMessages("c1", "s1");
    useMessageStore.setState({ messagesByChannel: { c1: [chMsg("m11", 11)] } });
    older.resolve({ success: false, httpStatus });
    await expect(loading).resolves.toBe("skipped");
    expect(useMessageStore.getState().messagesByChannel.c1).toBeUndefined();
    expect(useMessageStore.getState().loadingMoreByChannel).toEqual({});
  });

  it("should fetch a DM's older page once however many scroll events ask", async () => {
    useDMStore.setState({ messagesByChannel: { d1: [dmMsg("m10", 10)] }, hasMoreByChannel: { d1: true } });
    const older = deferred<unknown>();
    dmApi.getDMMessages.mockReturnValue(older.promise);

    const calls = [1, 2, 3].map(() => useDMStore.getState().fetchOlderMessages("d1"));
    older.resolve(page([dmMsg("m1", 1)]));
    expect(await Promise.all(calls)).toEqual(["loaded", "skipped", "skipped"]);

    expect(dmApi.getDMMessages).toHaveBeenCalledTimes(1);
    expect(useDMStore.getState().messagesByChannel["d1"].map((m) => m.id)).toEqual(["m1", "m10"]);
    expect(useDMStore.getState().loadingMoreByChannel).toEqual({});
  });

  it("should not let one channel's older page block another's", async () => {
    useMessageStore.setState({
      messagesByChannel: { a: [chMsg("a1", 5)], b: [chMsg("b1", 5)] },
      hasMoreByChannel: { a: true, b: true },
    });
    messageApi.getMessages.mockReturnValue(new Promise(() => {}));

    void useMessageStore.getState().fetchOlderMessages("a", "s1");
    void useMessageStore.getState().fetchOlderMessages("b", "s1");

    expect(messageApi.getMessages).toHaveBeenCalledTimes(2);
  });
});

describe("older page against a changed conversation", () => {
  it("should drop a channel's older page when the keys changed while it loaded", async () => {
    useMessageStore.setState({ messagesByChannel: { c1: [chMsg("m10", 10)] }, hasMoreByChannel: { c1: true } });
    const older = deferred<unknown>();
    messageApi.getMessages.mockReturnValue(older.promise);

    const loading = useMessageStore.getState().fetchOlderMessages("c1", "s1");
    useMessageStore.getState().invalidateFetchCache();
    older.resolve(page([chMsg("m1", 1)], true));

    await expect(loading).resolves.toBe("skipped");
    expect(useMessageStore.getState().messagesByChannel["c1"]).toBeUndefined();
  });

  it("should not prepend a DM's older page onto a list refetched meanwhile", async () => {
    useDMStore.setState({ messagesByChannel: { d1: [dmMsg("m10", 10)] }, hasMoreByChannel: { d1: true } });
    const older = deferred<unknown>();
    dmApi.getDMMessages.mockReturnValue(older.promise);

    const loading = useDMStore.getState().fetchOlderMessages("d1");
    useDMStore.setState({ messagesByChannel: { d1: [dmMsg("m50", 50)] } });
    older.resolve(page([dmMsg("m1", 1)], true));
    await loading;

    // m1..m9 would sit right above m50 with m10..m49 silently missing.
    expect(useDMStore.getState().messagesByChannel["d1"].map((m) => m.id)).toEqual(["m50"]);
    expect(useDMStore.getState().loadingMoreByChannel).toEqual({});
  });
});

describe("resync window", () => {
  it("confirms only the latest page for a gallery, even when old messages remain in the chat", async () => {
    const channel = [chMsg("old", 1), chMsg("recent", 2)];
    const dm = [dmMsg("old", 1), dmMsg("recent", 2)];
    useMessageStore.setState({ messagesByChannel: { c1: channel } });
    useDMStore.setState({ messagesByChannel: { d1: dm } });
    messageApi.getMessages.mockResolvedValue(page(channel.slice(1), true));
    dmApi.getDMMessages.mockResolvedValue(page(dm.slice(1), true));
    expect(await useMessageStore.getState().resyncChannel("c1", "s1")).toEqual(["recent"]);
    expect(await useDMStore.getState().resyncChannel("d1")).toEqual(["recent"]);
    expect(useMessageStore.getState().messagesByChannel.c1).toHaveLength(2);
    expect(useDMStore.getState().messagesByChannel.d1).toHaveLength(2);
  });

  it.each([
    [0, 50], [10, 50], [80, 80], [100, 100], [300, 100],
  ])("should ask for %i held messages as a page of %i", async (held, want) => {
    useDMStore.setState({ messagesByChannel: { d1: Array.from({ length: held }, (_, i) => dmMsg(`m${i}`, i)) } });
    dmApi.getDMMessages.mockResolvedValue({ success: false });

    await useDMStore.getState().resyncChannel("d1");

    expect(dmApi.getDMMessages).toHaveBeenCalledWith("d1", undefined, want, expect.any(AbortSignal));
  });

  it("should drop a message deleted deep in the held window while the socket was down", async () => {
    // 80 held: the old 50-message page would not have reached m10.
    const held = Array.from({ length: 80 }, (_, i) => chMsg(`m${i}`, i));
    useMessageStore.setState({ messagesByChannel: { c1: held }, hasMoreByChannel: { c1: false } });
    messageApi.getMessages.mockResolvedValue(page(held.filter((m) => m.id !== "m10")));

    await useMessageStore.getState().resyncChannel("c1", "s1");

    expect(messageApi.getMessages).toHaveBeenCalledWith("s1", "c1", undefined, 80, expect.any(AbortSignal));
    expect(useMessageStore.getState().messagesByChannel["c1"].some((m) => m.id === "m10")).toBe(false);
  });
});

describe("row keys survive replacement", () => {
  it("should keep an own message's client nonce when a resync page replaces it", async () => {
    const { mergeLatestPage } = await import("../utils/messageSync");
    const held = [{ ...chMsg("m1", 1), client_nonce: "n1" }];

    const { messages } = mergeLatestPage(held, [chMsg("m1", 1)]);

    expect(messages[0].client_nonce).toBe("n1");
  });

  it("should keep it when a deletion makes the newest DM page start above the held window", async () => {
    const held = Array.from({ length: 50 }, (_, i) => dmMsg(`m${i + 1}`, i + 1));
    held[49] = { ...held[49], client_nonce: "n50" };
    useDMStore.setState({ messagesByChannel: { d1: held }, hasMoreByChannel: { d1: true } });
    useDMStore.getState().handleDMMessageDelete({ id: "m20", dm_channel_id: "d1" });
    const latest = Array.from({ length: 51 }, (_, i) => dmMsg(`m${i}`, i)).filter((m) => m.id !== "m20");
    dmApi.getDMMessages.mockResolvedValue(page(latest, true));

    await useDMStore.getState().resyncChannel("d1");

    const rows = useDMStore.getState().messagesByChannel.d1;
    expect(rows.map((m) => m.id)).toEqual(latest.map((m) => m.id));
    expect(rows.at(-1)?.client_nonce).toBe("n50");
  });

  it("should keep it through an edit", () => {
    useMessageStore.setState({ messagesByChannel: { c1: [{ ...chMsg("m1", 1), client_nonce: "n1" }] } });

    useMessageStore.getState().handleMessageUpdate({ ...chMsg("m1", 1), content: "edited" } as Message);

    expect(useMessageStore.getState().messagesByChannel["c1"][0]).toMatchObject({ content: "edited", client_nonce: "n1" });
  });
});


describe("phone reconnect", () => {
  beforeEach(() => {
    useUIStore.setState(useUIStore.getInitialState());
    useUIStore.getState().setSingleConversation(true);
  });

  it.each([403, 404])("keeps cached messages on network loss and retires the channel on %i", async (httpStatus) => {
    useUIStore.getState().openTab("c1", "text", "Channel");
    useMessageStore.getState().hydrateConversation("c1", [chMsg("m1", 1)], false);
    messageApi.getMessages.mockResolvedValueOnce({ success: false, httpStatus: 0 });
    await useMessageStore.getState().resyncChannel("c1", "s1");
    expect(getOpenConversations()).toHaveLength(1);
    expect(useMessageStore.getState().messagesByChannel.c1).toHaveLength(1);
    messageApi.getMessages.mockResolvedValueOnce({ success: false, httpStatus });
    await useMessageStore.getState().resyncChannel("c1", "s1");
    expect(getOpenConversations()).toEqual([]);
    expect(useMessageStore.getState().messagesByChannel.c1).toBeUndefined();
  });

  it("closes a denied cached DM and clears its selection", async () => {
    useUIStore.getState().openTab("d1", "dm", "DM");
    useDMStore.getState().selectDM("d1");
    useDMStore.getState().hydrateConversation("d1", [dmMsg("m1", 1)], false);
    dmApi.getDMMessages.mockResolvedValueOnce({ success: false, httpStatus: 403 });
    await useDMStore.getState().resyncChannel("d1");
    expect(getOpenConversations()).toEqual([]);
    expect(useDMStore.getState().messagesByChannel.d1).toBeUndefined();
    expect(useDMStore.getState().selectedDMId).toBeNull();
  });
});

it("replays live edits and removals before confirming gallery IDs in both conversations", async () => {
  const c = [chMsg("gone", 1), chMsg("edited", 2)];
  const d = [dmMsg("gone", 1), dmMsg("edited", 2)];
  useMessageStore.setState({ messagesByChannel: { c1: c } });
  useDMStore.setState({ messagesByChannel: { d1: d } });
  messageApi.getMessages.mockResolvedValue(page(c));
  dmApi.getDMMessages.mockResolvedValue(page(d));
  const channel = useMessageStore.getState();
  const dm = useDMStore.getState();
  const reads = [channel.resyncChannel("c1", "s1"), dm.resyncChannel("d1")];
  channel.handleMessageDelete(c[0]);
  dm.handleDMMessageDelete(d[0]);
  channel.handleMessageUpdate({ ...c[1], content: "live" });
  dm.handleDMMessageUpdate({ ...d[1], content: "live" });
  expect(await Promise.all(reads)).toEqual([["edited"], ["edited"]]);
  expect(useMessageStore.getState().messagesByChannel.c1).toMatchObject([{ content: "live" }]);
  expect(useDMStore.getState().messagesByChannel.d1).toMatchObject([{ content: "live" }]);
});

it("does not apply an older snapshot after a newer one has committed", async () => {
  const old = deferred<unknown>();
  messageApi.getMessages.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([chMsg("new", 2)]));
  const store = useMessageStore.getState();
  const first = store.resyncChannel("c1", "s1");
  // Callers share the read in flight; a new connection starts its own.
  channelSync.interrupted();
  await store.resyncChannel("c1", "s1");
  old.resolve(page([chMsg("old", 1)]));
  await first;
  expect(useMessageStore.getState().messagesByChannel.c1.map((m) => m.id)).toEqual(["new"]);
});

it.each([403, 404])("rejects both late conversation reads after %i", async (httpStatus) => {
  const old = deferred<unknown>();
  for (const fn of [messageApi.getMessages, dmApi.getDMMessages]) {
    fn.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ success: false, httpStatus });
  }
  const read = () => Promise.all([useMessageStore.getState().resyncChannel("c1", "s1"), useDMStore.getState().resyncChannel("d1")]);
  const first = read();
  // Within a single connection the two callers now share one read.
  // Force the new connection whose 403/404 must retire the previous one.
  conversationsInterrupted();
  await read();
  old.resolve(page([chMsg("old", 1)]));
  await first;
  expect(useMessageStore.getState().messagesByChannel.c1).toBeUndefined();
  expect(useDMStore.getState().messagesByChannel.d1).toBeUndefined();
});

it.each([true, false])("replays live messages after an empty or disjoint page (empty %s)", async (empty) => {
  useMessageStore.setState({ messagesByChannel: { c1: [chMsg("old", 1)] } });
  useDMStore.setState({ messagesByChannel: { d1: [dmMsg("old", 1)] } });
  messageApi.getMessages.mockResolvedValueOnce(page(empty ? [] : [chMsg("page", 2)]));
  dmApi.getDMMessages.mockResolvedValueOnce(page(empty ? [] : [dmMsg("page", 2)]));
  const reads = [useMessageStore.getState().resyncChannel("c1", "s1"), useDMStore.getState().resyncChannel("d1")];
  useMessageStore.getState().handleMessageCreate(chMsg("live", 3));
  useDMStore.getState().handleDMMessageCreate(dmMsg("live", 3));
  const confirmed = empty ? [] : ["page"];
  expect(await Promise.all(reads)).toEqual([confirmed, confirmed]);
  for (const list of [useMessageStore.getState().messagesByChannel.c1, useDMStore.getState().messagesByChannel.d1]) {
    expect(list.map((m) => m.id)).toEqual([...confirmed, "live"]);
  }
});
