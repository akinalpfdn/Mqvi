/** Who is typing goes by the name the chat shows, in channels and in DMs. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { handleChannelEvent } from "../../hooks/ws/channelEventHandlers";
import { handleDMEvent } from "../../hooks/ws/dmEventHandlers";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useMessageStore } from "../../stores/messageStore";
import type { DMMessage, Message, User, WSMessage } from "../../types";
import DMChatProvider from "../dm/DMChatProvider";
import ChannelChatProvider from "./ChannelChatProvider";
import TypingIndicator from "./TypingIndicator";

const deniz = { user_id: "u1", username: "deniz99", display_name: "Deniz" };
const kinds = {
  channel: {
    view: () => <ChannelChatProvider channelId="c" channelName="c" serverId="s" sendTyping={vi.fn()}><TypingIndicator /></ChannelChatProvider>,
    types: (who: object) => handleChannelEvent({ op: "typing_start", d: { ...who, channel_id: "c" } } as WSMessage),
    sends: (id: string) => useMessageStore.getState().handleMessageCreate(
      { id: "m", channel_id: "c", user_id: id, author: { id, username: "renamed" }, created_at: "2026-01-01T00:00:00Z" } as Message),
  },
  dm: {
    view: () => <DMChatProvider channelId="c" channelName="c" otherUser={null} sendDMTyping={vi.fn()}><TypingIndicator /></DMChatProvider>,
    types: (who: object) => handleDMEvent({ op: "dm_typing_start", d: { ...who, dm_channel_id: "c" } } as WSMessage),
    sends: (id: string) => useDMStore.getState().handleDMMessageCreate(
      { id: "m", dm_channel_id: "c", user_id: id, author: { id, username: "renamed" }, created_at: "2026-01-01T00:00:00Z" } as DMMessage),
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({ user: { id: "me" } as User });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
  useMessageStore.setState({ typingUsers: {} });
  useDMStore.setState({ typingUsers: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each(["channel", "dm"] as const)("should show the display name of who types in a %s", async (kind) => {
  render(kinds[kind].view());
  await act(async () => { await kinds[kind].types(deniz); });
  expect(screen.getByText("Deniz is typing...")).toBeInTheDocument();
});

it.each(["channel", "dm"] as const)("should fall back to the username without a display name in a %s", async (kind) => {
  render(kinds[kind].view());
  await act(async () => { await kinds[kind].types({ user_id: "u1", username: "deniz99" }); });
  expect(screen.getByText("deniz99 is typing...")).toBeInTheDocument();
});

it.each(["channel", "dm"] as const)("should stop once their message arrives in a %s, whatever their name is by then", async (kind) => {
  render(kinds[kind].view());
  await act(async () => { await kinds[kind].types(deniz); });
  act(() => kinds[kind].sends("u1"));
  expect(screen.queryByText(/typing/)).toBeNull();
});

it("should hide a blocked user who types in a channel, member list or not", async () => {
  useBlockStore.setState({ blockedUserIds: ["u1"] });
  render(kinds.channel.view());
  await act(async () => { await kinds.channel.types(deniz); });
  expect(screen.queryByText(/typing/)).toBeNull();
});

it.each(["channel", "dm"] as const)("should count one person once and forget them after five seconds in a %s", async (kind) => {
  render(kinds[kind].view());
  await act(async () => { await kinds[kind].types(deniz); await kinds[kind].types({ ...deniz, display_name: "Deniz A" }); });
  expect(screen.getByText("Deniz A is typing...")).toBeInTheDocument();
  act(() => { vi.advanceTimersByTime(5000); });
  expect(screen.queryByText(/typing/)).toBeNull();
});
