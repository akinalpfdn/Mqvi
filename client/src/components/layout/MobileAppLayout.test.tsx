/**
 * One conversation at a time is for touch devices on the phone layout. A desktop window narrowed
 * onto the same layout keeps its tabs, for when it is widened again.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

const touch = vi.hoisted(() => ({ value: true, tablet: false }));

vi.mock("../../hooks/useMediaQuery", () => ({ useMediaQuery: () => touch.tablet, useIsTouch: () => touch.value, useIsMobile: () => true }));
vi.mock("./Sidebar", () => ({ default: () => null }));
vi.mock("./MemberList", () => ({ default: () => null }));
vi.mock("./SplitPaneContainer", async () => {
  const { default: PanelTabBar } = await import("./PanelTabBar");
  return { default: () => <PanelTabBar panelId={useUIStore.getState().activePanelId} /> };
});
vi.mock("./BlurWarmup", () => ({ default: () => null }));
vi.mock("./OngoingCallBar", () => ({ default: () => null }));

import { useMobileStore } from "../../stores/mobileStore";
import { useServerStore } from "../../stores/serverStore";
import { useChannelStore } from "../../stores/channelStore";
import { useSettingsBadgeStore } from "../../stores/settingsBadgeStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useMessageStore } from "../../stores/messageStore";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAuthStore } from "../../stores/authStore";
import type { Message, User, DMChannelWithUser } from "../../types";
import { handleBack, pushBackHandler } from "../../utils/backStack";
import MobileAppLayout from "./MobileAppLayout";
import * as directory from "../../api/discovery";
import navigationStyles from "./PhoneNavigation.css?raw";
import { useUIStore } from "../../stores/uiStore";

const sidebarProps = {
  onJoinVoice: () => {},
  onToggleMute: () => {},
  onToggleDeafen: () => {},
  onToggleScreenShare: () => {},
  onDisconnect: () => {},
};

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({ user: null });
  touch.value = true;
  touch.tablet = false;
  useUIStore.setState(useUIStore.getInitialState());
  useMobileStore.setState(useMobileStore.getInitialState());
  useDMStore.setState(useDMStore.getInitialState());
  useFriendStore.setState(useFriendStore.getInitialState());
});

describe("the phone layout's tab mode", () => {
  it("should show one conversation at a time on a touch device", () => {
    touch.value = true;
    render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);

    expect(useUIStore.getState().singleConversation).toBe(true);
  });

  it("keeps landscape tabs and the active call while navigating a portrait tablet", () => {
    touch.tablet = true;
    const ui = useUIStore.getState();
    ui.openTab("a", "dm", "A");
    ui.openTab("v", "voice", "V");
    ui.openTab("b", "dm", "B");
    const view = render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);
    const panel = () => useUIStore.getState().panels[ui.activePanelId];
    expect(panel().tabs.map((tab) => tab.channelId)).toEqual(["a", "v", "b"]);
    act(() => ui.openTab("new", "dm", "New"));
    act(() => ui.backFromMobileTab(panel().activeTabId!));
    expect(panel().activeTabId).toBeNull();
    act(() => ui.openTab("a", "dm", "A"));
    view.unmount();
    expect(useUIStore.getState().singleConversation).toBe(false);
    expect(panel().tabs.map((tab) => tab.channelId)).toEqual(["a", "v", "b"]);
    expect(panel().activeTabId).toBe(panel().tabs[0].id);
  });

  it("should keep a narrowed desktop window's tabs", () => {
    touch.value = false;
    render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);

    expect(useUIStore.getState().singleConversation).toBe(false);
  });

  it("should give the tabs back their own mode when the phone layout goes", () => {
    touch.value = true;
    const { unmount } = render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);

    unmount();

    expect(useUIStore.getState().singleConversation).toBe(false);
  });
});

describe("phone navigation", () => {
  function mount() {
    return render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);
  }

  function go(name: string) {
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    fireEvent.click(within(nav).getByRole("button", { name }));
  }

  function indicator() {
    const slot = screen.getByRole("navigation", { name: "Main navigation" })
      .querySelector<HTMLElement>(".phone-nav-indicator");
    if (!slot) throw new Error("Missing navigation indicator");
    return slot;
  }

  function swipe(dx: number, dy = 0, target: Element = screen.getByRole("heading", { level: 1 })) {
    const point = { clientX: 180 + dx, clientY: 140 + dy };
    fireEvent.touchStart(target, { touches: [{ clientX: 180, clientY: 140 }] });
    fireEvent.touchMove(target, { touches: [point] });
    fireEvent.touchEnd(target, { changedTouches: [point] });
  }

  it("restores a committed swipe without overriding or remembering a notification destination", () => {
    useAuthStore.setState({ user: { id: "me", username: "Me" } as User });
    const first = mount();
    swipe(-150);
    expect(screen.getByRole("heading", { name: "Servers" })).toBeInTheDocument();
    first.unmount();
    useMobileStore.setState(useMobileStore.getInitialState());
    useMobileStore.getState().showRoot("chats");
    const notification = mount();
    expect(screen.getByRole("heading", { name: "Chats" })).toBeInTheDocument();
    notification.unmount();
    useMobileStore.setState(useMobileStore.getInitialState());
    mount();
    expect(screen.getByRole("heading", { name: "Servers" })).toBeInTheDocument();
  });

  it("retargets the pill and bounces only the newly selected icon, even as badges change", () => {
    useSettingsBadgeStore.setState({ refreshMyFeedback: async () => {} });
    mount();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const pill = nav.querySelector<HTMLElement>(".phone-nav-pill");
    const icons = nav.querySelectorAll("svg");
    if (!pill) throw new Error("Missing navigation pill");
    const cancel = vi.fn();
    const bounce = vi.fn(() => ({ cancel }));
    const stretch = vi.fn();
    Object.defineProperty(icons[3], "animate", { value: bounce });
    Object.defineProperty(pill, "animate", { value: stretch });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    try {
      go("Settings");
      expect(indicator().style.getPropertyValue("--nav-position")).toBe("300%");
      expect(bounce).toHaveBeenCalledTimes(1);
      act(() => useDMStore.setState({
        channels: [{ id: "d1", is_muted: false } as DMChannelWithUser], dmUnreadCounts: { d1: 3 },
      }));
      expect(within(nav).getByText("3")).toBeInTheDocument();
      go("Settings");
      expect(bounce).toHaveBeenCalledTimes(1);
      expect(stretch).toHaveBeenCalledTimes(1);
      go("Servers");
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(indicator().style.getPropertyValue("--nav-position")).toBe("100%");
      expect(stretch).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reveals the next list under the finger, reverses and cancels without selecting it", () => {
    const fetchFriends = vi.fn(async () => {});
    useFriendStore.setState({ fetchFriends, fetchRequests: async () => {} });
    mount();
    go("Servers");
    const title = screen.getByRole("heading", { name: "Servers" });
    const track = title.closest(".phone-track") as HTMLElement;
    Object.defineProperty(track, "clientWidth", { value: 320 });
    const slot = indicator();
    const move = (clientX: number) => fireEvent.touchMove(title, { touches: [{ clientX, clientY: 100 }] });
    fireEvent.touchStart(title, { touches: [{ clientX: 180, clientY: 100 }] });
    move(150);
    expect(track.style.transform).toBe("translate3d(-30px,0,0)");
    expect(track.querySelector('[data-side="1"] .friends-view')).toBeInTheDocument();
    expect(track.querySelector('[data-side="1"]')).toHaveAttribute("inert");
    expect(fetchFriends).not.toHaveBeenCalled();
    expect(useMobileStore.getState().root).toBe("servers");
    move(20);
    expect(slot.style.getPropertyValue("--nav-drag")).toBe("50%");
    expect(Number(slot.style.getPropertyValue("--nav-scale"))).toBeGreaterThan(1);
    move(260);
    expect(slot.style.getPropertyValue("--nav-drag")).toBe("-25%");
    expect(track.style.transform).toBe("translate3d(80px,0,0)");
    expect(track.querySelector('[data-side="-1"] .ch-tree')).toBeInTheDocument();
    expect(track.querySelector(".friends-view")).toBeNull();
    fireEvent.touchCancel(title);
    expect(slot).not.toHaveAttribute("data-dragging");
    expect(slot.style.getPropertyValue("--nav-drag")).toBe("");
    expect(slot.style.getPropertyValue("--nav-position")).toBe("100%");
    expect(track.style.transform).toBe("");
    expect(track.querySelectorAll(".phone-content")).toHaveLength(1);
    expect(useMobileStore.getState().root).toBe("servers");
  });

  it("continues from the release point with the same mounted destination", () => {
    mount();
    const title = screen.getByRole("heading", { name: "Chats" });
    const track = title.closest(".phone-track") as HTMLElement;
    Object.defineProperty(track, "clientWidth", { value: 360 });
    const slide = { cancel: vi.fn(), onfinish: () => {} };
    track.animate = vi.fn(() => slide as unknown as Animation);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    try {
      fireEvent.touchStart(title, { touches: [{ clientX: 210, clientY: 80 }] });
      const point = { clientX: 80, clientY: 80 };
      fireEvent.touchMove(title, { touches: [point] });
      const list = track.querySelector('[data-side="1"] .phone-servers');
      expect(list).toBeInTheDocument();
      fireEvent.touchEnd(title, { changedTouches: [point] });
      expect(indicator()).not.toHaveAttribute("data-dragging");
      expect(indicator().style.getPropertyValue("--nav-position")).toBe("100%");
      expect(track.animate).toHaveBeenCalledWith([
        { transform: "translate3d(230px,0,0)" }, { transform: "translate3d(0,0,0)" },
      ], expect.anything());
      expect(track.querySelector('[data-side="0"] .phone-servers')).toBe(list);
      act(() => slide.onfinish());
      expect(track.querySelectorAll(".phone-content")).toHaveLength(1);
      expect(useMobileStore.getState().root).toBe("servers");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("exposes one current page and skips animated transitions with reduced motion", () => {
    mount();
    const nav = within(screen.getByRole("navigation", { name: "Main navigation" }));
    const track = screen.getByRole("heading", { name: "Chats" }).closest<HTMLElement>(".phone-track");
    if (!track) throw new Error("Missing navigation track");
    Object.defineProperty(track, "clientWidth", { value: 320 });
    track.animate = vi.fn();
    const navMotion = vi.fn();
    screen.getByRole("navigation", { name: "Main navigation" }).querySelectorAll(".phone-nav-pill, svg")
      .forEach((el) => Object.defineProperty(el, "animate", { value: navMotion }));
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    try {
      expect(nav.getAllByRole("button")).toHaveLength(4);
      expect(nav.getByRole("button", { current: "page" })).toHaveAccessibleName("Chats");
      go("Servers");
      expect(nav.getByRole("button", { current: "page" })).toHaveAccessibleName("Servers");
      swipe(120);
      expect(nav.getByRole("button", { current: "page" })).toHaveAccessibleName("Chats");
      expect(screen.queryByRole("heading", { name: "Servers" })).not.toBeInTheDocument();
      expect(track.animate).not.toHaveBeenCalled();
      expect(navMotion).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clears a partial preview when a conversation interrupts the drag", () => {
    mount();
    const title = screen.getByRole("heading", { name: "Chats" });
    const track = title.closest(".phone-track") as HTMLElement;
    fireEvent.touchStart(title, { touches: [{ clientX: 200, clientY: 80 }] });
    fireEvent.touchMove(title, { touches: [{ clientX: 110, clientY: 80 }] });
    expect(track.querySelectorAll(".phone-content")).toHaveLength(2);
    act(() => useUIStore.getState().openTab("d1", "dm", "Alex"));
    act(() => { handleBack(); });
    fireEvent.touchEnd(title, { changedTouches: [{ clientX: 110, clientY: 80 }] });
    expect(track.querySelectorAll(".phone-content")).toHaveLength(1);
    expect(track.style.transform).toBe("");
    expect(indicator()).not.toHaveAttribute("data-dragging");
    expect(useMobileStore.getState().root).toBe("chats");
  });

  it("swipes one root at a time in both directions without wrapping", () => {
    useSettingsBadgeStore.setState({ refreshMyFeedback: async () => {} });
    useFriendStore.setState({ fetchFriends: async () => {}, fetchRequests: async () => {} });
    mount();
    for (const [dx, expected] of [
      [100, "Chats"], [-100, "Servers"], [-100, "Friends"], [-100, "Settings"],
      [-100, "Settings"], [100, "Friends"], [100, "Servers"], [100, "Chats"],
    ] as const) {
      swipe(dx);
      expect(screen.getByRole("heading", { name: expected, level: 1 })).toBeInTheDocument();
    }
  });

  it("leaves short, cancelled, multi-touch and vertical gestures and open menus alone", () => {
    mount();
    const title = screen.getByRole("heading", { name: "Chats" });
    swipe(-28);
    swipe(-80, 140);
    const point = { clientX: 180, clientY: 100 };
    fireEvent.touchStart(title, { touches: [point] });
    fireEvent.touchCancel(title);
    fireEvent.touchEnd(title, { changedTouches: [{ ...point, clientX: 30 }] });
    fireEvent.touchStart(title, { touches: [point, point] });
    fireEvent.touchEnd(title, { changedTouches: [{ ...point, clientX: 30 }] });
    const remove = pushBackHandler(() => {});
    try { swipe(-120); } finally { remove(); }
    expect(title).toBeInTheDocument();
  });

  it("opens a DM from its row and returns to the same list with the header back button", () => {
    useDMStore.setState({ channels: [{
      id: "d1", status: "accepted", e2ee_enabled: false, created_at: "", last_message_at: null, initiated_by: null,
      is_pinned: false, is_muted: false, unread_count: 2,
      other_user: { id: "u", username: "Ada", display_name: null, avatar_url: null, status: "online",
        custom_status: null, email: null, language: "tr", dm_privacy: "everyone", is_platform_admin: false,
        has_seen_download_prompt: true, has_seen_welcome: true, created_at: "" },
    }], dmUnreadCounts: { d1: 2 }, fetchMessages: async () => {} });
    mount();
    const row = screen.getByText("Ada");
    const list = row.closest(".ch-tree")!;
    list.scrollTop = 120;
    fireEvent.click(row);
    expect(screen.queryByRole("navigation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Ada")).toBe(row);
    expect(list.scrollTop).toBe(120);
  });

  it("keeps the friends query, filter and scroll position after a row opens a DM", async () => {
    useAuthStore.setState({ user: { id: "me", username: "Me" } as User });
    const friend = { id: "f", user_id: "u", username: "ipek", display_name: "İpek", status: "accepted",
      user_status: "online", user_custom_status: null, avatar_url: null, created_at: "" } as const;
    useFriendStore.setState({ fetchFriends: async () => {}, fetchRequests: async () => {}, friends: [friend] });
    useDMStore.setState({ createOrGetChannel: async () => {
      useDMStore.setState({ channels: [{
        id: "d1", status: "accepted", other_user: { id: friend.user_id, username: friend.username },
      } as DMChannelWithUser] });
      return "d1";
    } });
    mount();
    go("Friends");
    const filter = screen.getByRole("tab", { name: "Online" });
    fireEvent.click(filter);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "İp" } });
    const list = screen.getByText("İpek").closest(".phone-friends-list")!;
    list.scrollTop = 42;
    await act(async () => { fireEvent.click(screen.getByText("İpek")); });
    expect(useDMStore.getState().selectedDMId).toBe("d1");
    const avatar = document.querySelector(".panel-tab-title .user-avatar-btn");
    expect(avatar).toHaveAttribute("aria-description", "Online");
    act(() => useFriendStore.getState().handlePresenceUpdate(friend.user_id, "idle"));
    expect(avatar).toHaveAttribute("aria-description", "Idle");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(filter).toHaveAttribute("aria-selected", "true");
    expect(search).toHaveValue("İp");
    expect(screen.getByText("İpek").closest(".phone-friends-list")).toBe(list);
    expect(list.scrollTop).toBe(42);
  });

  it("opens four roots and preserves the friends list under a DM", () => {
    useSettingsBadgeStore.setState({ refreshMyFeedback: async () => {} });
    useFriendStore.setState({ fetchFriends: async () => {}, fetchRequests: async () => {} });
    mount();
    expect(screen.getByRole("heading", { name: "Chats" })).toBeInTheDocument();
    go("Settings");
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    go("Friends");
    const list = screen.getByRole("heading", { name: "Friends" });
    swipe(120, 0, screen.getByRole("tablist"));
    expect(list).toBeInTheDocument();
    act(() => useUIStore.getState().openTab("d1", "dm", "Alex"));
    expect(list.closest(".phone-home")).toHaveAttribute("inert");
    act(() => { handleBack(); });
    expect(list).toBeInTheDocument();
    expect(list.closest(".phone-home")).not.toHaveAttribute("inert");
    go("Chats");
    expect(screen.getByRole("heading", { name: "Chats" })).toBeInTheDocument();
  });

  it("restores interaction on the same track after discovery, without enabling covered pages", async () => {
    const list = vi.spyOn(directory, "listPublicServers").mockResolvedValue({ success: true, data: { items: [], total: 0 } });
    // jsdom can check which rule applies, but cannot simulate Android's stale hit testing.
    const styles = document.createElement("style");
    styles.textContent = navigationStyles;
    document.head.append(styles);
    try {
      mount();
      go("Servers");
      const discover = screen.getByRole("button", { name: "Discover Servers" });
      const track = discover.closest(".phone-track")!;
      const interaction = () => getComputedStyle(track).getPropertyValue("interactivity");
      for (const exit of ["system", "header"]) {
        fireEvent.click(discover);
        await screen.findByText("No servers found.");
        expect(track.closest("[inert]")).not.toBeNull();
        expect(interaction()).not.toBe("auto");
        if (exit === "system") act(() => { handleBack(); });
        else fireEvent.click(screen.getByRole("button", { name: "Back" }));
        expect(screen.getByRole("button", { name: "Discover Servers" })).toBe(discover);
        expect(track.closest("[inert]")).toBeNull();
        expect(interaction()).toBe("auto");
      }
      act(() => useMobileStore.getState().openRightDrawer());
      expect(interaction()).not.toBe("auto");
      act(() => { handleBack(); });
      expect(interaction()).toBe("auto");
    } finally {
      styles.remove();
      list.mockRestore();
    }
  });

  it("opens a server without a chat and handles drawer, conversation and server back in order", () => {
    useServerStore.setState({ activeServerId: "s", servers: [{
      id: "s", name: "Studio", icon_url: null, owner_id: "u", e2ee_enabled: false,
    }] });
    useChannelStore.setState({ categories: [{
      category: { id: "", server_id: "s", name: "", position: 0 },
      channels: [{ id: "c", name: "general", type: "text", category_id: null, topic: null, position: 0,
        user_limit: 0, bitrate: 0, created_at: "" }],
    }] });
    mount();
    go("Servers");
    fireEvent.click(screen.getByText("Studio"));
    const heading = screen.getByRole("heading", { name: "Studio" });
    const drawer = document.querySelector(".mobile-drawer.right")!;
    swipe(-120, 175, heading);
    expect(useMobileStore.getState().rightDrawerOpen).toBe(false);
    fireEvent.touchStart(heading, { touches: [{ clientX: 245, clientY: 135 }] });
    fireEvent.touchMove(heading, { touches: [{ clientX: 180, clientY: 135 }] });
    expect(drawer).toHaveAttribute("data-preview");
    expect(drawer).toHaveAttribute("inert");
    fireEvent.touchCancel(heading);
    expect(drawer).not.toHaveAttribute("data-preview");
    expect(useMobileStore.getState().rightDrawerOpen).toBe(false);
    swipe(-120, 0, screen.getByText("general"));
    expect(drawer).toHaveClass("open");
    expect(drawer).not.toHaveAttribute("inert");
    act(() => { handleBack(); });
    expect(useMobileStore.getState().serverPageId).toBe("s");
    swipe(120, 0, heading);
    expect(useMobileStore.getState().serverPageId).toBeNull();
    expect(screen.getByRole("heading", { name: "Servers" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("Studio"));
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(document.querySelectorAll(".phone-page")).toHaveLength(1);
    fireEvent.click(screen.getByText("general"));
    expect(document.querySelectorAll(".phone-page")).toHaveLength(2);
    act(() => useMobileStore.getState().openRightDrawer());
    act(() => { handleBack(); });
    expect(useMobileStore.getState().rightDrawerOpen).toBe(false);
    expect(document.querySelectorAll(".phone-page")).toHaveLength(2);
    act(() => {
      expect(handleBack()).toBe(true);
      expect(handleBack()).toBe(true);
    });
    expect(document.querySelector(".phone-page")).toBeNull();
    expect(screen.getByRole("heading", { name: "Servers" })).toBeInTheDocument();
  });

  it("only reads visible channels in the foreground, including a return to the same channel", () => {
    const markAsRead = vi.fn();
    useReadStateStore.setState({ markAsRead });
    useAppFocusStore.setState({ isForeground: false });
    useMessageStore.setState({ messagesByChannel: { c: [{ id: "1" } as Message] } });
    mount();
    const open = () => useUIStore.getState().openTab("c", "text", "general");
    act(open);
    expect(markAsRead).not.toHaveBeenCalled();
    act(() => useAppFocusStore.setState({ isForeground: true }));
    expect(markAsRead).toHaveBeenCalledWith("c", "1");
    act(() => { handleBack(); });
    act(() => useMessageStore.setState({ messagesByChannel: { c: [{ id: "2" } as Message] } }));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    act(open);
    expect(markAsRead).toHaveBeenLastCalledWith("c", "2");
  });
});
