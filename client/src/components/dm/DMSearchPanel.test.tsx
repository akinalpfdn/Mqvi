import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as cache from "../../crypto/keyStorage";
import { useAuthStore } from "../../stores/authStore";
import { useUIStore } from "../../stores/uiStore";
import { useDMStore } from "../../stores/dmStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { handleBack } from "../../utils/backStack";
import type { DMChannelWithUser, DMMessage, User } from "../../types";
import DMSearchPanel from "./DMSearchPanel";

const search = vi.fn();
const close = vi.fn();
const channel = (encrypted: boolean) => ({ id: "d", e2ee_enabled: encrypted } as DMChannelWithUser);
const result = (id: string) => ({
  total_count: 1, messages: [{ id, content: id, created_at: "2026-12-13T15:00:00Z" } as DMMessage],
});
async function type(value: string) {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  await act(async () => vi.advanceTimersByTimeAsync(300));
}

beforeEach(() => {
  vi.useFakeTimers();
  useUIStore.setState({ singleConversation: true });
  useAuthStore.setState({ user: { id: "me" } as User });
  useDMStore.setState({ channels: [channel(false)], searchMessages: search, scrollToMessageId: null });
  useE2EEStore.setState({ initStatus: "uninitialized" });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("shows only the search field on phone until a query is entered and removes results on clear", async () => {
  search.mockResolvedValueOnce(result("match"));
  const { container } = render(<DMSearchPanel channelId="d" onClose={close} />);
  const field = screen.getByRole("searchbox");
  expect(container.querySelector(".search-results")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  await type("match");
  expect(screen.getByText("match")).toBeInTheDocument();
  await type("  ");
  expect(container.querySelector(".dm-search-matches")).toBeNull();
  expect(field).toHaveFocus();
  expect(search).toHaveBeenCalledOnce();
});

it("retains the desktop search prompt", () => {
  useUIStore.setState({ singleConversation: false });
  render(<DMSearchPanel channelId="d" onClose={close} />);
  expect(screen.getByRole("status")).toHaveTextContent("Start typing to search");
});

it("keeps encrypted and unknown DM queries off the server even before keys are ready", async () => {
  const local = vi.spyOn(cache, "searchCachedDMMessages").mockResolvedValue([
    { messageId: "hit", channelId: "d", dmChannelId: "d", content: "private", timestamp: 10000 },
  ]);
  useDMStore.setState({ channels: [] });
  render(<DMSearchPanel channelId="d" onClose={close} />);
  await type("unknown");
  act(() => useDMStore.setState({ channels: [channel(true)] }));
  await type("private");
  expect(local).not.toHaveBeenCalled();
  act(() => useE2EEStore.setState({ initStatus: "ready" }));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(local).toHaveBeenCalledWith("d", "private");
  expect(search).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("private"));
  expect(useDMStore.getState().scrollToMessageId).toBe("hit");
  expect(close).toHaveBeenCalledOnce();
});

it("discards outdated results and cancels queued work on exit", async () => {
  let complete: (page: ReturnType<typeof result>) => void;
  search.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  search.mockResolvedValueOnce(result("latest"));
  const { unmount } = render(<DMSearchPanel channelId="d" onClose={close} />);
  expect(screen.getByRole("searchbox")).toHaveFocus();
  await type("first");
  await type("latest");
  await act(async () => complete(result("first")));
  expect(screen.getByText("latest")).toBeInTheDocument();
  expect(screen.queryByText("first")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "cancel" } });
  act(() => { handleBack(); });
  expect(close).toHaveBeenCalledOnce();
  unmount();
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(search).toHaveBeenCalledTimes(2);
});

it("paginates plain results and distinguishes network errors from zero matches", async () => {
  search.mockResolvedValueOnce({ ...result("one"), total_count: 26 }).mockResolvedValueOnce(null);
  render(<DMSearchPanel channelId="d" onClose={close} />);
  await type("one");
  fireEvent.click(screen.getByText("Next"));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(search).toHaveBeenLastCalledWith("d", "one", 25, 25);
  expect(screen.getByText("Search failed. Try again.")).toBeInTheDocument();
});

it("should name a mentioned person in a found message", async () => {
  useDMStore.setState({ channels: [{ ...channel(false), other_user: { id: "b0b", username: "bob", display_name: "Bob" } } as DMChannelWithUser] });
  search.mockResolvedValueOnce({ total_count: 1, messages: [{ id: "x", content: "<@b0b> hello", created_at: "2026-12-13T15:00:00Z" } as DMMessage] });
  render(<DMSearchPanel channelId="d" onClose={close} />);
  await type("zzz");
  expect(screen.getByText("@Bob hello")).toBeInTheDocument();
});
