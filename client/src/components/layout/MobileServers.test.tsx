import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as directory from "../../api/discovery";
import * as api from "../../api/servers";
import { useServerStore } from "../../stores/serverStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useChannelStore } from "../../stores/channelStore";
import { useMemberStore } from "../../stores/memberStore";
import { useRoleStore } from "../../stores/roleStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useUIStore } from "../../stores/uiStore";
import { useAuthStore } from "../../stores/authStore";
import { Permissions } from "../../utils/permissions";
import { handleBack } from "../../utils/backStack";
import type { CategoryWithChannels, MemberWithRoles, Server, User, VoiceState } from "../../types";
import DiscoveryOverlay from "../discovery/DiscoveryOverlay";
import QuickSwitcher from "../shared/QuickSwitcher";
import AddServerModal from "../servers/AddServerModal";
import ServerList from "./ServerList";

vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));
const a = { id: "a", name: "İzmir", owner_id: "me" } as Server;
const b = { id: "b", name: "Ankara" } as Server;
const mount = () => render(<ServerList phone onAddServer={vi.fn()} onCreateChannel={vi.fn()}
  onMuteServer={vi.fn()} onInviteServer={vi.fn()} renderServerBody={(id) => <div>tree-{id}</div>} />);

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useMobileStore.setState(useMobileStore.getInitialState());
  useMobileStore.getState().showRoot("servers");
  useUIStore.setState({ singleConversation: true, discoveryOpen: false, quickSwitcherOpen: false });
  useAuthStore.setState({ user: { id: "me" } as User });
  useServerStore.setState({ ...useServerStore.getInitialState(), servers: [a, b], activeServerId: "a" });
  useMemberStore.setState(useMemberStore.getInitialState());
  useVoiceStore.setState({ voiceStates: {} });
  useChannelStore.setState(useChannelStore.getInitialState());
  useReadStateStore.setState({ unreadCounts: { chat: 4, silent: 8, other: 2 },
    channelServerMap: { chat: "a", silent: "a", other: "b" } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("updates live voice and unread counts without counting muted channels or servers", () => {
  useChannelStore.setState({ mutedChannelIds: new Set(["silent"]) });
  useServerStore.setState({ mutedServerIds: new Set(["b"]) });
  mount();
  expect(screen.getByLabelText("4 unread messages")).toBeInTheDocument();
  expect(screen.queryByLabelText("2 unread messages")).toBeNull();
  act(() => {
    useServerStore.setState({ mutedServerIds: new Set(["a"]) });
    useVoiceStore.setState({ voiceStates: { room: [{ server_id: "a", user_id: "u" } as VoiceState] } });
  });
  expect(screen.getByText("1 in voice")).toBeInTheDocument();
  expect(screen.queryByLabelText("4 unread messages")).toBeNull();
  expect(screen.getByLabelText("2 unread messages")).toBeInTheDocument();
});

it("restores search and scroll on back, revalidates each visit and leaves messages unread", () => {
  const fetch = vi.spyOn(useChannelStore.getState(), "fetchChannels").mockResolvedValue();
  vi.spyOn(useMemberStore.getState(), "fetchMembers").mockResolvedValue();
  vi.spyOn(useRoleStore.getState(), "fetchRoles").mockResolvedValue();
  vi.spyOn(useServerStore.getState(), "fetchActiveServer").mockResolvedValue();
  const read = vi.spyOn(useReadStateStore.getState(), "markAsRead");
  useChannelStore.setState({ categories: [{ category: { id: "group" }, channels: [{ id: "chat" }] } as CategoryWithChannels] });
  const { container } = mount();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "izmir" } });
  expect(screen.queryByText("Ankara")).toBeNull();
  const list = container.querySelector(".inbox-list")!;
  fireEvent.scroll(list, { target: { scrollTop: 110 } });
  fireEvent.click(screen.getByText("İzmir"));
  expect(screen.getByText("tree-a")).toBeInTheDocument();
  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  act(() => { handleBack(); });
  expect(screen.getByRole("searchbox")).toHaveValue("izmir");
  expect(list.scrollTop).toBe(110);
  fireEvent.click(screen.getByText("İzmir"));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(read).not.toHaveBeenCalled();
  expect(useChannelStore.getState().selectedChannelId).toBeNull();
});

