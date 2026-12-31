/** A message this user sent stays on screen even if the conversation's history could not be read yet. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../hooks/useChatContext";
import type { DMMessage, Message, User } from "../../types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
const history = vi.hoisted(() => vi.fn());
vi.mock("../../api/messages", () => ({ getMessages: history }));
vi.mock("../../api/dm", () => ({ getDMMessages: history }));
vi.mock("./Message", () => ({
  default: ({ message }: { message: ChatMessage }) => <div data-testid="row">{message.content}</div>,
}));

const { default: MessageList } = await import("./MessageList");
const { default: ChannelChatProvider } = await import("./ChannelChatProvider");
const { default: DMChatProvider } = await import("../dm/DMChatProvider");
const { useAuthStore } = await import("../../stores/authStore");
const { useDMStore } = await import("../../stores/dmStore");
const { useMessageStore } = await import("../../stores/messageStore");
const { useUIStore } = await import("../../stores/uiStore");

const created_at = "2026-12-23T10:00:00Z";
const rows = () => screen.queryAllByTestId("row").map((r) => r.textContent);
const base = { created_at, encryption_version: 0, reactions: [], attachments: [] };

// Only the fields the stores and the list read.
const kinds = [
  {
    kind: "channel",
    chat: () => <ChannelChatProvider channelId="c" channelName="c" serverId="s" sendTyping={vi.fn()}><MessageList /></ChannelChatProvider>,
    arrive: (id: string, user_id: string) => useMessageStore.getState().handleMessageCreate(
      { ...base, id, content: id, user_id, channel_id: "c", author: { id: user_id } } as unknown as Message),
    tab: "text" as const,
  },
  {
    kind: "DM",
    chat: () => <DMChatProvider channelId="c" channelName="c" otherUser={null} sendDMTyping={vi.fn()}><MessageList /></DMChatProvider>,
    arrive: (id: string, user_id: string) => useDMStore.getState().handleDMMessageCreate(
      { ...base, id, content: id, user_id, dm_channel_id: "c", author: { id: user_id } } as unknown as DMMessage),
    tab: "dm" as const,
  },
];

beforeEach(() => {
  history.mockReset().mockResolvedValue({ success: false, httpStatus: 400 });
  useUIStore.setState(useUIStore.getInitialState());
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as never;
});
afterEach(() => {
  cleanup();
  useMessageStore.getState().invalidateFetchCache();
  useDMStore.getState().invalidateFetchCache();
});

it("should send to the server the message was written for, also when another one is open by the time it goes", async () => {
  const { useServerStore } = await import("../../stores/serverStore");
  const { useChatContext } = await import("../../hooks/useChatContext");
  const send = vi.fn(async () => true);
  const before = useMessageStore.getState();
  useMessageStore.setState({ sendMessage: send });
  useServerStore.setState({ activeServerId: "written-for" });
  let context!: ReturnType<typeof useChatContext>;
  function Field() {
    const now = useChatContext();
    useEffect(() => { context ??= now; });
    return null;
  }
  render(<ChannelChatProvider channelId="c" channelName="c" sendTyping={vi.fn()}><Field /></ChannelChatProvider>);
  act(() => useServerStore.setState({ activeServerId: "opened-since" }));
  await context.sendMessage("hi");
  expect(send).toHaveBeenCalledWith("c", "hi", undefined, undefined, "written-for", undefined);
  useMessageStore.setState(before);
  useServerStore.setState({ activeServerId: null });
});

describe.each(kinds)("a $kind whose history could not be read", ({ chat, arrive, tab }) => {
  beforeEach(async () => {
    useUIStore.getState().openTab("c", tab, "c");
    render(chat());
    await screen.findByText("messagesLoadFailed");
  });

  it("should keep showing the user's own sent message, and say others may be missing", () => {
    act(() => arrive("mine", "me"));
    expect(rows()).toEqual(["mine"]);
    expect(screen.getByText("messagesMayBeMissing")).toBeTruthy();
  });

  it("should not show somebody else's live message as the history", () => {
    act(() => arrive("theirs", "bob"));
    expect(rows()).toEqual([]);
    expect(screen.getByText("messagesLoadFailed")).toBeTruthy();
  });

  it("should show the whole history after a retry that succeeds", async () => {
    act(() => arrive("mine", "me"));
    const page = ["theirs", "mine"].map((id) => ({ ...base, id, content: id, user_id: "bob", author: { id: "bob" } }));
    history.mockResolvedValue({ success: true, data: { messages: page, has_more: false } });
    await act(async () => { fireEvent.click(screen.getByText("common:errorRetry")); });
    expect(rows()).toEqual(["theirs", "mine"]);
    expect(screen.queryByText("messagesMayBeMissing")).toBeNull();
  });
});
