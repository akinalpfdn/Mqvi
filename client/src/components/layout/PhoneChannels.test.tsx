import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as channels from "../../api/channels";
import * as invites from "../../api/invites";
import * as servers from "../../api/servers";
import { useAuthStore } from "../../stores/authStore";
import { useChannelStore } from "../../stores/channelStore";
import { useChannelPermissionStore } from "../../stores/channelPermissionStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useServerStore } from "../../stores/serverStore";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useUIStore } from "../../stores/uiStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { Permissions } from "../../utils/permissions";
import { handleBack } from "../../utils/backStack";
import type { CategoryWithChannels, MemberWithRoles, Message, Server, User, VoiceState } from "../../types";
import ChannelTree from "./ChannelTree";
import OngoingCallBar from "./OngoingCallBar";
import { useCallMotion } from "./useCallMotion";
import MemberList from "./MemberList";
import InviteCard from "../chat/InviteCard";
import { usePhoneChannelAccess } from "../../hooks/usePhoneChannelAccess";

vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));
vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));

const base = Permissions.ReadMessages | Permissions.ViewChannel;
const makeMember = (id: string, permissions: number): MemberWithRoles => ({
  id, username: id, display_name: id === "other" ? "Işıl" : id, avatar_url: null, status: "online",
  custom_status: null, created_at: "", effective_permissions: permissions, roles: [],
});
function roster(permissions: number) {
  useMemberStore.setState({ membersByServer: { s: [makeMember("me", permissions), makeMember("other", base)] } });
}
const tree: CategoryWithChannels[] = [{
  category: { id: "group", name: "General", server_id: "s", position: 0 },
  channels: ["İstanbul", "Lounge"].map((name, index) => ({
    id: index ? "voice" : "text", type: index ? "voice" : "text", category_id: "group", name,
    topic: null, position: index, user_limit: 0, bitrate: 0, created_at: "",
  })),
}];
const join = vi.fn();
function Access() {
  const tab = useUIStore((s) => {
    const panel = s.panels[s.activePanelId];
    return panel.tabs.find((t) => t.id === panel.activeTabId);
  });
  usePhoneChannelAccess(tab);
  return null;
}
function mount() {
  return render(<><ChannelTree serversOnly onJoinVoice={join} /><Access /></>);
}
function active() {
  const ui = useUIStore.getState();
  return ui.panels[ui.activePanelId].activeTabId;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useUIStore.setState({ ...useUIStore.getInitialState(), singleConversation: true });
  useMobileStore.setState(useMobileStore.getInitialState());
  useMobileStore.getState().showServer("s");
  useSidebarStore.setState({ expandedSections: {} });
  useAuthStore.setState({ user: { id: "me" } as User });
  useServerStore.setState({ ...useServerStore.getInitialState(), activeServerId: "s",
    servers: [{ id: "s", name: "Studio", icon_url: null, owner_id: "owner", e2ee_enabled: false }] });
  useChannelStore.setState({ ...useChannelStore.getInitialState(), categories: tree });
  useChannelPermissionStore.setState({ fetchedChannels: new Set(["voice", "text"]), overridesByChannel: { voice: [], text: [] } });
  useMemberStore.setState({ ...useMemberStore.getInitialState(), onlineUserIds: new Set(["me"]) });
  roster(base);
  useVoiceStore.setState({ currentVoiceChannelId: null, voiceStates: {} });
  useReadStateStore.setState({ ...useReadStateStore.getInitialState(), unreadCounts: { text: 3 } });
  useMessageStore.setState(useMessageStore.getInitialState());
  join.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("marks a mention that arrives live in a channel never opened", () => {
  mount();
  expect(screen.queryByLabelText("Unseen mention")).toBeNull();
  act(() => useMessageStore.getState().handleMessageCreate(
    // Only the fields the mark reads.
    { id: "m", channel_id: "text", user_id: "other", created_at: "2026", mentions: ["me"] } as Message,
  ));
  expect(screen.getByLabelText("Unseen mention")).toBeInTheDocument();
  expect(useMessageStore.getState().messagesByChannel.text).toBeUndefined();
});

it("retains collapsed categories through Turkish search, and respects mute and seen mentions", () => {
  useMessageStore.setState({ messagesByChannel: { text: [
    { id: "m", user_id: "other", created_at: "2026", mentions: ["me"] } as Message,
  ] } });
  mount();
  expect(screen.getByLabelText("Unseen mention")).toBeInTheDocument();
  fireEvent.click(screen.getByText("General"));
  expect(screen.queryByText("İstanbul")).toBeNull();
  expect(screen.getByLabelText("3 unread messages")).toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "Search channels" });
  fireEvent.change(search, { target: { value: "istanbul" } });
  expect(screen.getByText("İstanbul")).toBeInTheDocument();
  expect(screen.queryByText("Lounge")).toBeNull();
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByText("İstanbul")).toBeNull();
  fireEvent.click(screen.getByText("General"));
  act(() => useReadStateStore.setState({ lastMentionSeen: { text: { at: "2026", messageId: "m" } } }));
  expect(screen.queryByLabelText("Unseen mention")).toBeNull();
  act(() => useChannelStore.setState({ mutedChannelIds: new Set(["text"]) }));
  expect(screen.queryByLabelText("3 unread messages")).toBeNull();
  expect(join).not.toHaveBeenCalled();
});

