import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { useChannelStore } from "../../stores/channelStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import * as profileApi from "../../api/profile";
import { useAuthStore } from "../../stores/authStore";
import { useConfirmStore } from "../../stores/confirmStore";
import { useServerStore } from "../../stores/serverStore";
import { useMemberStore } from "../../stores/memberStore";
import { useSettingsStore, type SettingsTab } from "../../stores/settingsStore";
import { useSettingsBadgeStore } from "../../stores/settingsBadgeStore";
import type { CategoryWithChannels, User, Server, MemberWithRoles } from "../../types";
import { handleBack } from "../../utils/backStack";
import { Permissions } from "../../utils/permissions";
import ConfirmDialog from "../shared/ConfirmDialog";
import SettingsModal from "./SettingsModal";
import SettingsNav from "./SettingsNav";

vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => true, useIsTouch: () => true, useMediaQuery: () => false }));
vi.mock("../../hooks/useLogout", () => ({ useLogout: () => vi.fn() }));
vi.mock("./ChannelPermissionEditor", () => ({ default: () => null }));
vi.mock("./VoiceSettings", () => ({ default: () => null }));
vi.mock("./StorageUsage", () => ({ default: () => <span>Storage</span> }));
vi.mock("./AvatarUpload", () => ({
  default: ({ onUpload }: { onUpload: (file: File) => void }) =>
    <button onClick={() => onUpload(new File(["photo"], "avatar.png"))}>Upload avatar</button>,
}));
vi.mock("./AdminLogsPanel", () => ({ default: () => <span>Admin log content</span> }));
vi.mock("./JoinRequestsSettings", () => ({ default: () => <span>Join queue</span> }));

const user = { id: "me", username: "tester", display_name: "Tester", language: "en" } as User;
const member: MemberWithRoles = { ...user, avatar_url: "/photo", status: "online", custom_status: null,
  created_at: "", roles: [], effective_permissions: 0 };
const open = (tab?: SettingsTab) => act(() => useSettingsStore.getState().openSettings(tab));
const back = () => act(() => { expect(handleBack()).toBe(true); });
function permissions(flags: number) {
  useMemberStore.setState({ membersByServer: { a: [{ id: "me", effective_permissions: flags } as MemberWithRoles] } });
}

