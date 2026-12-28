import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as api from "../../api/groupDM";
import * as chat from "../../api/groupChat";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { useGroupDMStore } from "../../stores/groupDMStore";
import { useFriendStore } from "../../stores/friendStore";
import { useUIStore } from "../../stores/uiStore";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useMobileStore } from "../../stores/mobileStore";
import { identityToUser } from "../../utils/identityUser";
import GroupChat from "./GroupChat";
import GroupInfo from "./GroupInfo";
import GroupInviteRow from "./GroupInviteRow";
import NewGroupButton from "./NewGroupButton";

vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));
vi.mock("../../api/groupDM", () => ({
  createGroupDM: vi.fn(), updateGroupDM: vi.fn(), getGroupDM: vi.fn(), listGroupDMs: vi.fn(), answerGroupInvitation: vi.fn(),
}));
vi.mock("../../api/groupChat", () => ({
  groupHistory: vi.fn(), sendGroupMessage: vi.fn(), updateGroupMessage: vi.fn(),
}));

const entry = { id: "g", name: "Weekend", membership_id: "m", revision: 1 };
const members = ["me", "Deniz", "Can"].map((name, i) => ({
  user_id: name, username: name, display_name: null, id: i ? "m" + i : "m",
  avatar_url: null, is_admin: false, joined_at: "",
}));
const group = { ...entry, members, owner_id: "me", created_at: "", description: "", avatar_url: null };
const message: chat.GroupMessage = {
  id: "msg", user_id: "Can", author: members[2], group_id: "g", seq: 3, kind: "message",
  content: "Meet at nine?", created_at: "2026-12-20T09:00:00Z", attachments: [], reactions: [], pinned: false,
};
const tabs = () => Object.values(useUIStore.getState().panels).flatMap((p) => p.tabs).filter((t) => t.type === "group");
const index = useGroupDMStore.getState;
beforeEach(() => {
  vi.resetAllMocks();
  useUIStore.setState({ singleConversation: false });
  useMobileStore.setState({ drafts: {} });
  useAuthStore.setState({ user: identityToUser(members[0]) });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
  useFriendStore.setState({ friends: members.slice(1).map((m) => ({
    ...m, status: "accepted", user_status: "online", user_custom_status: null, created_at: "",
  })) });
  useAppFocusStore.setState({ isForeground: false });
  useGroupDMStore.setState({ entries: [entry], supported: true, synced: true });
  vi.mocked(api.getGroupDM).mockResolvedValue({ success: true, data: group });
  vi.mocked(api.listGroupDMs).mockResolvedValue({ success: true, data: { items: [entry] } });
  vi.mocked(chat.groupHistory).mockResolvedValue({ success: true, data: {
    messages: [message], membership_id: "m", more: false,
    receipts: [{ user_id: "me", start_seq: 0, delivered_seq: 0, read_seq: 0 }],
  } });
  vi.mocked(chat.updateGroupMessage).mockResolvedValue({ success: true });
});
afterEach(() => {
  cleanup();
  index().ready(false);
});

it("creates with two friends, retrying the same request, and opens only the confirmed membership", async () => {
  vi.mocked(api.createGroupDM).mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true, data: group });
  useGroupDMStore.setState({ entries: [] });
  render(<NewGroupButton />);
  fireEvent.click(screen.getByText("New group"));
  fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Weekend" } });
  const boxes = screen.getAllByRole("checkbox");
  fireEvent.click(boxes[0]);
  const submit = screen.getByText("Create group");
  expect(submit).toBeDisabled();
  fireEvent.click(boxes[1]);
  fireEvent.click(submit);
  await waitFor(() => expect(submit).toBeEnabled());
  expect(tabs()).toHaveLength(0);
  fireEvent.click(submit);
  await waitFor(() => expect(tabs()[0]?.channelId).toBe("group:m"));
  const calls = vi.mocked(api.createGroupDM).mock.calls;
  expect(calls[0]).toEqual(["Weekend", ["Deniz", "Can"], expect.any(String)]);
  expect(calls[1]).toEqual(calls[0]);
});