it("scopes server actions to live permissions and prevents the owner from leaving", () => {
  useMemberStore.setState({ membersByServer: { a: [{ id: "me", effective_permissions: Permissions.Admin } as MemberWithRoles] } });
  mount();
  fireEvent.contextMenu(screen.getByText("İzmir"));
  const menu = within(screen.getByRole("dialog", { name: "İzmir" }));
  expect(menu.getByText("Server Settings")).toBeInTheDocument();
  expect(menu.getByText("Invite Friends")).toBeInTheDocument();
  expect(menu.getByText("Leave Server")).toBeDisabled();
  act(() => { useMemberStore.setState({ membersByServer: {} }); });
  expect(menu.queryByText("Server Settings")).toBeNull();
  expect(menu.queryByText("Invite Friends")).toBeNull();
  act(() => { useServerStore.getState().handleServerDelete("a"); });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["pending", "invalid", "joined", "dismissed"])("handles %s invitations from an empty list", async (status) => {
  useServerStore.setState({ servers: [], activeServerId: null });
  const enter = vi.fn();
  const close = vi.fn();
  vi.spyOn(api, "joinServer").mockResolvedValue(status === "invalid" ? { success: false } :
    { success: true, data: status === "pending" ? { pending: true } : { pending: false, server: b } });
  const { unmount } = render(<AddServerModal onEntered={enter} onClose={close} />);
  fireEvent.click(screen.getByText("Join Server"));
  const input = screen.getByPlaceholderText("Enter an invite code");
  fireEvent.change(input, { target: { value: "invite" } });
  await act(async () => {
    fireEvent.submit(input.closest("form")!);
    if (status === "dismissed") unmount();
  });
  if (status === "invalid") expect(screen.getByRole("alert")).toBeInTheDocument();
  if (status === "joined") expect(enter).toHaveBeenCalledWith("b");
  else expect(enter).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(status === "pending" || status === "joined" ? 1 : 0);
  expect(useServerStore.getState().activeServerId).toBeNull();
  expect(useServerStore.getState().servers).toHaveLength(status === "joined" || status === "dismissed" ? 1 : 0);
});

it("returns to the centered choices without navigating on a late invite response", async () => {
  const enter = vi.fn();
  const close = vi.fn();
  vi.spyOn(api, "joinServer").mockResolvedValue({ success: true, data: { pending: false, server: b } });
  render(<AddServerModal onEntered={enter} onClose={close} />);
  const dialog = screen.getByRole("dialog", { name: "Add Server" });
  expect(dialog.closest(".mobile-bottom-sheet")).toBeNull();
  fireEvent.click(within(dialog).getByText("Join Server"));
  const code = screen.getByPlaceholderText("Enter an invite code");
  fireEvent.change(code, { target: { value: "invite" } });
  await act(async () => {
    fireEvent.submit(code.closest("form")!);
    handleBack();
  });
  expect(screen.getByText("Create Server")).toBeInTheDocument();
  expect(enter).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  act(() => { handleBack(); });
  expect(close).toHaveBeenCalledOnce();
});

it("keeps one server filter and opens channel and DM search from the server menu", () => {
  mount();
  render(<QuickSwitcher />);
  expect(screen.getByRole("searchbox")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Quick Switcher" })).toBeNull();
  act(() => { useMobileStore.getState().showServer("a"); });
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByText("Quick Switcher"));
  expect(screen.getByPlaceholderText("Search channels and DMs...")).toBeInTheDocument();
  act(() => { handleBack(); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useMobileStore.getState().serverPageId).toBe("a");
});

it("browses discovery without autofocus, retries a failed category and closes reports before the page", async () => {
  const server: directory.PublicServerListItem = {
    id: "public", name: "Public", icon_url: null, banner_url: null, description: "Open",
    category: "music", online_count: 2, member_count: 5, verified: false, featured: false,
    approval_required: true, is_member: false,
  };
  let fail = true;
  vi.spyOn(directory, "listPublicServers").mockImplementation(async ({ category, featured }) => {
    if (category === "music" && fail) return { success: false };
    const items = featured ? [] : [{ ...server, name: category ? "Music room" : "Public" }];
    return { success: true, data: { items, total: items.length } };
  });
  vi.spyOn(directory, "joinPublicServer").mockResolvedValue({ success: true, data: { pending: true } });
  useUIStore.getState().openDiscovery();
  render(<DiscoveryOverlay phone />);
  expect(await screen.findByText("Public")).toBeInTheDocument();
  expect(screen.getByRole("searchbox")).not.toHaveFocus();
  fireEvent.click(screen.getByText("Music"));
  expect(screen.queryByText("Public")).toBeNull();
  const retry = await screen.findByText("Could not load servers. Try again");
  fail = false;
  fireEvent.click(retry);
  expect(await screen.findByText("Music room")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Request to Join"));
  expect(await screen.findByText("Requested")).toBeDisabled();
  fireEvent.click(screen.getByTitle("Report"));
  expect(screen.getByText("Report Music room")).toBeInTheDocument();
  act(() => { handleBack(); });
  expect(screen.queryByText("Report Music room")).toBeNull();
  expect(useUIStore.getState().discoveryOpen).toBe(true);
  act(() => { handleBack(); });
  expect(useUIStore.getState().discoveryOpen).toBe(false);
});

it("saves a drag once, ignores cancellation and does not reorder a filtered list", async () => {
  const save = vi.spyOn(api, "reorderServers").mockResolvedValue({ success: true, data: [b, a] });
  const { container } = mount();
  const grip = screen.getByRole("slider", { name: "Reorder İzmir" });
  Object.defineProperty(grip, "setPointerCapture", { value: vi.fn() });
  const rows = container.querySelectorAll("[data-server-row]");
  rows.forEach((row, index) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 72 * index, 360, 72)));
  vi.spyOn(container.querySelector(".inbox-list")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 500));
  const input = { pointerId: 1, isPrimary: true, button: 0, clientY: 36 };
  fireEvent.pointerDown(grip, input);
  expect(rows[0]).toHaveAttribute("data-held");
  fireEvent.pointerMove(grip, { ...input, clientY: 111 });
  fireEvent.pointerCancel(grip, input);
  expect(save).not.toHaveBeenCalled();
  expect(rows[0]).not.toHaveAttribute("data-held");
  fireEvent.pointerDown(grip, input);
  await act(async () => { fireEvent.pointerUp(grip, { ...input, clientY: 111 }); });
  expect(save).toHaveBeenCalledExactlyOnceWith([{ id: "b", position: 0 }, { id: "a", position: 1 }]);
  expect(grip).toHaveAttribute("aria-valuenow", "2");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "izmir" } });
  expect(screen.queryByRole("slider")).toBeNull();
});

