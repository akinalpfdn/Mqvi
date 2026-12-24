/** A DM never keeps showing less, or older, than the server holds: from the socket event to the list. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageLog } from "../test/messageLog";
import type { DMChannelWithUser, DMMessage, User, WSMessage } from "../types";

const api = vi.hoisted(() => ({
  getDMMessages: vi.fn(), getDMChanges: vi.fn(), listDMChannels: vi.fn(),
  markDMDelivered: vi.fn(async () => ({ success: true })), markDMsDeliveredLatest: vi.fn(async () => ({ success: true })),
}));
vi.mock("../api/dm", () => api);
vi.mock("../utils/sounds", () => ({ playNotificationSound: vi.fn() }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { dispatchInConversationOrder } from "../hooks/ws/conversationOrder";
import { handleDMEvent } from "../hooks/ws/dmEventHandlers";
import { resyncOpenTabs } from "../hooks/ws/systemEventHandlers";
import { useAuthStore } from "./authStore";
import { useDMStore } from "./dmStore";
import { dmSync } from "./dmSync";
import { useE2EEStore } from "./e2eeStore";
import { useUIStore } from "./uiStore";

const me = { id: "me", username: "me" } as User;
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const make = (dm: string, n: number) =>
  // Only the fields the stores read. Every third message is this account's own.
  ({ id: "m" + n, dm_channel_id: dm, user_id: n % 3 ? "bob" : "me", content: "v1", encryption_version: 0, created_at: at(n), reactions: [], is_pinned: false }) as unknown as DMMessage;

let server: MessageLog<DMMessage>;
const socket = (op: string, d: unknown) =>
  dispatchInConversationOrder({ op, d } as WSMessage, async (msg) => void (await handleDMEvent(msg)));
const rows = () => useDMStore.getState().messagesByChannel.d ?? [];
const ids = () => rows().map((m) => m.id);
const row = (id: string) => rows().find((m) => m.id === id);
/** The list as the server has it now. */
const inbox = (...unread: [dm: string, count: number][]) => unread.map(([id, unread_count]) => {
  const last = server.all(id).at(-1);
  // Only the fields the stores read.
  return {
    id, other_user: { id: "bob" }, unread_count, last_message_at: last?.created_at ?? null,
    ...(last ? { last_message: { id: last.id, user_id: last.user_id, edited_at: last.edited_at, kind: "text", content: last.content } } : {}),
  } as unknown as DMChannelWithUser;
});
const listed = (id = "d") => useDMStore.getState().channels.find((dm) => dm.id === id);
const later = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  useDMStore.setState(useDMStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  useAuthStore.setState({ user: me });
  useE2EEStore.setState({ initStatus: "noKeys" });
  server = new MessageLog(make);
  api.listDMChannels.mockReset().mockResolvedValue({ success: false });
  api.getDMMessages.mockReset().mockImplementation(async (id: string, before: string | undefined, limit: number) =>
    ({ success: true, data: server.page(id, before, limit) }));
  api.getDMChanges.mockReset().mockImplementation(async (id: string, after: number) =>
    ({ success: true, data: server.changes(id, after) }));
  server.create("d", 1, 200);
  useUIStore.getState().openTab("d", "dm", "Bob");
  await useDMStore.getState().fetchMessages("d");
});

afterEach(() => useDMStore.getState().invalidateFetchCache());

