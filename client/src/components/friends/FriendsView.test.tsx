/**
 * The friends view in the tab layout: no title row (the tab names it), and an empty Online list
 * that says nobody is online — it used to say "No friends yet" to someone with ten friends.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "../../i18n";
import FriendsView from "./FriendsView";
import { useFriendStore } from "../../stores/friendStore";
import type { FriendshipWithUser } from "../../types";

function friend(id: string, status: "online" | "offline"): FriendshipWithUser {
  return {
    id: `f-${id}`,
    status: "accepted",
    created_at: "2026-01-01T00:00:00Z",
    user_id: id,
    username: id,
    display_name: null,
    avatar_url: null,
    user_status: status,
    user_custom_status: null,
  };
}

let isPhone = false;

beforeEach(() => {
  isPhone = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 768px") ? isPhone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  useFriendStore.setState({
    friends: [],
    incoming: [],
    outgoing: [],
    isLoading: false,
    fetchFriends: async () => {},
    fetchRequests: async () => {},
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the friends view", () => {
  it("should say nobody is online, not that there are no friends, when friends are all offline", () => {
    useFriendStore.setState({ friends: [friend("bob", "offline"), friend("carol", "offline")] });

    render(<FriendsView />);

    expect(screen.getByText("None of your friends are online right now")).toBeInTheDocument();
    expect(screen.queryByText("No friends yet")).not.toBeInTheDocument();
  });

  it("should still say there are no friends when there are none", () => {
    render(<FriendsView />);

    expect(screen.getByText("No friends yet")).toBeInTheDocument();
  });

  it("should have no title row above its filters", () => {
    render(<FriendsView />);

    expect(screen.queryByRole("heading", { name: "Friends" })).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeInTheDocument();
  });
});

describe("the friends view on a phone", () => {
  it("should keep Add Friend in view as an icon, not a label that scrolls off", () => {
    isPhone = true;
    render(<FriendsView />);

    const add = screen.getByRole("button", { name: "Add Friend" });
    expect(add).toHaveClass("fv-tab-add-icon");
    expect(add).not.toHaveTextContent("Add Friend");
  });

  it("should label Add Friend on desktop", () => {
    render(<FriendsView />);

    expect(screen.getByRole("button", { name: "Add Friend" })).toHaveTextContent("Add Friend");
  });
});