it.each([60, 120])("scrolls the same distance over half a second at %i Hz and stops on cancel", (hz) => {
  const { container } = mount();
  const grip = screen.getByRole("slider", { name: "Reorder İzmir" });
  Object.defineProperty(grip, "setPointerCapture", { value: vi.fn() });
  const list = container.querySelector<HTMLElement>(".inbox-list")!;
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 500));
  let top = 0;
  Object.defineProperty(list, "scrollTop", { get: () => top, set: (v: number) => { top = Math.round(v); } });
  const input = { pointerId: 1, isPrimary: true, button: 0, clientY: 36 };
  fireEvent.pointerDown(grip, input);
  vi.spyOn(performance, "now").mockReturnValue(100);
  let next: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { next = cb; return 99; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => { next = undefined; });
  fireEvent.pointerMove(grip, { ...input, clientY: 490 });
  for (let i = 1; i <= hz / 2; i++) next?.(100 + i * 1000 / hz);
  expect(top).toBe(210);
  next?.(2000);
  expect(top).toBeLessThanOrEqual(224);
  fireEvent.pointerCancel(grip, input);
  expect(next).toBeUndefined();
});

const desiredOrder = [{ id: "b", position: 0 }, { id: "a", position: 1 }];

it("keeps the pending order through ready and merges HTTP positions with live membership", async () => {
  const c = { ...a, id: "c" };
  const renamed = { ...b, name: "new" };
  vi.spyOn(api, "reorderServers").mockResolvedValue({ success: true, data: [b, a] });
  const save = useServerStore.getState().reorderServers(desiredOrder);
  useServerStore.getState().setServersFromReady([a, renamed, c]);
  expect(useServerStore.getState().servers).toEqual([renamed, a, c]);
  await save;
  expect(useServerStore.getState().servers).toEqual([renamed, a, c]);
});

