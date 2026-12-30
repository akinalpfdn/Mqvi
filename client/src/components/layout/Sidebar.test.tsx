import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as directory from "../../api/discovery";
import { useAuthStore } from "../../stores/authStore";
import { useChannelStore } from "../../stores/channelStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useJoinRequestStore } from "../../stores/joinRequestStore";
import { useMemberStore } from "../../stores/memberStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useServerStore } from "../../stores/serverStore";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import FriendsView from "../friends/FriendsView";
import type { DMChannelWithUser, FriendshipWithUser, Server, User } from "../../types";
import { Permissions } from "../../utils/permissions";
import Sidebar from "./Sidebar";
import PanelTabBar from "./PanelTabBar";
import PanelView from "./PanelView";
import MemberList from "./MemberList";
import { usePreferencesStore } from "../../stores/preferencesStore";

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
  localStorage.clear();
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

it("restores the chosen list independently of the active DM and account", () => {
  useUIStore.getState().openTab("d", "dm", "alice");
  const first = mount();
  fireEvent.click(tab("Servers"));
  first.unmount();
  const restored = mount();
  expect(panel()).toHaveAccessibleName("Servers");
  restored.unmount();
  useAuthStore.setState({ user: { id: "other" } as User });
  mount();
  expect(panel()).toHaveAccessibleName("Chats");
});

