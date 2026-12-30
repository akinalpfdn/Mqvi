/** Adding a friend: people found while typing, and people the user may know. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listFriends: vi.fn(), listRequests: vi.fn(), sendRequest: vi.fn(), acceptRequest: vi.fn(),
  declineRequest: vi.fn(), removeFriend: vi.fn(), listSuggestions: vi.fn(), dismissSuggestion: vi.fn(), searchPeople: vi.fn(),
}));
vi.mock("../../api/friends", () => api);

import i18n from "../../i18n";
import { handleSystemEvent } from "../../hooks/ws/systemEventHandlers";
import type { WSHandlerContext } from "../../hooks/ws/types";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useFriendStore } from "../../stores/friendStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import { useToastStore } from "../../stores/toastStore";
import type { FoundPerson, FriendshipWithUser, FriendSuggestion, User, WSMessage } from "../../types";
import FriendRequestForm from "./FriendRequestForm";
import FriendsView from "./FriendsView";
import PhoneFriends from "./PhoneFriends";

const person = (id: string, name: string, over: Partial<FoundPerson> = {}): FoundPerson =>
  ({ user_id: id, username: id, display_name: name, avatar_url: null, relation: "none", ...over });
const suggestion = (id: string, name: string, over: Partial<FriendSuggestion> = {}): FriendSuggestion =>
  ({ user_id: id, username: id, display_name: name, avatar_url: null, mutual_friends: 0, same_group: false, same_server: false, ...over });
const row = (id: string, status: "pending" | "accepted" = "pending"): FriendshipWithUser => ({
  id: `r-${id}`, status, created_at: "", user_id: id, username: id, display_name: null, avatar_url: null,
  user_status: "online", user_custom_status: null,
});
const ok = <T,>(data: T) => ({ success: true, data, httpStatus: 200 });
const receive = (op: string, d?: unknown) => act(async () => { await handleSystemEvent({ op, d } as WSMessage, {} as WSHandlerContext, () => {}); });

const field = () => screen.getByRole("combobox");
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const wait = (ms = 200) => act(() => vi.advanceTimersByTimeAsync(ms));
const search = async (text: string) => { type(text); await wait(); };
const press = (key: string) => act(async () => { fireEvent.keyDown(field(), { key }); });
const options = () => screen.queryAllByRole("option").map((o) => o.textContent);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  await i18n.changeLanguage("en");
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listFriends.mockResolvedValue(ok([]));
  api.listRequests.mockResolvedValue(ok({ incoming: [], outgoing: [] }));
  api.listSuggestions.mockResolvedValue(ok([]));
  api.sendRequest.mockImplementation(async (username: string) => ok(row(username)));
  useAuthStore.setState({ user: { id: "me" } as User });
  useFriendStore.setState(useFriendStore.getInitialState(), true);
  useBlockStore.setState(useBlockStore.getInitialState(), true);
  useToastStore.setState({ toasts: [] });
  useProfileCardStore.getState().close();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("finding people while typing", () => {
  it("should ask from two letters, once the typing rests", async () => {
    api.searchPeople.mockResolvedValue(ok([person("sule", "Şule")]));
    render(<FriendRequestForm />);
    await search("s");
    expect(api.searchPeople).not.toHaveBeenCalled();
    type("su");
    await wait(100);
    type("sul");
    await wait();
    expect(api.searchPeople.mock.calls.map(([text]) => text)).toEqual(["sul"]);
    expect(screen.getByRole("option", { name: /Şule/ })).toBeInTheDocument();
  });

  it("should show the answer to the last question when an earlier one comes later", async () => {
    const answers: Record<string, (value: unknown) => void> = {};
    api.searchPeople.mockImplementation((text: string) => new Promise((resolve) => { answers[text] = resolve; }));
    render(<FriendRequestForm />);
    await search("al");
    await search("ali");
    await act(async () => answers.ali(ok([person("ali", "Ali")])));
    await act(async () => answers.al(ok([person("alp", "Alp")])));
    expect(options()).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Ali/ })).toBeInTheDocument();
  });

  it("should not open the next name on what the last one found", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali")]));
    render(<FriendRequestForm />);
    await search("ali");
    type("");
    type("bo");
    expect(options()).toEqual([]);
  });

  it("should send with one press on the row, and the row should say so", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ayse", "Ayşe Yılmaz")]));
    render(<FriendRequestForm />);
    await search("ayse yil");
    const option = screen.getByRole("option");
    expect(option).toHaveTextContent("Add");
    await act(async () => { fireEvent.click(option); fireEvent.click(option); });
    expect(api.sendRequest.mock.calls).toEqual([["ayse"]]);
    expect(screen.getByRole("option")).toHaveTextContent("Request sent");
    fireEvent.click(screen.getByRole("option"));
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("should open the profile, not send, when the avatar is pressed", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali")]));
    render(<FriendRequestForm />);
    await search("ali");
    fireEvent.click(within(screen.getByRole("option")).getByRole("button", { name: "Ali" }));
    expect(useProfileCardStore.getState().target?.user.id).toBe("ali");
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("should accept the request of somebody who already asked", async () => {
    useFriendStore.setState({ incoming: [row("ali")] });
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali", { relation: "incoming", request_id: "r-ali" })]));
    api.acceptRequest.mockResolvedValue(ok(row("ali", "accepted")));
    render(<FriendRequestForm />);
    await search("ali");
    expect(screen.getByRole("option")).toHaveTextContent("Sent you a request");
    await act(async () => { fireEvent.click(screen.getByRole("option")); });
    expect(api.acceptRequest).toHaveBeenCalledWith("r-ali");
    expect(api.sendRequest).not.toHaveBeenCalled();
    expect(screen.getByRole("option")).toHaveTextContent("Friends");
  });

  it("should move with the arrows, and send the typed text with Enter while no row is chosen", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali"), person("alp", "Alp")]));
    render(<FriendRequestForm />);
    await search("al");
    const chosen = () => screen.queryByRole("option", { selected: true })?.id;
    expect(chosen()).toBeUndefined();
    await press("ArrowDown");
    await press("ArrowDown");
    expect(chosen()).toMatch(/-alp$/);
    expect(field()).toHaveAttribute("aria-activedescendant", chosen());
    await press("Enter");
    expect(api.sendRequest.mock.calls).toEqual([["alp"]]);
    await press("ArrowDown");
    expect(chosen()).toBeUndefined();
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    await press("ArrowUp");
    expect(chosen()).toMatch(/-alp$/);
  });

  it("should forget the chosen row once more is typed", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali")]));
    render(<FriendRequestForm />);
    await search("al");
    await press("ArrowDown");
    type("ali2");
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    await press("Enter");
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("should clear the field with Escape and leave an empty field's Escape to others", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali")]));
    const outside = vi.fn();
    render(<div onKeyDown={outside}><FriendRequestForm /></div>);
    await search("ali");
    await press("Escape");
    expect(field()).toHaveValue("");
    expect(options()).toEqual([]);
    expect(outside).not.toHaveBeenCalled();
    await press("Escape");
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it("should send an exact username with the button though nobody is listed, also typed with @", async () => {
    api.searchPeople.mockResolvedValue(ok([]));
    render(<FriendRequestForm />);
    await search("@hidden");
    expect(screen.getByText(/Nobody was found/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send Request" })); });
    expect(api.sendRequest).toHaveBeenCalledWith("hidden");
    expect(screen.getByRole("status")).toHaveTextContent("Friend request sent to hidden");
  });

  it("should point to the list when a display name was sent as a username", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ayse", "Ayşe Yılmaz")]));
    api.sendRequest.mockResolvedValue({ success: false, code: "friend_user_not_found" });
    render(<FriendRequestForm />);
    await search("Ayşe Yılmaz");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send Request" })); });
    expect(screen.getByRole("status")).toHaveTextContent("Pick the person from the list below");
  });

  it("should hide somebody blocked while the list is open", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali"), person("alp", "Alp")]));
    render(<FriendRequestForm />);
    await search("al");
    act(() => useBlockStore.getState().handleUserBlock({ user_id: "me", blocked_user_id: "ali" }));
    expect(options()).toHaveLength(1);
  });

  it("should say so when the search fails, and nothing at all with a server that has none", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    api.searchPeople.mockResolvedValue({ success: false, httpStatus: 429 });
    render(<FriendRequestForm />);
    await search("al");
    expect(screen.getByRole("status")).toHaveTextContent("Search isn't working right now");
    api.searchPeople.mockResolvedValue({ success: false, httpStatus: 405 });
    await search("ali");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Nobody was found/)).toBeNull();
  });
});

describe("people you may know", () => {
  const known = [
    suggestion("a", "Ayşe", { mutual_friends: 3, same_server: true }),
    suggestion("b", "Bora", { mutual_friends: 1 }),
    suggestion("c", "Can", { same_group: true }),
  ];
  const names = () => screen.queryAllByRole("button", { name: "Add" }).map((b) => b.closest(".friend-suggestion")!.querySelector(".fi-name")!.textContent);

  beforeEach(() => { api.listSuggestions.mockResolvedValue(ok(known)); });

  it("should say why each is there, and give way to what typing finds", async () => {
    api.searchPeople.mockResolvedValue(ok([person("ali", "Ali")]));
    render(<FriendRequestForm />);
    await wait(0);
    expect(names()).toEqual(["Ayşe", "Bora", "Can"]);
    expect(screen.getByText("3 mutual friends · Same server")).toBeInTheDocument();
    expect(screen.getByText("1 mutual friend")).toBeInTheDocument();
    expect(screen.getByText("Same group")).toBeInTheDocument();
    await search("ali");
    expect(screen.queryByText("People you may know")).toBeNull();
    type("");
    expect(names()).toEqual(["Ayşe", "Bora", "Can"]);
  });

  it("should say the request was sent and leave every row in its place", async () => {
    render(<FriendRequestForm />);
    await wait(0);
    api.listRequests.mockResolvedValue(ok({ incoming: [], outgoing: [row("b")] }));
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add" })[1]); });
    await receive("friends_changed");
    const rows = document.querySelectorAll(".friend-suggestion");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent("Request sent");
    expect(rows[1]).not.toHaveAttribute("data-leaving");
  });

  it("should not ask the server each time it is opened, and leave out those asked meanwhile", async () => {
    const first = render(<FriendRequestForm />);
    await wait(0);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add" })[1]); });
    first.unmount();
    render(<FriendRequestForm />);
    await wait(0);
    expect(document.querySelectorAll(".friend-suggestion")).toHaveLength(2);
    expect(names()).toEqual(["Ayşe", "Can"]);
    expect(api.listSuggestions).toHaveBeenCalledTimes(1);
  });

  it("should take a crossed person away after the animation, and say so when the server did not take it", async () => {
    render(<FriendRequestForm />);
    await wait(0);
    api.dismissSuggestion.mockResolvedValue(ok({ message: "" }));
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Don't suggest again" })[1]); });
    expect(api.dismissSuggestion).toHaveBeenCalledWith("b");
    const leaving = document.querySelector(".friend-suggestion[data-leaving]")!;
    expect(leaving).toHaveTextContent("Bora");
    expect(leaving.previousElementSibling).toHaveTextContent("Ayşe");
    // jsdom has no AnimationEvent, so React listens for the prefixed name.
    fireEvent(leaving, new Event("webkitAnimationEnd", { bubbles: true }));
    expect(document.querySelectorAll(".friend-suggestion")).toHaveLength(2);

    api.dismissSuggestion.mockResolvedValue({ success: false, httpStatus: 0 });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Don't suggest again" })[0]); });
    expect(names()).toEqual(["Ayşe", "Can"]);
    expect(document.querySelector("[data-leaving]")).toBeNull();
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  it("should follow a cross on another device and read again after the connection was lost", async () => {
    render(<FriendRequestForm />);
    await wait(0);
    await receive("friend_suggestion_dismissed", { user_id: "a" });
    expect(document.querySelector("[data-leaving]")).toHaveTextContent("Ayşe");
    api.listSuggestions.mockResolvedValue(ok([known[2]]));
    await act(async () => useFriendStore.getState().connected());
    expect([...document.querySelectorAll(".friend-suggestion:not([data-leaving])")].map((r) => r.querySelector(".fi-name")!.textContent)).toEqual(["Can"]);
  });

  it.each([
    ["the friends view", () => <FriendsView />],
    ["the phone's list", () => <PhoneFriends preview={false} />],
  ])("should be on the empty list of %s, and only there", async (_, view) => {
    render(view());
    await wait(0);
    expect(names()).toEqual(["Ayşe", "Bora", "Can"]);
    await act(async () => useFriendStore.getState().handleFriendRequestAccept(row("x", "accepted")));
    expect(screen.queryByText("People you may know")).toBeNull();
  });

  it("should not ask for suggestions while it is not known whether there are friends", async () => {
    api.listFriends.mockResolvedValue({ success: false, httpStatus: 0 });
    render(<FriendsView />);
    await wait(0);
    expect(api.listSuggestions).not.toHaveBeenCalled();
  });
});
