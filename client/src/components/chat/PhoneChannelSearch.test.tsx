import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as api from "../../api/search";
import * as cache from "../../crypto/keyStorage";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useMessageStore } from "../../stores/messageStore";
import { useServerStore } from "../../stores/serverStore";
import { useUIStore } from "../../stores/uiStore";
import type { Message, Server, User } from "../../types";
import PhoneChannelSearch from "./PhoneChannelSearch";

const close = vi.fn();
const server = (encrypted: boolean) => ({ id: "s", e2ee_enabled: encrypted } as Server);

async function type(value: string) {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  await act(async () => vi.advanceTimersByTimeAsync(300));
}

beforeEach(() => {
  vi.useFakeTimers();
  useUIStore.setState({ singleConversation: true });
  useAuthStore.setState({ user: { id: "me" } as User });
  useMessageStore.setState({ scrollToMessageId: null });
  useServerStore.setState({ activeServerId: "other", servers: [server(false)] });
  useE2EEStore.setState({ initStatus: "uninitialized" });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: ["hidden"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("keeps chat visible until typing, filters blocked authors and jumps to the selected channel message", async () => {
  const search = vi.spyOn(api, "searchMessages").mockResolvedValue({ success: true, data: {
    messages: [
      { id: "hit", user_id: "visible", content: "our hello", created_at: "2026-12-13" } as Message,
      { id: "blocked", user_id: "hidden", content: "hidden hello", created_at: "2026-12-13" } as Message,
    ], total_count: 2,
  } });
  const { container } = render(<PhoneChannelSearch serverId="s" channelId="c" onClose={close} />);
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(container.querySelector(".search-results")).toBeNull();
  await type("hello");
  expect(search).toHaveBeenCalledWith("s", "hello", "c", 25, 0);
  expect(container.querySelectorAll("mark")).toHaveLength(1);
  await type(" ");
  expect(container.querySelector(".search-results")).toBeNull();
  await type("hello");
  fireEvent.click(screen.getByText("hello"));
  expect(useMessageStore.getState().scrollToMessageId).toBe("hit");
  expect(close).toHaveBeenCalledOnce();
});

it("never sends the query when metadata or keys are missing, and searches encrypted channels locally", async () => {
  const remote = vi.spyOn(api, "searchMessages");
  const local = vi.spyOn(cache, "searchCachedMessages").mockResolvedValue([
    ...Array.from({ length: 26 }, (_, i) => ({ messageId: String(i), senderId: "hidden", channelId: "c",
      dmChannelId: null, content: "private hidden", timestamp: 1234568 })),
    { messageId: "legacy", channelId: "c", dmChannelId: null, content: "private unknown", timestamp: 1234569 },
    { messageId: "m", senderId: "visible", channelId: "c", dmChannelId: null, content: "private", timestamp: 1234567 },
  ]);
  useServerStore.setState({ servers: [] });
  render(<PhoneChannelSearch serverId="s" channelId="c" onClose={close} />);
  await type("unknown");
  act(() => useServerStore.setState({ servers: [server(true)] }));
  expect(screen.getByRole("searchbox")).toHaveValue("");
  await type("private");
  expect(local).not.toHaveBeenCalled();
  act(() => useE2EEStore.setState({ initStatus: "ready" }));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(local).toHaveBeenCalledWith("c", "private");
  expect(screen.getByText("private")).toBeInTheDocument();
  expect(document.querySelectorAll(".dm-search-hit")).toHaveLength(1);
  expect(document.querySelector(".search-pagination")).toBeNull();
  expect(remote).not.toHaveBeenCalled();
});