it("keeps the workspace fallback and keyboard navigation when storage is blocked", () => {
  useUIStore.getState().openTab("c", "text", "General");
  const blocked = () => { throw new Error("Storage blocked"); };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  mount();
  expect(panel()).toHaveAccessibleName("Servers");
  fireEvent.keyDown(tab("Servers"), { key: "End" });
  expect(panel()).toHaveAccessibleName("Friends");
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

it("opens a single discovery tab inside the workspace and closes it from the tab bar", async () => {
  vi.spyOn(directory, "listPublicServers").mockResolvedValue({ success: true, data: { items: [], total: 0 } });
  mount();
  fireEvent.click(tab("Servers"));
  const discover = within(panel()).getByRole("button", { name: "Discover Servers" });
  fireEvent.click(discover);
  const panelId = useUIStore.getState().activePanelId;
  const workspace = render(<PanelView panelId={panelId} sendTyping={vi.fn()} sendDMTyping={vi.fn()} />);
  const view = within(workspace.container);
  expect(await view.findByText("No servers found.")).toBeInTheDocument();
  const search = view.getByRole("textbox", { name: "Search servers" });
  fireEvent.change(search, { target: { value: "music" } });
  fireEvent.click(discover);
  expect(view.getByRole("textbox")).toHaveValue("music");
  expect(useUIStore.getState().discoveryOpen).toBe(false);
  fireEvent.click(view.getByTitle("Close Tab"));
  expect(view.queryByRole("textbox")).toBeNull();
  expect(useUIStore.getState().panels[panelId].tabs).toHaveLength(0);
});

it("keeps the focused split when a join finishes in the other pane", async () => {
  const server = {
    id: "public", name: "Public", icon_url: null, banner_url: null, description: "Open",
    category: "music", online_count: 2, member_count: 5, verified: false, featured: false,
    approval_required: false, is_member: false,
    owner_id: "other", is_public: true, e2ee_enabled: false, livekit_instance_id: null,
    afk_timeout_minutes: 0, created_at: "",
  };
  vi.spyOn(directory, "listPublicServers").mockImplementation(async ({ featured }) => ({
    success: true, data: { items: featured ? [] : [server], total: featured ? 0 : 1 },
  }));
  let finishJoin!: () => void;
  const delay = new Promise<void>((resolve) => { finishJoin = resolve; });
  vi.spyOn(directory, "joinPublicServer").mockImplementation(async () => {
    await delay;
    return { success: true, data: { pending: false, server } };
  });
  const ui = useUIStore.getState();
  ui.openTab("d", "dm", "alice");
  ui.openTab("discovery", "discovery", "Discover Servers");
  const original = useUIStore.getState().panels[ui.activePanelId];
  ui.splitPanel(original.id, "vertical", original.tabs[1].id);
  const other = useUIStore.getState().activePanelId;
  render(<PanelView panelId={other} sendTyping={vi.fn()} sendDMTyping={vi.fn()} />);
  fireEvent.click(await screen.findByText("Join"));
  act(() => ui.setActivePanel(original.id));
  await act(async () => { finishJoin(); });
  expect(screen.getByText("Joined")).toBeDisabled();
  expect(useUIStore.getState().activePanelId).toBe(original.id);
  expect(useServerStore.getState().activeServerId).toBe("s");
  expect(useServerStore.getState().servers.some((s) => s.id === server.id)).toBe(true);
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
  expect(screen.getByPlaceholderText("Name or username")).toBeInTheDocument();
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

function mockPanelAnimations() {
  const calls: { node: Element; frames: Keyframe[]; options: KeyframeAnimationOptions;
    cancel: () => void; onfinish: (() => void) | null }[] = [];
  const old = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      const animation = { node: this, frames, options, cancel: vi.fn(), onfinish: null };
      calls.push(animation);
      return animation;
    },
  });
  return { calls, restore() {
    if (old) Object.defineProperty(Element.prototype, "animate", old);
    else Reflect.deleteProperty(Element.prototype, "animate");
  } };
}

function mountChatSurface(panelId: string) {
  return render(
    <div className="panel-surface">
      <PanelTabBar panelId={panelId} />
      <div className="chat-area" />
    </div>
  );
}

it("moves the whole DM row to its tab, retargets on a quick switch and leaves the real rows in place", () => {
  vi.spyOn(useDMStore.getState(), "fetchMessages").mockResolvedValue(undefined);
  mount();
  const { container } = mountChatSurface(useUIStore.getState().activePanelId);
  const motion = mockPanelAnimations();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".panel-tabs")) return new DOMRect(260, 20, 500, 34);
    if (this.matches(".panel-tab")) return new DOMRect(262, 22, 120, 30);
    if (this.matches(".chat-area")) return new DOMRect(260, 68, 800, 600);
    return new DOMRect(16, 180, 220, 36);
  });
  try {
    const rows = within(panel()).getAllByText("alice");
    fireEvent.click(rows[0]);
    const first = motion.calls.find((call) => call.node.matches(".tab-flight"));
    if (!first) throw new Error("Missing row transition");
    expect(first.node.querySelector(".ch-tree-dm .ch-tree-label")).toHaveTextContent("alice");
    expect(first.node.querySelector(".panel-tab .tab-label")).toHaveTextContent("alice");
    expect(first.frames[0].transform).toBe("translate3d(16px,198px,0)");
    expect(first.frames.at(-1)?.transform).toBe("translate3d(262px,37px,0)");
    expect(rows[0]).toBeVisible();
    const entrances = () => motion.calls.filter((call) => call.node.matches(".chat-area"));
    const [entrance] = entrances();
    expect(entrance.frames[0]).toMatchObject({ transformOrigin: "62px -31px", opacity: 0 });
    expect(entrance.frames.at(-1)).toMatchObject({ transform: "scale(1)", opacity: 1 });
    expect(entrance.options.delay).toBeLessThan(Number(first.options.duration));
    const stale = first.onfinish;
    fireEvent.click(rows[1]);
    expect(entrance.cancel).toHaveBeenCalledOnce();
    stale?.();
    expect(first.node).not.toBeInTheDocument();
    expect(container.querySelectorAll(".tab-arriving")).toHaveLength(1);
    motion.calls.at(-1)?.onfinish?.();
    expect(document.querySelector(".tab-flight")).toBeNull();
    expect(container.querySelector(".tab-arriving")).toBeNull();
    expect(entrances()[1].cancel).not.toHaveBeenCalled();
    fireEvent.click(rows[1]);
    expect(document.querySelector(".tab-flight")).toBeNull();
    fireEvent.click(rows[0]);
    expect(entrances()[1].cancel).toHaveBeenCalledOnce();
    expect(entrances()).toHaveLength(2);
  } finally {
    motion.restore();
  }
});

