/** A mention reads as a name wherever a group's message is shown on one line. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import type { JoinedGroup } from "../../api/groupDM";
import * as chat from "../../api/groupChat";
import { ChatContext, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import type { User } from "../../types";
import { identityToUser } from "../../utils/identityUser";
import ReplyBar from "../chat/ReplyBar";
import GroupRow from "./GroupRow";
import GroupSearch from "./GroupSearch";

vi.mock("../../api/groupChat", () => ({ groupHistory: vi.fn(), sendGroupMessage: vi.fn(), updateGroupMessage: vi.fn() }));

const can = { user_id: "c1", username: "can", display_name: null, avatar_url: null };
const text = "<@d1> are you <@gone> coming";
const entry: JoinedGroup = {
  id: "g", name: "Weekend", membership_id: "m", revision: 1,
  last_message: { author_name: "Can", seq: 2, user_id: "c1", kind: "message", content: text, created_at: "2026-12-25T10:00:00Z",
    mentions: [{ id: "d1", username: "deniz99", display_name: "Deniz" }] },
};
const inChat = (children: React.ReactNode) => {
  const members = [{ id: "d1", username: "deniz99", display_name: "Deniz" }];
  return <ChatContext.Provider value={{ mode: "group", members } as unknown as ChatContextValue}>{children}</ChatContext.Provider>;
};

beforeEach(() => {
  useAuthStore.setState({ user: { id: "me" } as User });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("should name who the last message mentions in the chat list", () => {
  render(<GroupRow entry={entry} time="10:00" />);
  expect(screen.getByText("Can · @Deniz are you @unknown-user coming")).toBeInTheDocument();
});

it("should never show a raw id when the server sends no mentions", () => {
  render(<GroupRow entry={{ ...entry, last_message: { ...entry.last_message!, mentions: undefined } }} time="10:00" />);
  expect(screen.getByText("Can · @unknown-user are you @unknown-user coming")).toBeInTheDocument();
});

it("should name who a found message mentions", async () => {
  vi.useFakeTimers();
  vi.mocked(chat.groupHistory).mockResolvedValue({ success: true, data: { membership_id: "m", more: false, receipts: [], messages: [{
    id: "x", user_id: "c1", author: can, group_id: "g", seq: 2, kind: "message", content: text,
    created_at: "2026-12-25T10:00:00Z", attachments: [], reactions: [], pinned: false,
  }] } });
  render(inChat(<GroupSearch entry={entry} initial="" pins close={vi.fn()} jump={vi.fn()} />));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(screen.getByText("@Deniz are you @unknown-user coming")).toBeInTheDocument();
});

it("should name who the message being answered mentions", () => {
  const message = { id: "x", content: text, author: identityToUser(can) } as ChatMessage;
  render(inChat(<ReplyBar message={message} onCancel={vi.fn()} />));
  expect(screen.getByText("@Deniz are you @unknown-user coming")).toBeInTheDocument();
});
