/** A DM never keeps showing less, or older, than the server holds: from the socket event to the list. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageLog } from "../test/messageLog";
import type { DMMessage, User, WSMessage } from "../types";

const api = vi.hoisted(() => ({
  getDMMessages: vi.fn(), getDMChanges: vi.fn(), listDMChannels: vi.fn(async () => ({ success: false })),
  markDMDelivered: vi.fn(async () => ({ success: true })),
}));
vi.mock("../api/dm", () => api);
vi.mock("../utils/sounds", () => ({ playNotificationSound: vi.fn() }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { dispatchInConversationOrder } from "../hooks/ws/conversationOrder";
import { handleDMEvent } from "../hooks/ws/dmEventHandlers";
import { resyncOpenTabs } from "../hooks/ws/systemEventHandlers";
import { useAuthStore } from "./authStore";
import { useDMStore } from "./dmStore";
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
const later = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  useDMStore.setState(useDMStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  useAuthStore.setState({ user: me });
  useE2EEStore.setState({ initStatus: "noKeys" });
  server = new MessageLog(make);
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
