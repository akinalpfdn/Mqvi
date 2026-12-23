/** The open pins panel follows the pins by itself, without its parent drawing it again. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemberWithRoles, Message, PinnedMessage, User } from "../../types";
import { Permissions } from "../../utils/permissions";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
const { getPins, unpinMessage } = vi.hoisted(() => ({ getPins: vi.fn(), unpinMessage: vi.fn() }));
vi.mock("../../api/pins", () => ({ getPins, unpinMessage }));

const { default: PinnedMessages } = await import("./PinnedMessages");
const { useAuthStore } = await import("../../stores/authStore");
const { useMemberStore } = await import("../../stores/memberStore");
const { useMessageStore } = await import("../../stores/messageStore");
const { usePinStore } = await import("../../stores/pinStore");
const { useServerStore } = await import("../../stores/serverStore");

const created_at = "2026-12-23T10:00:00Z";
const pinOf = (id: string) => ({
  id: "p-" + id, message_id: id, channel_id: "c", pinned_by: "bob", created_at, pinned_by_user: null,
  // Only the fields the panel reads.
  message: { id, channel_id: "c", content: id, created_at, author: { id: "bob", username: "bob" } } as unknown as Message,
}) satisfies PinnedMessage;

// Only the fields the panel reads.
const member = (effective_permissions: number) => [{ id: "me", effective_permissions }] as unknown as MemberWithRoles[];

beforeEach(async () => {
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useMemberStore.setState({ membersByServer: { s: member(Permissions.ManageMessages), other: member(0) } });
  unpinMessage.mockReset().mockResolvedValue({ success: true });
  usePinStore.setState(usePinStore.getInitialState());
  useServerStore.setState({ activeServerId: "other" });
  getPins.mockReset().mockResolvedValue({ success: true, data: [pinOf("first"), pinOf("second")] });
  render(<PinnedMessages channelId="c" serverId="s" onClose={vi.fn()} />);
  await screen.findByText("second");
});
afterEach(() => {
  cleanup();
  useMessageStore.getState().invalidateFetchCache();
});

it("should drop a deleted message while it is open", () => {
  act(() => useMessageStore.getState().handleMessageDelete({ id: "second", channel_id: "c" }));
  expect(screen.queryByText("second")).toBeNull();
  expect(screen.getByText("first")).toBeTruthy();
});

it("should drop an unpinned message while it is open", () => {
  act(() => usePinStore.getState().handleMessageUnpin({ message_id: "second", channel_id: "c" }));
  expect(screen.queryByText("second")).toBeNull();
  expect(screen.getByText("first")).toBeTruthy();
});

it("should show an edited message's new text while it is open", () => {
  act(() => useMessageStore.getState().handleMessageUpdate({ ...pinOf("second").message, content: "changed" }));
  expect(screen.queryByText("second")).toBeNull();
  expect(screen.getByText("changed")).toBeTruthy();
});

it("should read and unpin in the channel's own server, not the one selected in the sidebar", async () => {
  await act(async () => { fireEvent.click(screen.getAllByTitle("unpinMessage")[0]); });
  expect(getPins).toHaveBeenCalledWith("s", "c");
  expect(unpinMessage).toHaveBeenCalledWith("s", "c", "first");
});

it("should keep showing the pins while they are read again", async () => {
  getPins.mockReturnValue(new Promise(() => {}));
  act(() => void usePinStore.getState().fetchPins("c", "s"));
  expect(screen.getByText("first")).toBeTruthy();
});