it("offers search and pins to all members while keeping management tied to the current role", () => {
  const openMessages = vi.fn();
  const props = { entry, me: "me", openMessages, close: vi.fn() };
  const { rerender } = render(<GroupInfo {...props} group={group} />);
  fireEvent.click(screen.getByRole("button", { name: "More actions · Deniz" }));
  expect(screen.getByText("Transfer ownership")).toBeVisible();
  expect(screen.getByText("Make admin")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByLabelText("Group name")).toHaveValue("Weekend");
  fireEvent.keyDown(document, { key: "Escape" });
  rerender(<GroupInfo {...props} group={{ ...group, owner_id: "Deniz" }} />);
  expect(screen.queryByText("Transfer ownership")).toBeNull();
  expect(screen.queryByText("Add friends")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.getByText("Leave group")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Search in Messages" }));
  expect(openMessages).toHaveBeenCalledWith("search");
  fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
  expect(openMessages).toHaveBeenCalledWith("pins");
});

it("previews photo removal and commits it only with the group edit", async () => {
  const close = vi.fn();
  vi.mocked(api.updateGroupDM).mockResolvedValue({ success: true });
  render(<GroupInfo entry={entry} group={{ ...group, avatar_url: "/api/files/avatars/group-g/photo.png" }}
    me="me" openMessages={vi.fn()} close={close} />);
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const remove = () => fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
  edit();
  remove();
  expect(screen.getByRole("button", { name: "Add photo" })).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(api.updateGroupDM).not.toHaveBeenCalled();
  edit();
  remove();
  fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Weekend trip" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(api.updateGroupDM).toHaveBeenCalledWith("g", entry, "Weekend trip", "", null);
});

it("keeps a return invitation out of the chat until it has been accepted", async () => {
  const invite = { id: "g", name: "Weekend", invitation_id: "ticket", invited_by: "Can" };
  useGroupDMStore.setState({ entries: [invite] });
  vi.mocked(api.answerGroupInvitation).mockResolvedValue({ success: true });
  render(<GroupInviteRow entry={invite} />);
  fireEvent.click(screen.getByText(/Invitation/));
  expect(tabs()).toHaveLength(0);
  expect(api.getGroupDM).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Rejoin group"));
  await waitFor(() => expect(tabs()[0]?.channelId).toBe("group:m"));
  expect(api.answerGroupInvitation).toHaveBeenCalledWith("ticket", true);
});

it("marks delivery before foreground read and drops both messages and drafts on removal", async () => {
  index().select(entry);
  render(<ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
    <GroupChat tabId="group:m" />
  </ChatCommandActionsProvider>);
  expect(await screen.findByText(message.content)).toBeInTheDocument();
  const target = { id: "g", membership_id: "m" };
  await waitFor(() => expect(chat.updateGroupMessage).toHaveBeenCalledWith(target, "msg", { kind: "receipt", read: false }));
  act(() => useAppFocusStore.getState().setForeground(true));
  await waitFor(() => expect(chat.updateGroupMessage).toHaveBeenCalledWith(target, "msg", { kind: "receipt", read: true }));
  expect(chat.groupHistory).toHaveBeenCalledTimes(1);
  vi.mocked(chat.sendGroupMessage).mockResolvedValue({ success: true, data: message });
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: "Sounds great" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(box).toHaveValue(""));
  expect(chat.sendGroupMessage).toHaveBeenCalledWith(target, expect.any(String), "Sounds great", undefined, [], undefined, undefined);
  fireEvent.change(box, { target: { value: "Draft" } });
  expect(Object.keys(useMobileStore.getState().drafts)).toHaveLength(1);
  vi.mocked(api.listGroupDMs).mockResolvedValue({ success: true, data: { items: [] } });
  act(() => index().invalidate());
  expect(screen.queryByText(message.content)).toBeNull();
  await waitFor(() => expect(tabs()).toHaveLength(0));
  expect(useMobileStore.getState().drafts).toEqual({});
});
