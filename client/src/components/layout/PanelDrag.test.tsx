import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useUIStore } from "../../stores/uiStore";
import { useMessageStore } from "../../stores/messageStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useBlockStore } from "../../stores/blockStore";
import { useAuthStore } from "../../stores/authStore";
import { useMemberStore } from "../../stores/memberStore";
import { useRoleStore } from "../../stores/roleStore";
import type { MemberWithRoles, Message, Role, User } from "../../types";
import SplitPaneContainer from "./SplitPaneContainer";

vi.mock("./ChatArea", () => ({ default: ({ channelId }: { channelId: string }) => <div>view-{channelId}</div> }));
vi.mock("../voice/VoiceRoom", () => ({ default: () => null }));
vi.mock("../dm/DMChat", () => ({ default: () => null }));
vi.mock("../p2p/P2PCallScreen", () => ({ default: () => null }));
vi.mock("../friends/FriendsView", () => ({ default: () => null }));
vi.mock("../guide/GuideView", () => ({ default: () => null }));

function Workspace() {
  const layout = useUIStore((s) => s.layout);
  return <SplitPaneContainer node={layout} sendTyping={vi.fn()} sendDMTyping={vi.fn()} />;
}

const ui = useUIStore.getState;
const hosts = () => document.querySelectorAll<HTMLElement>(".panel-host");
const pointer = { pointerId: 1, button: 0, isPrimary: true };
const point = vi.fn<() => Element | null>();
const originalHit = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
const animate = vi.fn(() => ({ cancel: vi.fn() }));

function hold(label: string, x = 730, y = 280) {
  fireEvent.pointerDown(screen.getByText(label), { ...pointer, clientX: 40, clientY: 20 });
  fireEvent.pointerMove(window, { ...pointer, clientX: x, clientY: y });
  act(() => vi.advanceTimersByTime(18));
}
function release(x = 730, y = 280) {
  fireEvent.pointerUp(window, { ...pointer, clientX: x, clientY: y });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("panel-tab-bar")) return new DOMRect(0, 0, 800, 34);
    if (this.classList.contains("panel-tab")) return new DOMRect(20, 0, 140, 30);
    if (this.classList.contains("panel-lifted")) return new DOMRect(300, 120, 240, 180);
    return new DOMRect(0, 0, 800, 600);
  });
  point.mockImplementation(() => hosts()[0]);
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () =>
    [document.body, document.querySelector(".panel-lifted .tab-label"), document.querySelector(".panel-lifted"), point()].filter(Boolean) });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  useUIStore.setState(useUIStore.getInitialState());
  useAuthStore.setState({ user: { id: "me" } as User });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: ["blocked"] });
  useReadStateStore.setState({ unreadCounts: { a: 4 } });
  useMessageStore.setState({ messagesByChannel: { a: [
    { content: "visible preview", user_id: "other" } as Message,
    { content: "blocked preview", user_id: "blocked" } as Message,
    { content: "||spoiler||", user_id: "me" } as Message,
  ] } });
  ui().openTab("a", "text", "Alpha");
  ui().openTab("b", "text", "Beta");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  animate.mockClear();
  if (originalHit) Object.defineProperty(document, "elementsFromPoint", originalHit);
  else Reflect.deleteProperty(document, "elementsFromPoint");
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
});

it.each([
  ["right", 730, 280, "horizontal", 1], ["left", 50, 280, "horizontal", 0],
  ["top", 400, 60, "vertical", 0], ["bottom", 400, 560, "vertical", 1],
] as const)("lifts the existing active view and settles into the %s split", (side, x, y, axis, index) => {
  render(<Workspace />);
  const content = screen.getByText("view-b");
  hold("Beta", x, y);
  expect(hosts()[0]).toHaveAttribute("data-drop", side);
  expect(screen.getByText("view-b")).toBe(content);
  expect(content.closest(".panel-lifted")).not.toBeNull();
  release(x, y);
  expect(ui().layout).toMatchObject({ type: "split", direction: axis });
  expect(hosts()[index]).toHaveTextContent("view-b");
  expect(screen.getByText("view-b")).toBe(content);
  expect(hosts()[index].querySelector(".panel-settling")).not.toBeNull();
  expect(document.querySelector(".panel-lifted, [data-drop]")).toBeNull();
});

