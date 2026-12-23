/** The open pins panel follows the pins by itself, without its parent drawing it again. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Message, PinnedMessage } from "../../types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
const getPins = vi.hoisted(() => vi.fn());
vi.mock("../../api/pins", () => ({ getPins }));

const { default: PinnedMessages } = await import("./PinnedMessages");
const { useMessageStore } = await import("../../stores/messageStore");
const { usePinStore } = await import("../../stores/pinStore");
const { useServerStore } = await import("../../stores/serverStore");

const created_at = "2026-12-23T10:00:00Z";
const pinOf = (id: string) => ({
  id: "p-" + id, message_id: id, channel_id: "c", pinned_by: "bob", created_at, pinned_by_user: null,
  // Only the fields the panel reads.
  message: { id, channel_id: "c", content: id, created_at, author: { id: "bob", username: "bob" } } as unknown as Message,
}) satisfies PinnedMessage;

beforeEach(async () => {
  usePinStore.setState(usePinStore.getInitialState());
  useServerStore.setState({ activeServerId: "s" });
  getPins.mockReset().mockResolvedValue({ success: true, data: [pinOf("first"), pinOf("second")] });
  render(<PinnedMessages channelId="c" onClose={vi.fn()} />);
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