it("uses the server order after another device changes it and never revives a removed membership", async () => {
  const c = { ...a, id: "c" };
  vi.spyOn(api, "reorderServers").mockResolvedValue({ success: true, data: [c, a, b] });
  const save = useServerStore.getState().reorderServers(desiredOrder);
  useServerStore.getState().setServersFromReady([a, c]);
  await save;
  expect(useServerStore.getState().servers).toEqual([c, a]);
});

it("rolls back to the last ready order if denied or if reconciliation fails", async () => {
  const c = { ...a, id: "c" };
  vi.spyOn(api, "reorderServers").mockResolvedValueOnce({ success: false, httpStatus: 403 })
    .mockResolvedValueOnce({ success: false, httpStatus: 500 });
  const read = vi.spyOn(api, "getMyServers").mockRejectedValue(new Error("offline"));
  const save = useServerStore.getState().reorderServers(desiredOrder);
  useServerStore.getState().setServersFromReady([c, a, b]);
  expect(await save).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(useServerStore.getState().servers).toEqual([c, a, b]);
  expect(await useServerStore.getState().reorderServers([...desiredOrder, { id: "c", position: 2 }])).toBe(false);
  expect(read).toHaveBeenCalledOnce();
  expect(useServerStore.getState().servers).toEqual([c, a, b]);
  expect(useServerStore.getState().orderRequest).toBeNull();
});

it.each(["committed", "ready", "reset"])("reconciles a lost reorder reply without replaying it (%s)", async (event) => {
  const save = vi.spyOn(api, "reorderServers").mockResolvedValue({ success: false, httpStatus: 0 });
  vi.spyOn(api, "getMyServers").mockImplementation(async () => {
    if (event === "reset") useServerStore.setState(useServerStore.getInitialState());
    if (event === "ready") useServerStore.getState().setServersFromReady([a, b]);
    return { success: true, data: [b, a] };
  });
  expect(await useServerStore.getState().reorderServers(desiredOrder)).toBe(event === "committed");
  expect(save).toHaveBeenCalledOnce();
  expect(useServerStore.getState().servers).toEqual(event === "reset" ? [] : event === "ready" ? [a, b] : [b, a]);
});

it("rolls back a failed reorder without undoing live updates or restoring the previous account", async () => {
  const save = vi.spyOn(api, "reorderServers").mockResolvedValue({ success: false });
  const order = [{ id: "b", position: 0 }, { id: "a", position: 1 }];
  const first = useServerStore.getState().reorderServers(order);
  const second = useServerStore.getState().reorderServers(order);
  useServerStore.setState({ servers: [{ ...b, name: "renamed" }, a] });
  expect(await second).toBe(false);
  expect(await first).toBe(false);
  expect(save).toHaveBeenCalledOnce();
  expect(useServerStore.getState().servers).toEqual([a, { ...b, name: "renamed" }]);
  const old = useServerStore.getState().reorderServers(order);
  useServerStore.setState(useServerStore.getInitialState());
  await old;
  expect(useServerStore.getState().servers).toEqual([]);
});
