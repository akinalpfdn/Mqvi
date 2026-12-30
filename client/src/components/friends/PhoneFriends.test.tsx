import * as blockApi from "../../api/block";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as api from "../../api/friends";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useFriendStore } from "../../stores/friendStore";
import { useDMStore } from "../../stores/dmStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useUIStore } from "../../stores/uiStore";
import { friendToUser } from "../../utils/friendUser";
import { handleBack } from "../../utils/backStack";
import PhoneFriends, { AddFriendButton } from "./PhoneFriends";

const friend = { id: "f1", user_id: "u", username: "azra", display_name: "Azra", status: "accepted",
  user_status: "online", user_custom_status: null, created_at: "", avatar_url: null } as const;
const request = { ...friend, status: "pending" } as const;
const sent = { ...request, id: "f2", user_id: "v", username: "ali", display_name: "Ali" };

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, "listSuggestions").mockResolvedValue({ success: true, data: [] });
  useAuthStore.setState({ user: { ...friendToUser(friend), id: "me" } });
  useFriendStore.setState(useFriendStore.getInitialState());
  useBlockStore.setState(useBlockStore.getInitialState());
  useDMStore.setState(useDMStore.getInitialState());
  useProfileCardStore.getState().close();
});

function show() {
  useFriendStore.setState({ fetchFriends: vi.fn(), fetchRequests: vi.fn() });
  return render(<PhoneFriends preview={false} />);
}

it("uses the avatar for presence, preserves custom text and skips pending friends", () => {
  useFriendStore.setState({ friends: [friend], outgoing: [sent] });
  show();
  expect(screen.getByRole("button", { name: "Azra" }).querySelector(".status-on")).toBeInTheDocument();
  expect(screen.getByText("@azra")).toBeInTheDocument();
  act(() => useFriendStore.setState({ friends: [{ ...friend, user_custom_status: "Playing music" }] }));
  expect(screen.getByText("Playing music")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: /Requests/ }));
  expect(screen.getByRole("button", { name: "Ali" }).querySelector(".member-status")).toBeNull();
});

it("separates profile, call and DM taps and ignores a late DM after leaving", async () => {
  const call = vi.fn();
  const create = vi.fn(async () => "d1");
  const open = vi.spyOn(useUIStore.getState(), "openTab");
  useDMStore.setState({ createOrGetChannel: create });
  useP2PCallStore.setState({ initiateCall: call });
  useFriendStore.setState({ friends: [friend] });
  const view = show();
  fireEvent.click(screen.getByRole("button", { name: "Azra" }));
  expect(useProfileCardStore.getState().target?.user.id).toBe("u");
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Voice Call" }));
  fireEvent.click(screen.getByRole("button", { name: "Video Call" }));
  expect(call.mock.calls).toEqual([["u", "voice"], ["u", "video"]]);
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Azra"));
  fireEvent.click(screen.getByText("Azra"));
  view.unmount();
  await Promise.resolve();
  expect(create).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

it("keeps a single request and a single friend across socket and HTTP responses", async () => {
  const store = useFriendStore.getState();
  store.handleFriendRequestCreate(request);
  store.handleFriendRequestCreate(request);
  useFriendStore.setState({ outgoing: [sent] });
  vi.spyOn(api, "acceptRequest").mockResolvedValue({ success: true, data: friend });
  vi.spyOn(api, "declineRequest").mockResolvedValue({ success: true, data: { message: "ok" } });
  show();
  fireEvent.click(screen.getByRole("tab", { name: /Requests 1/ }));
  expect(screen.getByText("Ali")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "azra" } });
  expect(screen.queryByText("Ali")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    store.handleFriendRequestAccept(friend);
  });
  expect(useFriendStore.getState().incoming).toEqual([]);
  expect(useFriendStore.getState().friends).toEqual([friend]);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Cancel/ })); });
  expect(api.declineRequest).toHaveBeenCalledWith("f2");
  expect(useFriendStore.getState().outgoing).toEqual([]);
});

it("declines incoming requests and clears the badge on a block even during refresh", async () => {
  const store = useFriendStore.getState();
  store.handleFriendRequestCreate(request);
  vi.spyOn(api, "declineRequest").mockResolvedValue({ success: true, data: { message: "ok" } });
  show();
  fireEvent.click(screen.getByRole("tab", { name: /Requests/ }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Decline" })); });
  expect(useFriendStore.getState().incoming).toEqual([]);
  vi.spyOn(api, "listRequests").mockResolvedValue({ success: true, data: { incoming: [request], outgoing: [] } });
  await act(async () => {
    store.handleFriendRequestCreate(request);
    const refresh = store.fetchRequests();
    useBlockStore.getState().handleUserBlock({ user_id: "me", blocked_user_id: "u" });
    await refresh;
  });
  expect(useFriendStore.getState().incoming).toEqual([]);
  expect(screen.queryByText("Azra")).toBeNull();
});

it("opens the existing request form in a dismissible sheet", () => {
  render(<AddFriendButton />);
  fireEvent.click(screen.getByRole("button", { name: "Add Friend" }));
  expect(screen.getByRole("combobox").closest(".mobile-bottom-sheet.open")).toBeTruthy();
  act(() => { handleBack(); });
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("combines a cold block list with live changes and preserves unrelated friends", async () => {
  vi.spyOn(blockApi, "listBlocked").mockResolvedValue({ success: true, data: [friend, { ...friend, user_id: "old" }] });
  vi.spyOn(api, "listFriends").mockResolvedValue({ success: true, data: [friend, { ...friend, user_id: "new" }] });
  const blocks = useBlockStore.getState();
  const pending = [blocks.fetchBlocked(), useFriendStore.getState().fetchFriends()];
  blocks.handleUserUnblock({ user_id: "me", unblocked_user_id: "u" });
  blocks.handleUserBlock({ user_id: "me", blocked_user_id: "new" });
  await Promise.all(pending);
  expect(useBlockStore.getState()).toMatchObject({ hasLoaded: true, blockedUserIds: ["old", "new"] });
  expect(useFriendStore.getState().friends).toEqual([friend]);
});