it("previews a background tab without activating it until a successful drop", () => {
  render(<Workspace />);
  hold("Alpha");
  expect(screen.getByText("visible preview")).toBeInTheDocument();
  expect(screen.queryByText(/blocked preview|spoiler/)).toBeNull();
  expect(screen.queryByText("view-a")).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  release();
  expect(screen.queryByText("visible preview")).toBeNull();
  expect(useReadStateStore.getState().unreadCounts.a).toBe(4);
  expect(hosts()).toHaveLength(1);
  hold("Alpha");
  release();
  expect(hosts()).toHaveLength(2);
  expect(hosts()[1]).toHaveTextContent("view-a");
  expect(hosts()[1].dataset.panelId).toBe(ui().activePanelId);
});

it("should name who a previewed message mentions, also where the preview cuts the text", () => {
  const long = "x".repeat(90) + " <@d1> after the cut";
  useMemberStore.setState({ membersByServer: { s: [{ id: "d1", username: "deniz99", display_name: "Deniz" } as MemberWithRoles] } });
  useRoleStore.setState({ rolesByServer: { s: [{ id: "r1", name: "Crew" } as Role] } });
  useMessageStore.setState({ messagesByChannel: { a: [
    { content: "<@d1> and <@&r1>", user_id: "other" } as Message, { content: long, user_id: "other" } as Message,
  ] } });
  useUIStore.setState(useUIStore.getInitialState());
  ui().openTab("a", "text", "Alpha", { serverId: "s", serverName: "S", serverIconUrl: null });
  ui().openTab("b", "text", "Beta");
  render(<Workspace />);
  hold("Alpha");
  expect(screen.getByText("@Deniz and @Crew")).toBeInTheDocument();
  expect(document.querySelector(".panel-preview-card")).toHaveTextContent("x".repeat(90) + " @Deniz a");
  expect(document.querySelector(".panel-preview-card")?.textContent).not.toContain("<@");
  fireEvent.keyDown(window, { key: "Escape" });
  release();
});

it.each(["bar", "center"])("merges through the %s and removes an empty source", (zone) => {
  render(<Workspace />);
  hold("Beta");
  release();
  const moved = screen.getByText("view-b");
  point.mockImplementation(() => zone === "bar" ? hosts()[0].querySelector(".panel-tab-bar") : hosts()[0]);
  hold("Beta", 400, 260);
  expect(hosts()[0]).toHaveAttribute("data-drop", zone);
  release(400, 260);
  expect(hosts()).toHaveLength(1);
  expect(ui().panels[ui().activePanelId].tabs.map((t) => t.label)).toEqual(["Alpha", "Beta"]);
  expect(screen.getByText("view-b")).toBe(moved);
  expect(screen.queryByText("view-a")).toBeNull();
});

it("handles pointer cancellation, unmount and invalid drops without retaining a drag", () => {
  const { unmount } = render(<Workspace />);
  const original = ui().panels;
  hold("Beta");
  fireEvent.pointerCancel(window, pointer);
  expect(document.querySelector(".panel-lifted, [data-drop]")).toBeNull();
  hold("Beta", 200, 20);
  expect(hosts()[0]).not.toHaveAttribute("data-drop");
  release(200, 20);
  hold("Beta", 300, 300);
  release(300, 300);
  point.mockReturnValue(null);
  hold("Beta");
  release();
  expect(ui().panels).toBe(original);
  hold("Alpha");
  unmount();
  expect(document.body).not.toHaveClass("panel-dragging");
  expect(document.querySelector(".panel-preview-card")).toBeNull();
});

