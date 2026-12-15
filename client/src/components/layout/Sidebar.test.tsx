import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useJoinRequestStore } from "../../stores/joinRequestStore";
import { useMemberStore } from "../../stores/memberStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useServerStore } from "../../stores/serverStore";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useUIStore } from "../../stores/uiStore";
import FriendsView from "../friends/FriendsView";
import type { DMChannelWithUser, FriendshipWithUser, Server, User } from "../../types";
import { Permissions } from "../../utils/permissions";
import Sidebar from "./Sidebar";

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("../../hooks/useMediaQuery", async (load) => ({
  ...await load<typeof import("../../hooks/useMediaQuery")>(), useIsMobile: () => viewport.mobile,
}));
vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));
vi.mock("./UserBar", () => ({ default: () => <div data-testid="dock" /> }));

const mount = () => render(<Sidebar onJoinVoice={vi.fn()} onToggleMute={vi.fn()}
  onToggleDeafen={vi.fn()} onToggleScreenShare={vi.fn()} onDisconnect={vi.fn()} />);
const tab = (name: string) => screen.getByRole("tab", { name });
const panel = () => screen.getByRole("tabpanel");

beforeEach(() => {
  viewport.mobile = false;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useUIStore.setState(useUIStore.getInitialState());
  useSidebarStore.setState({ isExpanded: true, isFocusCollapsed: false,
    expandedSections: { dms: false, servers: false, friends: false } });
  useAuthStore.setState({ user: { id: "me", username: "test" } as User });
  useServerStore.setState({ servers: [{ id: "s", name: "Lounge" } as Server], activeServerId: "s" });
  useMemberStore.setState({ membersByServer: { s: [
    { id: "me", username: "test", display_name: null, avatar_url: null, custom_status: null, created_at: "",
      status: "online", effective_permissions: Permissions.ApproveMembers, roles: [] },
  ] } });
  useJoinRequestStore.setState({ fetchCount: vi.fn(async () => {}) });
  useReadStateStore.setState({ unreadCounts: { c: 3 }, channelServerMap: { c: "s" } });
  const dm = { id: "d", status: "accepted", other_user: { id: "x", username: "alice" } } as DMChannelWithUser;
  useDMStore.setState({ channels: [dm, { ...dm, id: "quiet", is_muted: true }], dmUnreadCounts: { d: 5, quiet: 20 } });
  useFriendStore.setState({ ...useFriendStore.getInitialState(),
    fetchFriends: vi.fn(async () => {}), fetchRequests: vi.fn(async () => {}),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("switches just the list, keeping the workspace, dock and server subscription intact", () => {
  useUIStore.getState().openTab("c", "text", "General");
  const workspace = useUIStore.getState().panels;
  mount();
  const dock = screen.getByTestId("dock");
  expect(panel()).toHaveAccessibleName("Servers");
  expect(within(panel()).getByText("Lounge")).toBeInTheDocument();
  expect(tab("Servers")).toHaveAccessibleDescription("3");
  expect(tab("Chats")).toHaveAccessibleDescription("5");
  fireEvent.click(tab("Chats"));
  expect(screen.queryByText("Lounge")).not.toBeInTheDocument();
  expect(within(panel()).getAllByText("alice")).toHaveLength(2);
  act(() => useDMStore.setState({ dmUnreadCounts: { d: 105 } }));
  expect(tab("Chats")).toHaveAccessibleDescription("99+");
  fireEvent.click(tab("Friends"));
  expect(within(panel()).getByText("Add Friend")).toBeInTheDocument();
  expect(within(panel()).getByText("No friends yet")).toBeInTheDocument();
  expect(within(panel()).queryByText("Friends")).not.toBeInTheDocument();
  fireEvent.click(tab("Servers"));
  expect(useJoinRequestStore.getState().fetchCount).toHaveBeenCalledTimes(1);
  expect(useUIStore.getState().panels).toBe(workspace);
  expect(screen.getByTestId("dock")).toBe(dock);
});

it("retains independent offsets through keyboard navigation and focus collapse", () => {
  mount();
  fireEvent.scroll(panel(), { target: { scrollTop: 250 } });
  fireEvent.keyDown(tab("Chats"), { key: "ArrowLeft" });
  expect(tab("Friends")).toHaveFocus();
  expect(panel().scrollTop).toBe(0);
  fireEvent.scroll(panel(), { target: { scrollTop: 48 } });
  fireEvent.keyDown(tab("Friends"), { key: "Home" });
  expect(tab("Chats")).toHaveAttribute("aria-selected", "true");
  expect(panel().scrollTop).toBe(250);
  fireEvent.keyDown(tab("Chats"), { key: "End" });
  act(() => useSidebarStore.getState().collapseForFocus());
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  act(() => useSidebarStore.getState().endFocusCollapse());
  expect(panel()).toHaveAccessibleName("Friends");
  expect(panel().scrollTop).toBe(48);
});

it("leaves the compact drawer on its combined tree", () => {
  viewport.mobile = true;
  mount();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(screen.getByText("Servers")).toBeInTheDocument();
  expect(screen.getByText("Friends")).toBeInTheDocument();
});

function friend(id: string, status: FriendshipWithUser["user_status"]): FriendshipWithUser {
  return { id: "f-" + id, user_id: id, username: id, status: "accepted", created_at: "",
    display_name: null, avatar_url: null, user_status: status, user_custom_status: null };
}

it("groups everyone by live presence and opens an offline friend's DM directly", () => {
  useFriendStore.setState({ friends: [friend("z", "offline"), friend("x", "offline"), friend("y", "idle")] });
  mount();
  fireEvent.click(tab("Friends"));
  const list = within(panel());
  expect(list.getAllByRole("heading").map((el) => el.textContent)).toEqual(["Online · 1", "Offline · 2"]);
  expect(list.getAllByText(/^[xyz]$/).map((el) => el.textContent)).toEqual(["y", "x", "z"]);
  act(() => useFriendStore.getState().handlePresenceUpdate("y", "offline"));
  expect(list.getByRole("heading")).toHaveTextContent("Offline · 3");
  expect(list.queryByText("Pending Requests")).not.toBeInTheDocument();
  fireEvent.click(list.getByText("x"));
  const { panels, activePanelId } = useUIStore.getState();
  expect(panels[activePanelId].tabs.map((t) => t.channelId)).toEqual(["d"]);
});

it("targets Add and Pending in the same tab, counting only incoming notifications", () => {
  useFriendStore.setState({ incoming: [friend("in", "offline")], outgoing: [friend("out", "offline")] });
  mount();
  expect(tab("Friends")).toHaveAccessibleDescription("1");
  fireEvent.click(tab("Friends"));
  const list = within(panel());
  fireEvent.click(list.getByText("Add Friend"));
  render(<FriendsView />);
  expect(screen.getByPlaceholderText("Enter a username")).toBeInTheDocument();
  expect(list.getByRole("button", { name: "Pending Requests 2" })).toBeInTheDocument();
  fireEvent.click(list.getByText("Pending Requests"));
  expect(screen.getByRole("tab", { name: /Pending/ })).toHaveAttribute("aria-selected", "true");
  act(() => useFriendStore.setState({ incoming: [] }));
  expect(tab("Friends")).not.toHaveAttribute("aria-describedby");
  expect(list.getByText("Pending Requests")).toBeInTheDocument();
  fireEvent.click(list.getByText("Add Friend"));
  expect(screen.getByRole("tab", { name: "Add Friend" })).toHaveAttribute("aria-selected", "true");
  const { panels, activePanelId } = useUIStore.getState();
  expect(panels[activePanelId].tabs.map((t) => t.type)).toEqual(["friends"]);
  act(() => useFriendStore.setState({ outgoing: [] }));
  expect(list.queryByText("Pending Requests")).not.toBeInTheDocument();
});

it.each([false, true])("retargets only on selection and respects reduced motion (%s)", (reduced) => {
  mount();
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const motion = vi.fn(() => ({ cancel: vi.fn() }));
  const bounce = vi.fn(() => ({ cancel: vi.fn() }));
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains("sidebar-tab-pill")) return rect.call(this);
    return new DOMRect(this.parentElement?.getAttribute("aria-label") === "Chats" ? 0 : 84, 0, 140, 34);
  });
  const oldAnimate = Object.getOwnPropertyDescriptor(HTMLSpanElement.prototype, "animate");
  Object.defineProperty(HTMLSpanElement.prototype, "animate", { configurable: true, value: motion });
  try {
    const icon = tab("Friends").querySelector("svg");
    if (!icon) throw new Error("Missing friends icon");
    Object.defineProperty(icon, "animate", { value: bounce });
    fireEvent.click(tab("Friends"));
    act(() => useFriendStore.setState({ incoming: [friend("in", "idle")] }));
    fireEvent.click(tab("Friends"));
    expect(bounce).toHaveBeenCalledTimes(reduced ? 0 : 1);
    expect(motion).toHaveBeenCalledTimes(reduced ? 0 : 1);
    if (!reduced) {
      expect(motion).toHaveBeenCalledWith([
        expect.objectContaining({ transform: "translateX(-84px) scaleX(1)" }),
        expect.objectContaining({ transform: expect.stringMatching(/scaleX\(1\./) }),
        { transform: "translateX(0px) scaleX(1)" },
      ], 480);
      fireEvent.keyDown(tab("Friends"), { key: "Home" });
      expect(motion.mock.results[0].value.cancel).toHaveBeenCalledTimes(1);
      expect(bounce.mock.results[0].value.cancel).toHaveBeenCalledTimes(1);
    }
  } finally {
    if (oldAnimate) Object.defineProperty(HTMLSpanElement.prototype, "animate", oldAnimate);
    else Reflect.deleteProperty(HTMLSpanElement.prototype, "animate");
  }
});

it("slides both lists together, isolates the outgoing list and ignores stale finishes", () => {
  const { container } = mount();
  const track = container.querySelector<HTMLElement>(".sidebar-track");
  if (!track) throw new Error("Missing desktop navigation track");
  Object.defineProperty(track, "clientWidth", { value: 240 });
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  Object.defineProperty(track, "animate", { value: animate });

  const chats = panel();
  fireEvent.scroll(chats, { target: { scrollTop: 180 } });
  fireEvent.click(tab("Friends"));
  const friends = panel();
  expect(animate).toHaveBeenCalledWith([
    { transform: "translate3d(240px,0,0)" }, { transform: "translate3d(0,0,0)" },
  ], { duration: 480, easing: "ease-in-out" });
  expect(chats).toHaveAttribute("inert");
  expect(chats).toHaveAttribute("data-side", "-1");
  expect(friends).not.toHaveAttribute("inert");
  expect(screen.queryByText("Lounge")).not.toBeInTheDocument();
  const first = animate.mock.results[0].value;

  fireEvent.keyDown(tab("Friends"), { key: "Home" });
  expect(first.cancel).toHaveBeenCalledTimes(1);
  expect(animate).toHaveBeenLastCalledWith([
    { transform: "translate3d(-240px,0,0)" }, { transform: "translate3d(0,0,0)" },
  ], { duration: 480, easing: "ease-in-out" });
  act(() => first.onfinish?.());
  expect(friends).toHaveAttribute("inert");
  expect(friends).toHaveAttribute("data-side", "1");
  expect(panel()).toBe(chats);
  expect(chats.scrollTop).toBe(180);
  act(() => animate.mock.results[1].value.onfinish?.());
  expect(friends).not.toBeInTheDocument();
  expect(chats).not.toHaveAttribute("inert");

  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  fireEvent.click(tab("Servers"));
  expect(animate).toHaveBeenCalledTimes(2);
  expect(chats).not.toBeInTheDocument();
  expect(panel()).toHaveAccessibleName("Servers");
});
