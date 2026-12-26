/** The open pins panel of a DM shows what is pinned now, whoever changed it and however that became known. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageLog } from "../../test/messageLog";
import type { DMChannelWithUser, DMMessage, User, WSMessage } from "../../types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
const api = vi.hoisted(() => ({
  getDMMessages: vi.fn(), getDMChanges: vi.fn(), getDMPinnedMessages: vi.fn(), unpinDMMessage: vi.fn(),
  listDMChannels: vi.fn(async () => ({ success: false })), markDMDelivered: vi.fn(async () => ({ success: true })),
}));
vi.mock("../../api/dm", () => api);
vi.mock("../../utils/sounds", () => ({ playNotificationSound: vi.fn() }));

const { default: DMPinnedMessages } = await import("./DMPinnedMessages");
const { handleDMEvent } = await import("../../hooks/ws/dmEventHandlers");
const { resyncOpenTabs } = await import("../../hooks/ws/systemEventHandlers");
const { useAuthStore } = await import("../../stores/authStore");
const { useDMPinStore } = await import("../../stores/dmPinStore");
const { useDMStore } = await import("../../stores/dmStore");
const { useUIStore } = await import("../../stores/uiStore");

const make = (dm: string, n: number) => ({
  // Only the fields the stores and the panel read.
  id: "m" + n, dm_channel_id: dm, user_id: "bob", author: { id: "bob", username: "bob" }, content: "text " + n,
  encryption_version: 0, created_at: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(), reactions: [], is_pinned: false,
}) as unknown as DMMessage;

let server: MessageLog<DMMessage>;
const socket = (op: string, d: unknown) => act(async () => void (await handleDMEvent({ op, d } as WSMessage)));
const shown = () => screen.queryAllByText(/^(text|changed)/).map((element) => element.textContent);
const reconnect = () => act(() => resyncOpenTabs());
const pinEvent = (n: number) => {
  const place = server.pin("d", "m" + n);
  return { dm_channel_id: "d", message: { ...make("d", n), is_pinned: true }, ...place };
};
async function openPanel() {
  render(<DMPinnedMessages channelId="d" onClose={vi.fn()} />);
  await act(async () => {});
}

beforeEach(async () => {
  useDMStore.setState(useDMStore.getInitialState());
  useDMPinStore.setState(useDMPinStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  server = new MessageLog(make);
  api.getDMMessages.mockReset().mockImplementation(async (id: string, before: string | undefined, limit: number) =>
    ({ success: true, data: server.page(id, before, limit) }));
  api.getDMChanges.mockReset().mockImplementation(async (id: string, after: number) =>
    ({ success: true, data: server.changes(id, after) }));
  api.getDMPinnedMessages.mockReset().mockImplementation(async (id: string) => ({ success: true, data: server.pinned(id) }));
  api.unpinDMMessage.mockReset().mockResolvedValue({ success: true });
  server.create("d", 1, 5);
  server.pin("d", "m2");
  server.pin("d", "m4");
  useUIStore.getState().openTab("d", "dm", "Bob");
  await useDMStore.getState().fetchMessages("d");
});
afterEach(() => {
  cleanup();
  useDMStore.getState().invalidateFetchCache();
});

it("should drop a message that is deleted while it is open", async () => {
  await openPanel();
  await socket("dm_message_delete", { id: "m4", dm_channel_id: "d", ...server.remove("d", "m4") });
  expect(shown()).toEqual(["text 2"]);
});

it("should follow what the other participant pins and unpins, newest message first", async () => {
  await openPanel();
  await socket("dm_message_pin", pinEvent(3));
  expect(shown()).toEqual(["text 4", "text 3", "text 2"]);
  await socket("dm_message_unpin", { dm_channel_id: "d", message_id: "m4", ...server.unpin("d", "m4") });
  expect(shown()).toEqual(["text 3", "text 2"]);
});

it("should show the new text of a message that is edited while it is open", async () => {
  await openPanel();
  await socket("dm_message_update", server.edit("d", "m4", "changed"));
  expect(shown()).toEqual(["changed", "text 2"]);
});

it("should catch up with what changed while the connection was gone", async () => {
  await openPanel();
  server.remove("d", "m2");
  server.edit("d", "m4", "changed");
  await reconnect();
  expect(shown()).toEqual(["changed"]);
  server.pin("d", "m1");
  server.unpin("d", "m4");
  await reconnect();
  expect(shown()).toEqual(["text 1"]);
});

it("should not show a message again that was deleted while the list was being read", async () => {
  const before = server.pinned("d");
  let answer: (value: unknown) => void = () => {};
  api.getDMPinnedMessages.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  await openPanel();
  await socket("dm_message_delete", { id: "m4", dm_channel_id: "d", ...server.remove("d", "m4") });
  await act(async () => answer({ success: true, data: before }));
  expect(shown()).toEqual(["text 2"]);
});

it("should keep a message the server refused to unpin", async () => {
  await openPanel();
  api.unpinDMMessage.mockResolvedValue({ success: false, httpStatus: 403 });
  await act(async () => { fireEvent.click(screen.getAllByTitle("unpinMessage")[0]); });
  expect(shown()).toEqual(["text 4", "text 2"]);
});

it("should not ask for the pins of a DM whose panel was never opened", async () => {
  server.pin("d", "m1");
  await reconnect();
  expect(api.getDMPinnedMessages).not.toHaveBeenCalled();
});

it("should show the pins once they can be read, when the panel was opened without a connection", async () => {
  api.getDMPinnedMessages.mockResolvedValueOnce({ success: false, httpStatus: 0 });
  await openPanel();
  expect(shown()).toEqual([]);
  await reconnect();
  expect(shown()).toEqual(["text 4", "text 2"]);
});

it("should read the pins again when they changed before the first list arrived", async () => {
  const before = server.pinned("d");
  let answer: (value: unknown) => void = () => {};
  api.getDMPinnedMessages.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  await openPanel();
  server.pin("d", "m1");
  await reconnect();
  await act(async () => answer({ success: true, data: before }));
  expect(shown()).toEqual(["text 4", "text 2", "text 1"]);
});

it("should name a mentioned person instead of showing the id", async () => {
  useDMStore.setState({ channels: [{ id: "d", other_user: { id: "b0b", username: "bob", display_name: "Bob" } } as unknown as DMChannelWithUser] });
  api.getDMPinnedMessages.mockResolvedValueOnce({ success: true, data: [{ ...make("d", 9), content: "<@b0b> and <@f00>" }] });
  await openPanel();
  expect(screen.getByText("@Bob and @unknown-user")).toBeInTheDocument();
});