it.each([false, true])("focuses the text channel in its existing split (reduced motion: %s)", (reduced) => {
  const ui = useUIStore.getState();
  ui.openTab("c", "text", "General");
  ui.openTab("d", "dm", "alice");
  const original = useUIStore.getState().panels[ui.activePanelId];
  ui.splitPanel(original.id, "vertical", original.tabs[1].id);
  const previous = useChannelStore.getState();
  useChannelStore.setState({ categories: [{
    category: { id: "group", name: "Channels", server_id: "s", position: 0 },
    channels: [{ id: "c", name: "General", type: "text", category_id: "group", position: 0,
      created_at: "", bitrate: 0, user_limit: 0, topic: null }],
  }] });
  const motion = mockPanelAnimations();
  try {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: reduced && query.includes("reduced-motion"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    mount();
    fireEvent.click(tab("Servers"));
    const view = mountChatSurface(original.id);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches(".panel-tabs")) return new DOMRect(260, 20, 300, 34);
      if (this.matches(".panel-tab")) return new DOMRect(540 - (this.parentElement?.scrollLeft ?? 0), 22, 120, 30);
      return new DOMRect(20, 150, 180, 32);
    });
    fireEvent.click(within(panel()).getByText("General"));
    expect(useUIStore.getState().activePanelId).toBe(original.id);
    expect(view.container.querySelector(".panel-tabs")?.scrollLeft).toBe(100);
    expect(view.container.querySelectorAll(".tab-arriving")).toHaveLength(reduced ? 0 : 1);
    expect(motion.calls.some((call) => call.node.matches(".chat-area"))).toBe(false);
    act(() => useUIStore.getState().closeTab(original.id, original.tabs[0].id));
    const reopened = mountChatSurface(useUIStore.getState().activePanelId);
    fireEvent.click(within(panel()).getByText("General"));
    const entrances = motion.calls.filter((call) => call.node.matches(".chat-area"));
    expect(entrances).toHaveLength(reduced ? 0 : 1);
    reopened.unmount();
    if (!reduced) expect(entrances[0].cancel).toHaveBeenCalledOnce();
    view.unmount();
    expect(document.querySelector(".tab-flight")).toBeNull();
  } finally {
    motion.restore();
    cleanup();
    useChannelStore.setState(previous);
  }
});

it("waves from the top, isolates closing content and releases it after a rapid reversal", () => {
  vi.spyOn(usePreferencesStore.getState(), "set").mockImplementation(() => {});
  const { container } = mount();
  const motion = mockPanelAnimations();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("sb-main")) return new DOMRect(0, 0, 240, 720);
    if (this.classList.contains("sb-dock")) return new DOMRect(0, 730, 240, 70);
    return new DOMRect(0, 0, this.classList.contains("sb-collapsed") ? 52 : 240, 800);
  });
  function edge(frame: Keyframe) {
    const curves = [...String(frame.clipPath).matchAll(/C ([\d.]+) [\d.]+ [\d.]+ [\d.]+ ([\d.]+)/g)];
    expect(curves).toHaveLength(2);
    return { top: Number(curves[0][1]), bottom: Number(curves[1][2]) };
  }
  try {
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    const [close, dock] = motion.calls;
    expect(close.node).toHaveClass("sb-main", "app-panel");
    expect(dock.node).toHaveClass("sb-dock", "app-panel");
    expect(close.node.parentElement).toHaveAttribute("inert");
    expect(motion.calls.some(({ node }) => node.classList.contains("sidebar"))).toBe(false);
    expect(close.options.duration).toBe(500);
    const wave = edge(close.frames[8]);
    expect(wave.top).toBeLessThan(wave.bottom);
    expect(wave.bottom).toBeGreaterThanOrEqual(240);
    expect(edge(dock.frames[8]).top).toBeGreaterThanOrEqual(wave.bottom);
    const staleFinish = close.onfinish;
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(close.cancel).toHaveBeenCalled();
    expect(dock.cancel).toHaveBeenCalled();
    expect(close.node.parentElement).not.toHaveAttribute("inert");
    expect(container.querySelector(".sb-collapsed")).toHaveAttribute("inert");
    const open = motion.calls[3];
    const openingWave = edge(open.frames[8]);
    expect(openingWave.top).toBeGreaterThan(openingWave.bottom);
    expect(edge(motion.calls[4].frames[8]).bottom).toBe(52);
    act(() => staleFinish?.());
    expect(container.querySelector(".sb-collapsed")).toBeInTheDocument();
    act(() => open.onfinish?.());
    expect(container.querySelector(".sb-collapsed")).not.toBeInTheDocument();
    expect(panel()).toHaveAccessibleName("Chats");

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    act(() => motion.calls[6].onfinish?.());
    expect(container.querySelector(".sidebar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();
  } finally {
    motion.restore();
  }
});

