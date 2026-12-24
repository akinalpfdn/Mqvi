/** A channel never keeps showing less, or older, than the server holds: from the socket event to the list. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageLog } from "../test/messageLog";
import type { Message, User, WSMessage } from "../types";

const api = vi.hoisted(() => ({ getMessages: vi.fn(), getChanges: vi.fn() }));
vi.mock("../api/messages", () => api);
const dmApi = vi.hoisted(() => ({ listDMChannels: vi.fn(async () => ({ success: true, data: [] })) }));
vi.mock("../api/dm", () => dmApi);
const pins = vi.hoisted(() => ({ getPins: vi.fn(async () => ({ success: true, data: [] as unknown[] })) }));
vi.mock("../api/pins", () => pins);
const reads = vi.hoisted(() => ({ markRead: vi.fn(async () => ({ success: true })), getUnreadCounts: vi.fn() }));
vi.mock("../api/readState", () => reads);
const trees = vi.hoisted(() => ({ getChannels: vi.fn() }));
vi.mock("../api/channels", () => trees);
vi.mock("../utils/sounds", () => ({ playNotificationSound: vi.fn() }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { watchDMInbox } from "../hooks/dmInboxRecovery";
import { handleChannelEvent } from "../hooks/ws/channelEventHandlers";
import { dispatchInConversationOrder } from "../hooks/ws/conversationOrder";
import { resyncOpenTabs } from "../hooks/ws/systemEventHandlers";
import { APP_RESUME_EVENT } from "../utils/nativePlugins";
import { useAuthStore } from "./authStore";
import { useChannelStore } from "./channelStore";
import { useE2EEStore } from "./e2eeStore";
import { useMessageStore } from "./messageStore";
import { usePinStore } from "./pinStore";
import { useReadStateStore } from "./readStateStore";
import { useServerStore } from "./serverStore";
import { resetMarkReadTracking } from "./shared/markReadTracking";
import { useUIStore } from "./uiStore";

const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const make = (channel: string, n: number) =>
  // Only the fields the stores read. Every third message is this account's own.
  ({ id: "m" + n, channel_id: channel, server_id: "s", user_id: n % 3 ? "bob" : "me", content: "v1", encryption_version: 0, created_at: at(n), reactions: [] }) as unknown as Message;

let server: MessageLog<Message>;
let down = false;
const offline = { success: false, httpStatus: 0 };
const socket = (op: string, d: unknown) =>
  dispatchInConversationOrder({ op, d } as WSMessage, async (msg) => void (await handleChannelEvent(msg)));
const store = () => useMessageStore.getState();
const rows = (id = "c") => store().messagesByChannel[id] ?? [];
const ids = (id = "c") => rows(id).map((m) => m.id);
const row = (id: string) => rows().find((m) => m.id === id);
const later = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));
const inServer = { serverId: "s", serverName: "S", serverIconUrl: null };
const open = (id = "c") => useUIStore.getState().openTab(id, "text", id, inServer);
const tree = (...channels: string[]) => ({
  // Only the ids are read.
  success: true, data: [{ category: { id: "" }, channels: channels.map((id) => ({ id })) }],
});

beforeEach(async () => {
  down = false;
  useMessageStore.setState(useMessageStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  usePinStore.setState(usePinStore.getInitialState());
  useReadStateStore.setState(useReadStateStore.getInitialState());
  useChannelStore.setState(useChannelStore.getInitialState());
  useServerStore.setState({ activeServerId: "s" });
  // The stores read the id only.
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useE2EEStore.setState({ initStatus: "noKeys" });
  server = new MessageLog(make);
  api.getMessages.mockReset().mockImplementation(async (_s: string, id: string, before: string | undefined, limit: number) =>
    down ? offline : { success: true, data: server.page(id, before, limit) });
  api.getChanges.mockReset().mockImplementation(async (_s: string, id: string, after: number) =>
    down ? offline : { success: true, data: server.changes(id, after) });
  pins.getPins.mockClear();
  server.create("c", 1, 200);
  open();
  await store().fetchMessages("c", "s");
});

afterEach(() => store().invalidateFetchCache());

describe("channel histories", () => {
  it("should read again after a failed read on reconnect", async () => {
    server.create("c", 201);
    down = true;
    await resyncOpenTabs();
    down = false;
    await later(1300);
    expect(ids()).toContain("m201");
  });

  it("should try a failed first read again", async () => {
    open("d");
    server.create("d", 1, 3);
    down = true;
    await store().fetchMessages("d", "s");
    down = false;
    await later(1300);
    expect(ids("d")).toEqual(["m1", "m2", "m3"]);
  });

  it("should show what was sent while its tab was closed over a reconnect", async () => {
    useUIStore.getState().closeTextTabByChannel("c");
    server.create("c", 201);
    await resyncOpenTabs();
    open();
    await store().fetchMessages("c", "s");
    expect(ids()).toContain("m201");
  });

  it("should not hide a long gap behind one live message", async () => {
    const missed = server.create("c", 201, 460);
    await socket("message_create", missed[missed.length - 1]);
    await resyncOpenTabs();
    expect(ids()).toEqual(server.ids("c").slice(-ids().length));
  });

  it("should notice a message whose event never came at the next one", async () => {
    const [, m202] = server.create("c", 201, 202);
    await socket("message_create", m202);
    await later();
    expect(ids()).toEqual(server.ids("c").slice(-52));
  });

  it("should notice a message whose event could not be handled", async () => {
    const [m201, m202] = server.create("c", 201, 202);
    await dispatchInConversationOrder({ op: "message_create", d: m201 } as WSMessage, async () => { throw new Error("boom"); });
    await socket("message_create", m202);
    await later();
    expect(ids()).toEqual(server.ids("c").slice(-52));
  });

  it("should bring edits and deletes missed offline to loaded scrollback", async () => {
    for (let i = 0; i < 3; i++) await store().fetchOlderMessages("c", "s");
    expect(ids()).toHaveLength(200);
    server.edit("c", "m10", "v2");
    server.remove("c", "m20");
    await resyncOpenTabs();
    expect(ids()).toEqual(server.ids("c"));
    expect(row("m10")?.content).toBe("v2");
  });

  it("should read the open channel when the app comes back on a live socket", async () => {
    server.create("c", 201);
    const watch = watchDMInbox({ current: () => true, isSocketOpen: () => true, waiting: () => false, exhausted: () => {} });
    window.dispatchEvent(new CustomEvent(APP_RESUME_EVENT, { detail: { inactiveMs: 60_000 } }));
    await later(100);
    watch.dispose();
    expect(ids()).toContain("m201");
  });

  it("should not take a live message for the history of a channel never read", async () => {
    server.create("d", 1, 100);
    await socket("message_create", server.create("d", 101)[0]);
    expect(store().messagesByChannel.d).toBeUndefined();
    await store().fetchMessages("d", "s");
    expect(ids("d")).toEqual(server.ids("d").slice(-50));
    expect(store().hasMoreByChannel.d).toBe(true);
  });

  it("should apply a bulk change it was only told about", async () => {
    server.remove("c", "m190");
    server.remove("c", "m191");
    const spread = vi.spyOn(Math, "random").mockReturnValue(0);
    await socket("conversation_changed", { channel_id: "c", change_seq: server.head });
    await later();
    spread.mockRestore();
    expect(ids()).toEqual(server.ids("c").slice(-48));
  });
});

describe("channel pins", () => {
  it("should read the pins again when they changed while away", async () => {
    server.pin("c", "m199");
    await resyncOpenTabs();
    expect(pins.getPins).toHaveBeenCalledWith("s", "c");
  });

  it("should follow a live pin without asking for anything", async () => {
    await socket("message_pin", { id: "p", message_id: "m199", channel_id: "c", ...server.pin("c", "m199") });
    await socket("message_create", server.create("c", 201)[0]);
    await later();
    expect(usePinStore.getState().isMessagePinned("c", "m199")).toBe(true);
    expect(api.getChanges).not.toHaveBeenCalled();
  });

  it("should keep a pin that came while the list was being read", async () => {
    let answer: (value: unknown) => void = () => {};
    // The mock's return type is the settled answer; this one is released by hand.
    pins.getPins.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
    const reading = usePinStore.getState().fetchPins("c", "s");
    await socket("message_pin", { id: "p", message_id: "m199", channel_id: "c", ...server.pin("c", "m199") });
    answer({ success: true, data: [] });
    await reading;
    expect(usePinStore.getState().isMessagePinned("c", "m199")).toBe(true);
  });

  describe("whose list could not be read", () => {
    const pinned = { success: true, data: [{ id: "p", message_id: "m199", channel_id: "c" }] };
    const isPinned = () => usePinStore.getState().isMessagePinned("c", "m199");
    const failedRead = async (answer: object = offline) => {
      // The mock's return type is a successful answer.
      pins.getPins.mockResolvedValue(answer as never);
      await usePinStore.getState().fetchPins("c", "s");
      pins.getPins.mockClear();
    };
    afterEach(() => pins.getPins.mockReset().mockResolvedValue({ success: true, data: [] }));

    it("should try again by itself", async () => {
      await failedRead();
      pins.getPins.mockResolvedValue(pinned);
      await later(1200);
      expect(isPinned()).toBe(true);
    });

    it("should read it with the messages when the connection is back", async () => {
      await failedRead();
      pins.getPins.mockResolvedValue(pinned);
      await resyncOpenTabs();
      await later(50);
      expect(isPinned()).toBe(true);
    });

    it("should not try again without access", async () => {
      await failedRead({ success: false, httpStatus: 403 });
      await later(1200);
      expect(pins.getPins).not.toHaveBeenCalled();
    });

    it("should not try again for a channel that is no longer on screen", async () => {
      await failedRead();
      useUIStore.getState().closeTextTabByChannel("c");
      await later(1200);
      expect(pins.getPins).not.toHaveBeenCalled();
    });

    it("should not try again for the next account", async () => {
      await failedRead();
      useAuthStore.setState({ user: { id: "carol", username: "carol" } as User });
      await later(1200);
      expect(pins.getPins).not.toHaveBeenCalled();
    });

    it("should not try again after a newer read answered", async () => {
      let answer: (value: unknown) => void = () => {};
      // The mock's return type is the settled answer; this one is released by hand.
      pins.getPins.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
      const older = usePinStore.getState().fetchPins("c", "s");
      pins.getPins.mockResolvedValue(pinned);
      await usePinStore.getState().fetchPins("c", "s");
      pins.getPins.mockClear();
      answer(offline);
      await older;
      await later(1200);
      expect(pins.getPins).not.toHaveBeenCalled();
      expect(isPinned()).toBe(true);
    });
  });
});

describe("a pinned message that is deleted", () => {
  const isPinned = (id: string, channel = "c") => usePinStore.getState().isMessagePinned(channel, id);
  const pin = (id: string, channel = "c") =>
    socket("message_pin", { id: "p-" + id, message_id: id, channel_id: channel, ...server.pin(channel, id) });
  const remove = (id: string, channel = "c") =>
    socket("message_delete", { id, channel_id: channel, ...server.remove(channel, id) });

  it("should leave the pins at once, and only that one", async () => {
    await pin("m198");
    await pin("m199");
    await remove("m199");
    expect(isPinned("m199")).toBe(false);
    expect(isPinned("m198")).toBe(true);
  });

  it("should leave the pins when it was deleted while away", async () => {
    await pin("m198");
    await pin("m199");
    server.remove("c", "m199");
    await resyncOpenTabs();
    expect(isPinned("m199")).toBe(false);
    expect(isPinned("m198")).toBe(true);
  });

  it("should leave the pins of a channel whose history is not held", async () => {
    server.create("d", 1);
    await pin("m1", "d");
    await remove("m1", "d");
    expect(isPinned("m1", "d")).toBe(false);
  });

  it("should not come back with a list that was read before the delete", async () => {
    const read = { id: "p", message_id: "m199", channel_id: "c", ...server.pin("c", "m199") };
    let answer: (value: unknown) => void = () => {};
    // The mock's return type is the settled answer; this one is released by hand.
    pins.getPins.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
    const reading = usePinStore.getState().fetchPins("c", "s");
    await remove("m199");
    answer({ success: true, data: [read] });
    await reading;
    expect(isPinned("m199")).toBe(false);
  });

  it("should not touch the pins when the deleted message was not pinned", async () => {
    await pin("m199");
    const before = usePinStore.getState().pins;
    await remove("m198");
    expect(usePinStore.getState().pins).toBe(before);
  });
});

describe("a pinned message that is edited", () => {
  const pinnedText = () => usePinStore.getState().pins.c?.map((p) => p.message.content);
  beforeEach(() => socket("message_pin", {
    id: "p", message_id: "m199", channel_id: "c", message: make("c", 199), ...server.pin("c", "m199"),
  }));

  it("should show the new text among the pins at once", async () => {
    await socket("message_update", server.edit("c", "m199", "v2"));
    expect(pinnedText()).toEqual(["v2"]);
  });

  it("should show the new text among the pins when it was edited while away", async () => {
    server.edit("c", "m199", "v2");
    await resyncOpenTabs();
    expect(pinnedText()).toEqual(["v2"]);
  });

  it("should not go back to an older text whose event comes late", async () => {
    const v2 = server.edit("c", "m199", "v2");
    server.edit("c", "m199", "v3");
    await resyncOpenTabs();
    await socket("message_update", v2);
    expect(pinnedText()).toEqual(["v3"]);
  });

  it("should not touch the pins when another message is edited", async () => {
    const before = usePinStore.getState().pins;
    await socket("message_update", server.edit("c", "m198", "v2"));
    expect(usePinStore.getState().pins).toBe(before);
  });
});

describe("a channel hidden from this user for a while", () => {
  it("should be read again when it comes back", async () => {
    trees.getChannels.mockResolvedValue(tree("c"));
    await useChannelStore.getState().fetchChannels("s");
    trees.getChannels.mockResolvedValue(tree());
    await useChannelStore.getState().fetchChannels("s");
    server.create("c", 201); // not sent to a user who cannot see the channel
    trees.getChannels.mockResolvedValue(tree("c"));
    await useChannelStore.getState().fetchChannels("s");
    await later(50);
    expect(ids()).toContain("m201");
  });

  it("should be read again on the next visit when its server was not on screen", async () => {
    useServerStore.setState({ activeServerId: "other" });
    useChannelStore.getState().refreshServerChannels("s");
    server.create("c", 201);
    await store().fetchMessages("c", "s");
    expect(ids()).toContain("m201");
  });
});

describe("requests and reading", () => {
  it("should ask once per open channel on a reconnect, and read a page only for those on screen", async () => {
    const channels = Array.from({ length: 20 }, (_, n) => "x" + n);
    const panel = (id: string, held: string[]) => ({
      id, activeTabId: held[0], tabs: held.map((c) => ({ id: c, channelId: c, type: "text" as const, label: c, serverInfo: inServer })),
    });
    // A panel keeps ten tabs.
    useUIStore.setState({ panels: { a: panel("a", channels.slice(0, 10)), b: panel("b", channels.slice(10)) }, activePanelId: "a" });
    for (const id of channels) {
      server.create(id, 1, 60);
      await store().fetchMessages(id, "s");
      await store().fetchOlderMessages(id, "s");
      server.create(id, 61);
    }
    api.getMessages.mockClear();
    api.getChanges.mockClear();
    await resyncOpenTabs();
    await later(50);
    expect(api.getChanges).toHaveBeenCalledTimes(20);
    // Names, pictures and file links of the two channels on screen.
    expect(api.getMessages.mock.calls.map((call: unknown[]) => call[1])).toEqual(["x0", "x10"]);
    for (const id of channels) expect(ids(id)).toEqual(server.ids(id));
  });

  it("should not count an own message deleted again in a channel never read", async () => {
    await socket("message_create", server.create("d", 1)[0]);
    const own = server.create("d", 3)[0]; // sent from this account's other device
    await socket("message_create", own);
    expect(useReadStateStore.getState().unreadCounts.d).toBe(1);
    await socket("message_delete", { id: own.id, channel_id: "d", ...server.remove("d", own.id) });
    expect(useReadStateStore.getState().unreadCounts.d).toBe(1);
  });
});

describe("channel badges after a bulk deletion", () => {
  const badges = () => useReadStateStore.getState().unreadCounts;
  const hint = (id: string) => socket("conversation_changed", { channel_id: id, change_seq: server.head });
  /** Longer than the reads are spread over. */
  const settled = () => vi.advanceTimersByTimeAsync(10_000);

  beforeEach(() => {
    vi.useFakeTimers();
    reads.getUnreadCounts.mockReset().mockResolvedValue({ success: true, data: [{ channel_id: "a", unread_count: 2 }] });
    useReadStateStore.setState({ unreadCounts: { a: 9, b: 4 }, channelServerMap: { a: "s", b: "s", c: "s", x: "other" } });
  });
  afterEach(() => {
    resetMarkReadTracking();
    vi.useRealTimers();
  });

  it("should ask once for a server however many of its channels changed", async () => {
    await hint("a");
    await hint("b");
    await settled();
    expect(badges()).toEqual({ a: 2 });
    expect(reads.getUnreadCounts.mock.calls).toEqual([["s"]]);
  });

  it("should not ask for a channel without a badge", async () => {
    await hint("c");
    await settled();
    expect(reads.getUnreadCounts).not.toHaveBeenCalled();
  });

  it("should not paint counts from before the deletion", async () => {
    useReadStateStore.setState({ unreadCounts: {} });
    let answer: (counts: unknown) => void = () => {};
    reads.getUnreadCounts.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const reading = useReadStateStore.getState().fetchUnreadCounts("s");
    await hint("a");
    answer({ success: true, data: [{ channel_id: "a", unread_count: 9 }] });
    await reading;
    await settled();
    expect(badges()).toEqual({ a: 2 });
  });

  it("should not ask for the next account", async () => {
    await hint("a");
    resetMarkReadTracking();
    await settled();
    expect(reads.getUnreadCounts).not.toHaveBeenCalled();
  });
});