describe("DM histories", () => {
  it("should notice a message whose event never came at the next one", async () => {
    const [, m202] = server.create("d", 201, 202);
    await socket("dm_message_create", m202);
    await later();
    expect(ids()).toEqual(server.ids("d").slice(-52));
  });

  it("should notice a message whose event could not be handled", async () => {
    const [m201, m202] = server.create("d", 201, 202);
    await dispatchInConversationOrder({ op: "dm_message_create", d: m201 } as WSMessage, async () => { throw new Error("boom"); });
    await socket("dm_message_create", m202);
    await later();
    expect(ids()).toEqual(server.ids("d").slice(-52));
  });

  it("should bring edits and deletes missed offline to loaded scrollback", async () => {
    for (let i = 0; i < 3; i++) await useDMStore.getState().fetchOlderMessages("d");
    expect(ids()).toHaveLength(200);
    server.edit("d", "m10", "v2");
    server.remove("d", "m20");
    await resyncOpenTabs();
    expect(ids()).toEqual(server.ids("d"));
    expect(row("m10")?.content).toBe("v2");
  });

  it("should apply a bulk change it was only told about", async () => {
    server.remove("d", "m190");
    server.remove("d", "m191");
    await socket("conversation_changed", { dm_channel_id: "d", change_seq: server.head });
    await later();
    expect(ids()).toEqual(server.ids("d").slice(-48));
  });

  it("should keep the double tick of an own message that is edited", async () => {
    await socket("dm_delivered", { dm_channel_id: "d", message_id: "m200", created_at: at(200) });
    expect(row("m198")?.delivered).toBe(true);
    await socket("dm_message_update", server.edit("d", "m198", "v2"));
    expect(row("m198")).toMatchObject({ content: "v2", delivered: true });
  });

  it("should follow pins without asking", async () => {
    await socket("dm_message_pin", { dm_channel_id: "d", message: { id: "m199" }, ...server.pin("d", "m199") });
    expect(row("m199")?.is_pinned).toBe(true);
    await socket("dm_message_create", server.create("d", 201)[0]);
    await later();
    expect(api.getDMChanges).not.toHaveBeenCalled();
  });
});

describe("the DM list after a bulk deletion", () => {
  const purge = async (dm: string, ...deleted: string[]) => {
    for (const id of deleted) server.remove(dm, id);
    await socket("conversation_changed", { dm_channel_id: dm, change_seq: server.head });
  };

  it("should show the newest message left and the lower count when the DM was never opened", async () => {
    server.create("e", 1, 5);
    useDMStore.setState({ channels: inbox(["d", 0], ["e", 4]), dmUnreadCounts: { e: 4 } });
    api.listDMChannels.mockImplementation(async () => ({ success: true, data: inbox(["d", 0], ["e", 1]) }));
    await purge("e", "m4", "m5");
    await later(0);
    expect(listed("e")?.last_message?.id).toBe("m3");
    expect(useDMStore.getState().dmUnreadCounts).toEqual({ e: 1 });
  });

  it("should follow the rows without asking again when the list cannot be read", async () => {
    useDMStore.setState({ channels: inbox(["d", 0]) });
    vi.useFakeTimers();
    try {
      await purge("d", "m199", "m200");
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    expect(listed()).toMatchObject({ last_message: { id: "m198" }, last_message_at: at(198) });
    expect(dmSync.isBehind("d")).toBe(false);
    expect(api.getDMChanges).toHaveBeenCalledTimes(1);
    expect(api.getDMMessages).toHaveBeenCalledTimes(1);
  });

  it("should show no preview when nothing is left", async () => {
    server.create("e", 1, 2);
    useUIStore.getState().openTab("e", "dm", "Bob");
    await useDMStore.getState().fetchMessages("e");
    useDMStore.setState({ channels: inbox(["e", 0]) });
    await purge("e", "m1", "m2");
    await later();
    expect(listed("e")).toMatchObject({ last_message: undefined, last_message_at: null });
    expect(dmSync.isBehind("e")).toBe(false);
  });
});

describe("the DM list after a missed event", () => {
  it("should show an edit a read brought", async () => {
    useDMStore.setState({ channels: inbox(["d", 0]) });
    server.edit("d", "m200", "v2", at(300));
    await dmSync.readLatest("d");
    expect(listed()?.last_message).toMatchObject({ id: "m200", content: "v2" });
    expect(dmSync.isBehind("d")).toBe(false);
  });

  it("should show a newer message a read brought", async () => {
    useDMStore.setState({ channels: inbox(["d", 0]) });
    server.create("d", 201);
    await dmSync.readLatest("d");
    expect(listed()?.last_message?.id).toBe("m201");
  });

  it("should keep a preview newer than the rows, and read again", async () => {
    server.create("d", 201);
    const [newer] = inbox(["d", 0]);
    useDMStore.setState({ channels: [newer] });
    api.getDMChanges.mockResolvedValueOnce({
      success: true, data: { created: [], edited: [], deleted: [], seq: 200, has_more: false, complete: true },
    });
    await dmSync.readLatest("d");
    expect(listed()?.last_message?.id).toBe("m201");
    expect(dmSync.isBehind("d")).toBe(true);
    await later(1300);
    expect(ids().at(-1)).toBe("m201");
    expect(dmSync.isBehind("d")).toBe(false);
  });
});