it("lets members view participants without joining and admits a single explicit join", async () => {
  useVoiceStore.setState({ voiceStates: { voice: [{ user_id: "other", username: "guest", server_id: "s" } as VoiceState] } });
  mount();
  fireEvent.click(screen.getByText("Lounge"));
  fireEvent.click(screen.getByRole("button", { name: "Participants in Lounge (1)" }));
  expect(screen.getByText("guest")).toBeInTheDocument();
  expect(join).not.toHaveBeenCalled();
  act(() => roster(base | Permissions.ConnectVoice));
  let finish!: () => void;
  join.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  fireEvent.click(screen.getByText("Lounge"));
  fireEvent.click(screen.getByText("Lounge"));
  expect(join).toHaveBeenCalledTimes(1);
  await act(async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "voice" });
    finish();
  });
  expect(active()).toBeTruthy();
});

function VoiceEntry() {
  const tab = useUIStore((s) => {
    const panel = s.panels[s.activePanelId];
    return panel.tabs.find((t) => t.id === panel.activeTabId);
  });
  const { stack, enteringRoom, enterRoom } = useCallMotion(tab);
  return <>
    <OngoingCallBar enteringRoom={enteringRoom} onToggleMute={vi.fn()} onDisconnect={vi.fn()} />
    <div data-testid="stack" ref={stack}>
      <ChannelTree serversOnly onJoinVoice={join} onVoiceEntry={enterRoom} />
    </div>
  </>;
}

it.each([true, false])("reserves the call bar until entry settles (stay on server: %s)", async (stay) => {
  roster(base | Permissions.ConnectVoice);
  let finish!: () => void;
  join.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  render(<VoiceEntry />);
  const stack = screen.getByTestId("stack");
  const row = screen.getByText("Lounge").closest("button")!;
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 200, 300, 60));
  vi.spyOn(stack, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 10, 360, 700));
  fireEvent.click(row);
  act(() => useVoiceStore.setState({ currentVoiceChannelId: "voice", voiceJoinAcked: false }));
  expect(document.querySelector(".ongoing-call-bar")).toBeNull();
  if (!stay) act(() => useMobileStore.setState({ serverPageId: null }));
  await act(async () => finish());
  if (stay) {
    expect(stack.dataset.callMotion).toBe("restore");
    expect(stack.style.getPropertyValue("--call-origin")).toBe("170px 220px");
    expect(document.querySelector(".ongoing-call-bar")).toBeNull();
    act(() => useUIStore.getState().backFromMobileTab(active()!));
  }
  expect(active()).toBeNull();
  expect(stack.style.getPropertyValue("--call-origin")).toBe("");
  expect(document.querySelector(".ongoing-call-bar")).toBeInTheDocument();
});

it("offers scoped moderator actions and removes them after a demotion", () => {
  roster(base | Permissions.ManageChannels);
  mount();
  fireEvent.contextMenu(screen.getByText("İstanbul"));
  expect(screen.getByText("Channel Permissions")).toBeInTheDocument();
  act(() => roster(base));
  expect(screen.queryByText("Channel Permissions")).toBeNull();
  fireEvent.contextMenu(screen.getByText("İstanbul"));
  fireEvent.click(screen.getByText("Mute Channel"));
  expect(screen.getByRole("dialog", { name: "Mute Channel" })).toBeInTheDocument();
  act(() => { handleBack(); });
  expect(useMobileStore.getState().serverPageId).toBe("s");
});

it("searches collapsed offline members and keeps owner actions on the matching member", () => {
  roster(Permissions.Admin);
  render(<MemberList phone />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "isil" } });
  fireEvent.contextMenu(screen.getByText("Işıl"));
  const actions = within(screen.getByRole("dialog", { name: "Işıl" }));
  expect(actions.getByText("Kick")).toBeInTheDocument();
  expect(actions.getByText("Ban")).toBeInTheDocument();
  act(() => { handleBack(); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("searchbox")).toHaveValue("isil");
});

it.each(["delete", "read", "hidden", "offline"])("handles %s while reading a channel", async (reason) => {
  mount();
  fireEvent.click(screen.getByText("İstanbul"));
  expect(active()).toBeTruthy();
  if (reason === "delete") act(() => useChannelStore.getState().handleChannelDelete("text", "s"));
  else if (reason === "read") act(() => roster(Permissions.ViewChannel));
  else {
    vi.spyOn(channels, "getChannels").mockResolvedValue(reason === "offline"
      ? { success: false, httpStatus: 503 } : { success: true, data: [] });
    await act(async () => { await useChannelStore.getState().fetchChannels("s"); });
  }
  if (reason === "offline") expect(active()).toBeTruthy();
  else {
    expect(active()).toBeNull();
    expect(useChannelStore.getState().selectedChannelId).toBeNull();
  }
  expect(useMobileStore.getState().serverPageId).toBe("s");
});

it("routes an accepted in-chat invite to its own server with no channel selected", async () => {
  useUIStore.getState().openTab("dm", "dm", "friend");
  vi.spyOn(invites, "getInvitePreview").mockResolvedValue({ success: true,
    data: { server_name: "New", member_count: 3, server_icon_url: null } });
  vi.spyOn(servers, "joinServer").mockResolvedValue({ success: true, data: {
    pending: false, server: { id: "new", name: "New" } as Server,
  } });
  render(<InviteCard code="invite" />);
  const join = await screen.findByRole("button", { name: "Join" });
  expect(screen.getByRole("button", { name: "Copy Invite Link" }).textContent).toBe("");
  await act(async () => { fireEvent.click(join); });
  expect(useMobileStore.getState().serverPageId).toBe("new");
  expect(active()).toBeNull();
  expect(useChannelStore.getState().categories).toEqual([]);
});