it("springs the members panel around the actual button", () => {
  const { container } = render(<MemberList />);
  const motion = mockPanelAnimations();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("members-fab") ? new DOMRect(556, 28, 32, 32) : new DOMRect(300, 20, 290, 800);
  });
  try {
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const close = motion.calls[0];
    expect(close.options.direction).toBe("reverse");
    expect(close.frames[0].transformOrigin).toBe("272px 24px");
    expect(close.node).toHaveAttribute("inert");
    act(() => close.onfinish?.());
    fireEvent.click(screen.getByTitle("Members"));
    expect(motion.calls[2].options.direction).toBe("normal");
    act(() => motion.calls[2].onfinish?.());
    expect(container.querySelector(".members-fab")).not.toBeInTheDocument();
    expect(close.node).not.toHaveAttribute("inert");
  } finally {
    motion.restore();
  }
});

it("switches both panels immediately with reduced motion", () => {
  vi.spyOn(usePreferencesStore.getState(), "set").mockImplementation(() => {});
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  mount();
  render(<MemberList />);
  const motion = mockPanelAnimations();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByTitle("Members")).toBeInTheDocument();
    expect(motion.calls).toHaveLength(0);
  } finally {
    motion.restore();
  }
});

it("keeps the directory current while the members panel is collapsed", () => {
  const { container } = render(<MemberList />);
  const list = container.querySelector(".members-list")!;
  const me = useMemberStore.getState().membersByServer.s[0];
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  act(() => useMemberStore.setState({
    membersByServer: { s: [me, { ...me, id: "new", username: "newcomer" }] },
    onlineUserIds: new Set(["new"]),
  }));
  fireEvent.click(screen.getByTitle("Members"));
  expect(container.querySelector(".members-list")).toBe(list);
  expect(list.querySelector(".member:not(.offline)")).toHaveTextContent("newcomer");
  act(() => useMemberStore.setState({ onlineUserIds: new Set() }));
  expect(list.querySelector(".member:not(.offline)")).toBeNull();
});

it("says a friend request from the chat list was sent only when it was", async () => {
  const toasts = () => useToastStore.getState().toasts.map((t) => t.type);
  useToastStore.setState({ toasts: [] });
  const sendRequest = vi.fn(async (): Promise<{ success: boolean }> => ({ success: false }));
  useFriendStore.setState({ sendRequest });
  mount();
  const ask = async () => {
    fireEvent.contextMenu(within(panel()).getAllByText("alice")[0]);
    await act(async () => { fireEvent.click(screen.getByText("Add Friend")); });
  };
  await ask();
  expect(toasts()).toEqual(["error"]);
  useToastStore.setState({ toasts: [] });
  sendRequest.mockResolvedValue({ success: true });
  await ask();
  expect(toasts()).toEqual(["success"]);
});

it("shows the friends who are talking on the right while the friends are listed on the left", () => {
  useUIStore.getState().openTab("c", "text", "General");
  const workspace = useUIStore.getState().panels;
  const left = mount();
  render(<MemberList />);
  const right = () => screen.getByRole("heading", { level: 3 }).textContent;
  fireEvent.click(tab("Servers"));
  expect(right()).toBe("Members");
  fireEvent.click(tab("Friends"));
  expect(right()).toBe("Active Now");
  expect(useUIStore.getState().panels).toBe(workspace);
  // Closed, the left side lists nobody.
  act(() => useSidebarStore.setState({ isExpanded: false }));
  expect(right()).toBe("Members");
  act(() => useSidebarStore.setState({ isExpanded: true }));
  expect(right()).toBe("Active Now");
  fireEvent.click(tab("Chats"));
  expect(right()).toBe("Members");
  fireEvent.click(tab("Friends"));
  left.unmount();
  expect(right()).toBe("Members");
});
