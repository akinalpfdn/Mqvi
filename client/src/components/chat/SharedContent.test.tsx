import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useMessageStore } from "../../stores/messageStore";
import { useServerStore } from "../../stores/serverStore";
import { useMemberStore } from "../../stores/memberStore";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import { useChannelStore } from "../../stores/channelStore";
import { useChannelPermissionStore } from "../../stores/channelPermissionStore";
import { useUIStore } from "../../stores/uiStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import { handleBack } from "../../utils/backStack";
import type { CategoryWithChannels, DMChannelWithUser, DMMessage, Message, User } from "../../types";
import PanelTabBar from "../layout/PanelTabBar";
import SharedContentButton from "./SharedContent";

vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => true, useIsTouch: () => true }));
const author = { id: "u", username: "Azra" } as User;
const channel = { id: "d", other_user: author, status: "accepted" } as DMChannelWithUser;
const image = { id: "a", dm_message_id: "m", filename: "picture.jpg", file_url: "/picture.jpg",
  file_size: 42, mime_type: "image/jpeg" };
const message = { id: "m", user_id: author.id, author, dm_channel_id: "d", encryption_version: 0,
  created_at: "2026-10-02T10:00:00Z", content: "https://example.org/watch?token=private", attachments: [image] } as DMMessage;
const open = () => fireEvent.click(screen.getByRole("button", { name: /Shared content/ }));
const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const dm = () => render(<SharedContentButton mobile mode="dm" channelId="d" name="Azra" />);

beforeEach(() => {
  useAuthStore.setState({ user: { id: "me" } as User });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
  useUIStore.setState({ ...useUIStore.getInitialState(), singleConversation: true });
  useServerStore.setState({ activeServerId: "s" });
  useChannelStore.setState({ categories: [{ channels: [{ id: "c", name: "general" }] }] as CategoryWithChannels[] });
  useChannelPermissionStore.setState({ fetchedChannels: new Set(["c"]), overridesByChannel: { c: [] } });
  useMemberStore.setState({ membersByServer: {} });
  useFileViewerStore.getState().close();
  useDMStore.setState({ ...useDMStore.getInitialState(), channels: [channel], messagesByChannel: { d: [
    { ...message, id: "old", attachments: [{ ...image, filename: "old.jpg" }] },
    { ...message, id: "sealed", encryption_version: 1, content: null, attachments: [{ ...image, filename: "locked.jpg" }] },
    { ...message, id: "doc", attachments: [{ ...image, filename: "plan.pdf", mime_type: "application/pdf" }], content: null },
    message,
  ] }, resyncChannel: vi.fn(async () => ["sealed", "doc", "m"]) });
});

