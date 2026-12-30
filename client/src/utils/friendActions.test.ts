/** A friend action that did not happen is said, wherever it was pressed. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ sendRequest: vi.fn(), acceptRequest: vi.fn(), declineRequest: vi.fn(), removeFriend: vi.fn() }));
vi.mock("../api/friends", () => api);
vi.mock("../i18n", () => ({ default: { t: (key: string, o?: { username: string }) => o ? `${key}:${o.username}` : key } }));

import { useAuthStore } from "../stores/authStore";
import { useFriendStore } from "../stores/friendStore";
import { useToastStore } from "../stores/toastStore";
import type { User } from "../types";
import { acceptFriend, askFriend, declineFriend, endFriendship } from "./friendActions";

const toasts = () => useToastStore.getState().toasts.map((t) => `${t.type} ${t.message}`);

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  useAuthStore.setState({ user: { id: "me" } as User });
  useFriendStore.setState(useFriendStore.getInitialState(), true);
  useToastStore.setState({ toasts: [] });
});

describe("friend actions", () => {
  it.each([
    ["accept", api.acceptRequest, () => acceptFriend("r")],
    ["decline", api.declineRequest, () => declineFriend("r")],
    ["end", api.removeFriend, () => endFriendship("u")],
  ])("should say when %s failed, and nothing when it worked", async (_, call, act) => {
    call.mockResolvedValue({ success: false, httpStatus: 0 });
    expect(await act()).toBe(false);
    expect(toasts()).toEqual(["error friendActionFailed"]);
    useToastStore.setState({ toasts: [] });
    call.mockResolvedValue({ success: true, data: { user_id: "u" } });
    expect(await act()).toBe(true);
    expect(toasts()).toEqual([]);
  });

  it("should word why a request was refused", async () => {
    api.sendRequest.mockResolvedValue({ success: false, code: "friend_user_not_found" });
    expect(await askFriend("bob")).toBe(false);
    api.sendRequest.mockRejectedValue(new Error("offline"));
    expect(await askFriend("bob")).toBe(false);
    expect(toasts()).toEqual(["error friendErrorNotFound:bob", "error friendActionFailed"]);
  });

  it("should not tell the next account", async () => {
    let answer!: (value: unknown) => void;
    api.removeFriend.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const done = endFriendship("u");
    useAuthStore.setState({ user: { id: "other" } as User });
    answer({ success: false });
    expect(await done).toBe(false);
    expect(toasts()).toEqual([]);
  });
});

// The store's own actions only return the failure, and six components did not look at it.
it("should be used by every component, except the two that show the failure themselves", () => {
  const own = ["PhoneFriends.tsx", "FriendSuggestions.tsx"];
  const sources = import.meta.glob<string>("../components/**/*.tsx", { query: "?raw", import: "default", eager: true });
  const direct = Object.entries(sources).filter(([file, source]) =>
    !file.endsWith(".test.tsx") && !own.some((name) => file.endsWith(name)) && source.includes("useFriendStore") &&
    /\bs\.(sendRequest|acceptRequest|declineRequest|removeFriend)\b|getState\(\)\.(sendRequest|acceptRequest|declineRequest|removeFriend)\(/.test(source));
  expect(Object.keys(sources).length).toBeGreaterThan(100);
  expect(direct.map(([file]) => file)).toEqual([]);
});
