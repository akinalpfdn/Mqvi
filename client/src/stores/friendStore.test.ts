/** Suggestions stay in step with what happens to friends, requests and blocks, wherever it happens. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listFriends: vi.fn(), listRequests: vi.fn(), sendRequest: vi.fn(), acceptRequest: vi.fn(),
  declineRequest: vi.fn(), removeFriend: vi.fn(), listSuggestions: vi.fn(), dismissSuggestion: vi.fn(),
}));
vi.mock("../api/friends", () => api);

import type { FriendshipWithUser, FriendSuggestion, User } from "../types";
import { useAuthStore } from "./authStore";
import { useBlockStore } from "./blockStore";
import { relationTo, useFriendStore } from "./friendStore";

const suggestion = (id: string): FriendSuggestion => ({
  user_id: id, username: id, display_name: null, avatar_url: null, mutual_friends: 1, same_group: false, same_server: false,
});
const row = (id: string, status: "pending" | "accepted" = "pending"): FriendshipWithUser => ({
  id: `r-${id}`, status, created_at: "", user_id: id, username: id, display_name: null, avatar_url: null,
  user_status: "online", user_custom_status: null,
});
const store = () => useFriendStore.getState();
const listed = () => store().suggestions.map((p) => p.user_id);

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  useAuthStore.setState({ user: { id: "me" } as User });
  useFriendStore.setState({ ...useFriendStore.getInitialState(), suggestions: ["a", "b", "c"].map(suggestion) });
});

describe("suggestions", () => {
  it.each([
    ["a request from them", () => store().handleFriendRequestCreate(row("b"))],
    ["a friendship", () => store().handleFriendRequestAccept(row("b", "accepted"))],
    ["a request they declined", () => store().handleFriendRequestDecline({ id: "r-b", user_id: "b" })],
    ["the end of a friendship", () => store().handleFriendRemove({ user_id: "b" })],
    ["a cross on another device", () => store().handleSuggestionDismissed({ user_id: "b" })],
    ["a block by the user", () => useBlockStore.getState().handleUserBlock({ user_id: "me", blocked_user_id: "b" })],
    ["a block by them", () => useBlockStore.getState().handleUserBlock({ user_id: "b", blocked_user_id: "me" })],
  ])("should drop somebody after %s", (_, happen) => {
    happen();
    expect(listed()).toEqual(["a", "c"]);
  });

  it("should drop somebody asked on another device once the lists are read again", async () => {
    api.listFriends.mockResolvedValue({ success: true, data: [row("a", "accepted")] });
    api.listRequests.mockResolvedValue({ success: true, data: { incoming: [], outgoing: [row("b")] } });
    store().handleFriendsChanged();
    await vi.waitFor(() => expect(listed()).toEqual(["c"]));
  });

  it("should not bring back somebody dismissed while the list was being read", async () => {
    let answer!: (value: unknown) => void;
    api.listSuggestions.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const read = store().loadSuggestions();
    store().handleSuggestionDismissed({ user_id: "a" });
    store().handleFriendRequestCreate(row("b"));
    answer({ success: true, data: ["a", "b", "c", "d"].map(suggestion) });
    await read;
    expect(listed()).toEqual(["c", "d"]);
  });

  it("should leave out known people whom an old answer still names", async () => {
    useFriendStore.setState({ outgoing: [row("d")] });
    api.listSuggestions.mockResolvedValue({ success: true, data: ["c", "d"].map(suggestion) });
    await store().loadSuggestions();
    expect(listed()).toEqual(["c"]);
  });

  it("should keep the list when it cannot be read", async () => {
    api.listSuggestions.mockResolvedValue({ success: false, httpStatus: 405 });
    await store().loadSuggestions();
    expect(listed()).toEqual(["a", "b", "c"]);
  });

  it("should be read once, not each time they are shown, until old, used up or cut off", async () => {
    vi.useFakeTimers();
    try {
      api.listSuggestions.mockResolvedValue({ success: true, data: ["a", "b"].map(suggestion) });
      const asked = async () => {
        await store().loadSuggestions();
        return api.listSuggestions.mock.calls.length;
      };
      expect(await asked()).toBe(1);
      vi.advanceTimersByTime(29 * 60_000);
      expect(await asked()).toBe(1);
      vi.advanceTimersByTime(60_000);
      expect(await asked()).toBe(2);
      store().connected();
      expect(await asked()).toBe(3);
      store().handleSuggestionDismissed({ user_id: "a" });
      expect(await asked()).toBe(3);
      store().handleSuggestionDismissed({ user_id: "b" });
      expect(await asked()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("should ask again when the last read failed", async () => {
    api.listSuggestions.mockResolvedValue({ success: false, httpStatus: 0 });
    await store().loadSuggestions();
    await store().loadSuggestions();
    expect(api.listSuggestions).toHaveBeenCalledTimes(2);
  });

  it("should give nothing to the next account", async () => {
    let answer!: (value: unknown) => void;
    api.listSuggestions.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const read = store().loadSuggestions();
    useAuthStore.setState({ user: { id: "other" } as User });
    answer({ success: true, data: [suggestion("z")] });
    await read;
    expect(listed()).not.toContain("z");
  });
});

describe("adding somebody from the list", () => {
  it("should keep their row, also when the socket tells of the request before the answer", async () => {
    api.sendRequest.mockImplementation(async () => {
      api.listFriends.mockResolvedValue({ success: true, data: [] });
      api.listRequests.mockResolvedValue({ success: true, data: { incoming: [], outgoing: [row("b")] } });
      await store().fetchRequests();
      return { success: true, data: row("b") };
    });
    await store().addSuggested(suggestion("b"));
    expect(listed()).toEqual(["a", "b", "c"]);
    expect(relationTo(store(), { user_id: "b", relation: "none" })).toBe("outgoing");
  });

  it("should offer them again when the request could not be sent", async () => {
    api.sendRequest.mockResolvedValue({ success: false });
    await store().addSuggested(suggestion("b"));
    store().handleFriendRequestCreate(row("b"));
    expect(listed()).toEqual(["a", "c"]);
  });

  it("should drop somebody who is no longer there", async () => {
    api.sendRequest.mockResolvedValue({ success: false, code: "friend_user_not_found" });
    await store().addSuggested(suggestion("b"));
    expect(listed()).toEqual(["a", "c"]);
  });
});

describe("the cross", () => {
  it("should take the row away before the server answers", async () => {
    api.dismissSuggestion.mockResolvedValue({ success: true });
    const done = store().dismissSuggestion("b");
    expect(listed()).toEqual(["a", "c"]);
    expect(await done).toBe(true);
    expect(listed()).toEqual(["a", "c"]);
  });

  it("should put the row back in its place when the server did not take it", async () => {
    api.dismissSuggestion.mockResolvedValue({ success: false, httpStatus: 0 });
    expect(await store().dismissSuggestion("b")).toBe(false);
    expect(listed()).toEqual(["a", "b", "c"]);
  });
});

describe("a request from somebody who is a friend here", () => {
  beforeEach(() => useFriendStore.setState({ friends: [row("x", "accepted")] }));

  it("should not stand as a request nobody can accept when it came late", async () => {
    api.listFriends.mockResolvedValue({ success: true, data: [row("x", "accepted")] });
    api.listRequests.mockResolvedValue({ success: true, data: { incoming: [], outgoing: [] } });
    store().handleFriendRequestCreate(row("x"));
    await vi.waitFor(() => expect(store().requestsLoaded).toBe(true));
    expect(store().incoming).toEqual([]);
    expect(store().friends).toHaveLength(1);
  });

  it("should stand when the friendship ended without this device hearing of it", async () => {
    api.listFriends.mockResolvedValue({ success: true, data: [] });
    api.listRequests.mockResolvedValue({ success: true, data: { incoming: [row("x")], outgoing: [] } });
    store().handleFriendRequestCreate(row("x"));
    await vi.waitFor(() => expect(store().incoming).toHaveLength(1));
    expect(store().friends).toEqual([]);
  });
});

describe("what somebody is to the user", () => {
  it("should follow the lists, and the search's word while they are missing or could not be read", () => {
    const found = { user_id: "x", relation: "outgoing" as const };
    expect(relationTo(store(), found)).toBe("outgoing");
    useFriendStore.setState({ friendsLoaded: true });
    expect(relationTo(store(), found)).toBe("outgoing");
    useFriendStore.setState({ requestsLoaded: true });
    expect(relationTo(store(), found)).toBe("none");
    useFriendStore.setState({ requestsFailed: true });
    expect(relationTo(store(), found)).toBe("outgoing");
    useFriendStore.setState({ friends: [row("x", "accepted")] });
    expect(relationTo(store(), found)).toBe("friend");
  });
});

it("should show loading only until the lists were read once", async () => {
  api.listFriends.mockResolvedValue({ success: true, data: [] });
  const first = store().fetchFriends();
  expect(store().isLoading).toBe(true);
  await first;
  const second = store().fetchFriends();
  expect(store().isLoading).toBe(false);
  await second;
});