beforeEach(() => {
  useSettingsStore.getState().closeSettings();
  useAuthStore.setState({ user });
  useServerStore.setState({ servers: [{ id: "a", name: "Active server" } as Server], activeServerId: "a" });
  permissions(0);
  useSettingsBadgeStore.setState({ refreshAdmin: vi.fn(), refreshMyFeedback: vi.fn() });
});
afterEach(() => {
  cleanup();
  useConfirmStore.getState().cancel();
  document.documentElement.style.removeProperty("--keyboard-inset");
  void i18n.changeLanguage("en");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("browses the phone menu without mounting Profile and returns through its parent", () => {
  render(<SettingsModal />);
  open();
  expect(screen.queryByLabelText("Display Name")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Profile" }));
  expect(screen.getByText("Storage")).toBeInTheDocument();
  back();
  expect(screen.getByRole("navigation")).toBeInTheDocument();
  back();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps edits after avatar success and profile failure, guards back, then allows discard", async () => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:photo";
    static revokeObjectURL = vi.fn();
  });
  const avatar = vi.spyOn(profileApi, "uploadAvatar").mockResolvedValue({ success: true, data: member });
  vi.spyOn(profileApi, "updateProfile").mockResolvedValue({ success: false, error: "offline" });
  render(<><SettingsModal /><ConfirmDialog /></>);
  open("profile");
  const field = screen.getByLabelText("Display Name");
  fireEvent.change(field, { target: { value: "New name" } });
  fireEvent.click(screen.getByText("Upload avatar"));
  await act(async () => { fireEvent.click(screen.getByText("Save Changes")); });
  expect(field).toHaveValue("New name");
  await act(async () => { fireEvent.click(screen.getByText("Save Changes")); });
  expect(avatar).toHaveBeenCalledOnce();
  field.focus();
  document.documentElement.style.setProperty("--keyboard-inset", "245px");
  back();
  expect(field).not.toHaveFocus();
  expect(screen.queryByText("Discard")).toBeNull();
  back();
  expect(screen.getByText("Discard")).toBeInTheDocument();
  back();
  expect(field).toHaveValue("New name");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await act(async () => { fireEvent.click(screen.getByText("Discard")); });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("limits management rows and direct entry to current permissions", () => {
  permissions(Permissions.ApproveMembers);
  render(<><SettingsNav standalone /><SettingsModal /></>);
  const list = within(screen.getByRole("navigation"));
  expect(list.queryByText("Roles")).toBeNull();
  expect(list.queryByText("Platform")).toBeNull();
  fireEvent.click(list.getByText("Active server"));
  fireEvent.click(list.getByText("Join Requests"));
  expect(screen.getByText("Join queue")).toBeInTheDocument();
  act(() => permissions(0));
  expect(screen.queryByText("Join queue")).toBeNull();
  open("platform-logs");
  expect(screen.queryByText("Admin log content")).toBeNull();
  act(() => useAuthStore.setState({ user: { ...user, is_platform_admin: true } }));
  open("platform-logs");
  expect(screen.getByText("Admin log content")).toBeInTheDocument();
  act(() => useAuthStore.setState({ user: null }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("closes an authorized server detail if its original server changes", () => {
  permissions(Permissions.Admin);
  render(<SettingsModal />);
  open("join-requests");
  expect(screen.getByText("Join queue")).toBeInTheDocument();
  act(() => useServerStore.setState({ activeServerId: "b" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("returns from a channel editor before leaving settings and keeps a rejected rename", async () => {
  permissions(Permissions.ManageChannels);
  useChannelStore.setState({ categories: [{
    category: { id: "ca" }, channels: [{ id: "c", name: "welcome", type: "text" }],
  } as CategoryWithChannels], updateChannel: vi.fn().mockResolvedValue(false) });
  render(<><SettingsModal /><ConfirmDialog /></>);
  open("channels");
  fireEvent.click(screen.getByText("welcome"));
  const input = screen.getByDisplayValue("welcome");
  fireEvent.change(input, { target: { value: "lobby" } });
  await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
  expect(input).toHaveValue("lobby");
  back();
  await act(async () => { fireEvent.click(screen.getByText("Discard")); });
  expect(screen.queryByDisplayValue("lobby")).toBeNull();
  expect(screen.getByText("welcome")).toBeInTheDocument();
  back();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("returns from custom colors to Appearance, with confirmation only for edits", async () => {
  render(<><SettingsModal /><ConfirmDialog /></>);
  open("appearance");
  const edit = () => fireEvent.click(screen.getByRole("button", { name: /Custom theme/ }));
  edit();
  back();
  expect(screen.getByText("Dark themes")).toBeInTheDocument();
  edit();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "#A1" } });
  back();
  await act(async () => { fireEvent.click(screen.getByText("Discard")); });
  expect(screen.getByText("Dark themes")).toBeInTheDocument();
  back();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("updates language after saving and applies the selected theme in place", async () => {
  vi.spyOn(profileApi, "updateProfile").mockResolvedValue({ success: true, data: member });
  usePreferencesStore.setState({ set: vi.fn() });
  render(<SettingsModal />);
  open("profile");
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "tr" } });
  await act(async () => { fireEvent.click(screen.getByText("Save Changes")); });
  expect(screen.getByLabelText("Görünen Ad")).toBeInTheDocument();
  back();
  await act(async () => { await i18n.changeLanguage("en"); });
  open("appearance");
  for (const name of ["Dark themes", "Light themes"]) {
    const group = screen.getByRole("region", { name });
    expect(within(group).getAllByRole("button")).toHaveLength(7);
  }
  fireEvent.click(screen.getByText("Porcelain"));
  expect(document.documentElement.dataset.theme).toBe("porcelain");
  expect(document.documentElement.dataset.scheme).toBe("light");
  expect(screen.getByText("Porcelain").closest("button")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByText("Obsidian Rose"));
  expect(document.documentElement.dataset.scheme).toBe("dark");
  expect(screen.getByText("Obsidian Rose").closest("button")).toHaveAttribute("aria-pressed", "true");
  expect(usePreferencesStore.getState().set).toHaveBeenLastCalledWith({ theme: "obsidianRose" });
});