it("retires an inactive preview if the tab disappears before release", () => {
  render(<Workspace />);
  hold("Alpha");
  const id = ui().activePanelId;
  act(() => ui().closeTab(id, ui().panels[id].tabs[0].id));
  expect(screen.queryByText("visible preview")).toBeNull();
  expect(document.body).not.toHaveClass("panel-dragging");
  release();
  expect(hosts()).toHaveLength(1);
  expect(screen.getByText("view-b")).toBeInTheDocument();
});

it("leaves ordinary clicks alone and skips the animations with reduced motion", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  render(<Workspace />);
  hold("Beta", 43, 22);
  expect(document.querySelector(".panel-lifted")).toBeNull();
  release(43, 22);
  fireEvent.click(screen.getByText("Alpha"));
  expect(screen.getByText("view-a")).toBeInTheDocument();
  hold("Alpha");
  release();
  expect(hosts()).toHaveLength(2);
  expect(animate).not.toHaveBeenCalled();
});

it("keeps sibling surfaces and routes nested resize to the right split", () => {
  render(<Workspace />);
  hold("Beta");
  release();
  const sibling = screen.getByText("view-a");
  const strip = hosts()[1].querySelector(".panel-tabs");
  const panel = ui().activePanelId;
  act(() => ui().openTab("c", "text", "Gamma"));
  const gamma = screen.getByText("view-c");
  expect(hosts()[1].querySelector(".panel-tabs")).toBe(strip);
  act(() => ui().splitPanel(panel, "vertical", ui().panels[panel].tabs[0].id, "before"));
  expect(screen.getByText("view-a")).toBe(sibling);
  expect(screen.getByText("view-c")).toBe(gamma);
  expect(screen.getByText("view-b")).not.toBe(gamma);
  const handle = document.querySelector(".split-handle.vertical")!;
  fireEvent.mouseDown(handle, { clientY: 300 });
  fireEvent.mouseMove(document, { clientY: 450 });
  fireEvent.mouseUp(document);
  expect(ui().layout).toMatchObject({ ratio: .5, children: [
    { type: "leaf" }, { type: "split", ratio: .75 },
  ] });
  expect(screen.getByText("view-c")).toBe(gamma);
  const slots = document.querySelectorAll<HTMLElement>(".split-slot");
  expect(slots[0].style.width).toBe("calc(50% - 2px)");
  expect(slots[1].style.left).toBe("calc(50% + 2px)");
  expect(slots[1].style.height).toBe("calc(75% - 3px)");
  expect(slots[2].style.top).toBe("calc(75% + 1px)");
});

it.each([true, false])("preserves the visible chat during a non-empty merge (moving active: %s)", (active) => {
  render(<Workspace />);
  hold("Beta");
  release();
  const from = ui().activePanelId;
  const to = hosts()[0].dataset.panelId!;
  act(() => ui().openTab("c", "text", "Gamma"));
  const visible = screen.getByText("view-c");
  const moved = ui().panels[from].tabs[active ? 1 : 0];
  act(() => ui().moveTab(from, to, moved.id));
  expect(hosts()).toHaveLength(2);
  expect(ui().activePanelId).toBe(to);
  expect(hosts()[0]).toHaveTextContent(active ? "view-c" : "view-b");
  expect(hosts()[1]).toHaveTextContent(active ? "view-b" : "view-c");
  expect(screen.getByText("view-c")).toBe(visible);
  expect(screen.queryByText("view-a")).toBeNull();
  act(() => ui().closeTab(to, moved.id));
  expect(screen.getByText("view-a")).toBeInTheDocument();
  expect(hosts()[1]).toHaveTextContent(active ? "view-b" : "view-c");
});

it("does not drop through an unrelated overlay", () => {
  render(<Workspace />);
  const before = ui().panels;
  hold("Beta");
  expect(hosts()[0]).toHaveAttribute("data-drop", "right");
  const modal = document.createElement("dialog");
  vi.spyOn(document, "elementsFromPoint").mockReturnValue([document.body, modal, hosts()[0]]);
  release();
  expect(ui().panels).toBe(before);
  expect(document.body).not.toHaveClass("panel-dragging");
  expect(document.querySelector("[data-drop]")).toBeNull();
});