it("keeps the avatar separate from the DM title and goes back without closing the chat", async () => {
  const ui = useUIStore.getState();
  ui.openTab("d", "dm", "Azra");
  render(<PanelTabBar panelId={ui.activePanelId} />);
  fireEvent.click(screen.getByRole("button", { name: "Azra" }));
  expect(useProfileCardStore.getState().target?.user.id).toBe("u");
  expect(useDMStore.getState().resyncChannel).not.toHaveBeenCalled();
  useProfileCardStore.getState().close();
  open();
  await screen.findByRole("button", { name: "picture.jpg" });
  expect(screen.getByRole("tab", { name: "Media" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByLabelText("old.jpg")).toBeNull();
  expect(screen.queryByLabelText("locked.jpg")).toBeNull();
  expect(document.body.innerHTML).not.toContain("token=private");
  tab("Files");
  fireEvent.click(screen.getByText("plan.pdf"));
  expect(useFileViewerStore.getState().item?.filename).toBe("plan.pdf");
  act(() => useFileViewerStore.getState().close());
  act(() => { handleBack(); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useUIStore.getState().panels[ui.activePanelId].activeTabId).toBeTruthy();
  expect(useDMStore.getState().scrollToMessageId).toBeNull();
});

it("previews adjacent content, cancels short or vertical drags and leaves Back to the first tab", async () => {
  dm();
  open();
  await screen.findByRole("tabpanel", { name: "Media" });
  const drag = (dx: number, dy = 0) => {
    const pane = screen.getByRole("tabpanel");
    const point = { clientX: 180 + dx, clientY: 170 + dy };
    fireEvent.touchStart(pane, { touches: [{ clientX: 180, clientY: 170 }] });
    fireEvent.touchMove(pane, { touches: [point] });
    return () => fireEvent.touchEnd(pane, { touches: [], changedTouches: [point] });
  };
  drag(-80, 140)();
  expect(screen.queryByText("example.org")).toBeNull();
  const cancel = drag(-30);
  expect(screen.getByText("example.org").closest("[inert]")).toHaveAttribute("aria-hidden", "true");
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Media");
  cancel();
  expect(screen.queryByText("example.org")).toBeNull();
  drag(-120)();
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Links");
  drag(-120)();
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Files");
  drag(140)();
  drag(140)();
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Media");
  expect(useDMStore.getState().resyncChannel).toHaveBeenCalledTimes(1);
  drag(140)();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("slides directly across two tabs and ignores the old finish when the target changes", async () => {
  dm();
  open();
  const media = await screen.findByRole("tabpanel", { name: "Media" });
  const track = media.parentElement!;
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  Object.defineProperty(track, "animate", { value: animate });
  Object.defineProperty(track, "clientWidth", { value: 360 });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    tab("Files");
    expect(media).toHaveAttribute("data-side", "-1");
    expect(screen.queryByText("example.org")).toBeNull();
    const files = screen.getByRole("tabpanel", { name: "Files" });
    tab("Links");
    const [first, last] = animate.mock.results;
    expect(first.value.cancel).toHaveBeenCalledOnce();
    act(() => first.value.onfinish());
    expect(files).toHaveAttribute("data-side", "1");
    act(() => last.value.onfinish());
    expect(files).not.toBeInTheDocument();
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Links");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps keyboard focus and the selected page together on desktop with reduced motion", async () => {
  render(<SharedContentButton mode="dm" channelId="d" name="Azra" />);
  open();
  const media = await screen.findByRole("tabpanel", { name: "Media" });
  const track = media.parentElement!;
  const animate = vi.fn();
  Object.defineProperty(track, "animate", { value: animate });
  Object.defineProperty(track, "clientWidth", { value: 600 });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try {
    fireEvent.keyDown(screen.getByRole("tab", { name: "Media" }), { key: "End" });
    const files = screen.getByRole("tab", { name: "Files" });
    expect(files).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Files");
    fireEvent.keyDown(files, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Media" })).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Media");
    expect(animate).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("jumps from a link to its source and never fetches a link preview", async () => {
  dm();
  open();
  tab("Links");
  fireEvent.click(await screen.findByText("example.org"));
  expect(useDMStore.getState().scrollToMessageId).toBe("m");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("hides cached attachments on a failed refresh, retries, then reacts to blocks", async () => {
  vi.mocked(useDMStore.getState().resyncChannel).mockRejectedValueOnce(new Error("offline"));
  dm();
  open();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByLabelText("picture.jpg")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Retry|Try again/ }));
  fireEvent.click(await screen.findByLabelText("picture.jpg"));
  expect(useFileViewerStore.getState().item?.filename).toBe("picture.jpg");
  act(() => useBlockStore.setState({ blockedUserIds: ["u"] }));
  expect(screen.queryByLabelText("picture.jpg")).toBeNull();
  expect(useFileViewerStore.getState().item).toBeNull();
});

it("waits for access and does not load a pending or deleted conversation", () => {
  useDMStore.setState({ channels: [{ ...channel, status: "pending" }] });
  dm();
  open();
  act(() => useDMStore.setState({ channels: [{ ...channel, other_user: { ...author, deleted_at: "2026-01-01" } }] }));
  expect(useDMStore.getState().resyncChannel).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeInTheDocument();
});

it("opens the text channel from its mobile title and swipes back to the same tab", async () => {
  const ui = useUIStore.getState();
  ui.openTab("c", "text", "general");
  useMessageStore.setState({ resyncChannel: async () => [], messagesByChannel: {} });
  render(<PanelTabBar panelId={ui.activePanelId} />);
  open();
  const page = (await screen.findByRole("tabpanel")).closest(".phone-page")!;
  fireEvent.touchStart(page, { touches: [{ clientX: 60, clientY: 180 }] });
  fireEvent.touchMove(page, { touches: [{ clientX: 340, clientY: 184 }] });
  fireEvent.touchEnd(page);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useUIStore.getState().panels[ui.activePanelId].activeTabId).toBeTruthy();
});

it("groups channel media by day and removes deleted, blocked and revoked items without touching DM state", async () => {
  const refresh = vi.fn(async () => ["m", "v"]);
  const photo: Message = { ...message, channel_id: "c", mentions: [], role_mentions: [], attachments: [{ ...image, message_id: "m", thumb_url: "/small.jpg" }] };
  const video = { ...photo, user_id: "other", id: "v", created_at: "2026-10-04T12:00:00Z",
    attachments: [{ ...photo.attachments[0], id: "b", mime_type: "video/mp4", filename: "clip.mp4" }] };
  useMessageStore.setState({ resyncChannel: refresh, messagesByChannel: { c: [photo, video] } });
  render(<SharedContentButton mode="text" channelId="c" serverId="s" name="general" />);
  open();
  await screen.findByLabelText("picture.jpg");
  expect(refresh).toHaveBeenCalledWith("c", "s");
  expect(useDMStore.getState().resyncChannel).not.toHaveBeenCalled();
  expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(2);
  expect(document.querySelector(".shared-grid button")).toHaveAttribute("aria-label", "clip.mp4");
  act(() => useBlockStore.setState({ blockedUserIds: ["other"] }));
  expect(screen.queryByLabelText("clip.mp4")).toBeNull();
  act(() => useMessageStore.setState({ messagesByChannel: { c: [] } }));
  expect(screen.queryByLabelText("picture.jpg")).toBeNull();
  act(() => useMemberStore.setState({ membersByServer: { s: [{ ...author, id: "me", effective_permissions: 0, roles: [] }] } }));
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("scopes the strip to verified media and returns from the viewer to the same grid", async () => {
  dm();
  open();
  const tile = await screen.findByRole("button", { name: "picture.jpg" });
  fireEvent.click(tile);
  const previews = screen.getByRole("group", { name: "Media previews" });
  expect(previews.querySelectorAll("button")).toHaveLength(1);
  expect(screen.getByRole("dialog", { name: "picture.jpg" })).toBeInTheDocument();
  act(() => { handleBack(); });
  expect(screen.queryByRole("dialog", { name: "picture.jpg" })).toBeNull();
  expect(screen.getByRole("button", { name: "picture.jpg" })).toBe(tile);
  fireEvent.click(tile);
  fireEvent.click(screen.getByLabelText("Go to message"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useDMStore.getState().scrollToMessageId).toBe("m");
});
