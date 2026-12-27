import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import * as dmApi from "../../api/dm";
import { useDMStore } from "../../stores/dmStore";
import { draftKey, useMobileStore } from "../../stores/mobileStore";
import { useBlockStore } from "../../stores/blockStore";
import { useAuthStore } from "../../stores/authStore";
import { useFriendStore } from "../../stores/friendStore";
import { useUIStore } from "../../stores/uiStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { previewOf, resolvePreview, withoutPreviewBody } from "../../stores/shared/dmPreview";
import type { DMChannelWithUser, DMMessage, User } from "../../types";
import MobileInbox, { NewChatButton } from "./MobileInbox";
import DMSection from "./DMSection";
import ProfileCardHost from "../members/ProfileCardHost";
import { handleBack, hasBackLayer } from "../../utils/backStack";

vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));

const user: User = {
  id: "other", username: "istanbul", display_name: "İpek", status: "online", avatar_url: null,
  custom_status: null, email: null, language: "tr", dm_privacy: "everyone", is_platform_admin: false,
  has_seen_download_prompt: true, has_seen_welcome: true, created_at: "",
};
const time = "2026-12-12T10:00:00Z";
function channel(over: Partial<DMChannelWithUser> = {}): DMChannelWithUser {
  return {
    id: "d", other_user: user, status: "accepted", initiated_by: null, created_at: time, last_message_at: time,
    is_muted: false, is_pinned: false, unread_count: 0, e2ee_enabled: false, ...over,
  };
}
function message(over: Partial<DMMessage> = {}): DMMessage {
  return {
    id: "m", dm_channel_id: "d", user_id: user.id, content: "hello", created_at: time, edited_at: null,
    encryption_version: 0, reply_to_id: null, is_pinned: false, author: user, attachments: [], reactions: [],
    referenced_message: null, ...over,
  };
}
const open = vi.fn();
const mount = () => render(<MobileInbox onOpen={open} onMenu={vi.fn()} />);

beforeEach(() => {
  vi.clearAllMocks();
  useFriendStore.setState(useFriendStore.getInitialState());
  useDMStore.setState(useDMStore.getInitialState());
  useMobileStore.setState(useMobileStore.getInitialState());
  useUIStore.setState({ singleConversation: true });
  useAuthStore.setState({ user: { ...user, id: "me" } });
  useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
  useDMStore.setState({ channels: [channel()], fetchMessages: vi.fn(async () => {}), markDMReadUpTo: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useDMStore.getState().invalidateFetchCache();
});

it.each([false, true])("shows live presence only while the DM peer is a friend (phone %s)", (phone) => {
  useUIStore.setState({ singleConversation: phone });
  render(<DMSection standalone={phone} onShowUserCard={vi.fn()} />);
  const avatar = screen.getByRole("button", { name: "İpek" });
  expect(avatar).not.toHaveAttribute("aria-description");
  const store = useFriendStore.getState();
  act(() => store.handleFriendRequestAccept({ id: "f", user_id: user.id, status: "accepted", user_status: "idle",
    user_custom_status: null, created_at: time, avatar_url: null, username: user.username, display_name: user.display_name }));
  expect(avatar.querySelector(".status-idle")).toBeInTheDocument();
  act(() => store.handlePresenceUpdate(user.id, "dnd"));
  expect(avatar).toHaveAttribute("aria-description", "Do Not Disturb");
  expect(avatar.querySelector(".status-dnd")).toBeInTheDocument();
  act(() => store.handlePresenceUpdate(user.id, "offline"));
  expect(avatar.querySelector(".status-off")).toBeInTheDocument();
  act(() => useBlockStore.setState({ blockedUserIds: [user.id] }));
  expect(avatar.querySelector(".member-status")).toBeNull();
  act(() => useBlockStore.setState({ blockedUserIds: [] }));
  expect(avatar.querySelector(".status-off")).toBeInTheDocument();
  act(() => store.handleFriendRemove({ user_id: user.id }));
  expect(avatar.querySelector(".member-status")).toBeNull();
  expect(avatar).not.toHaveAttribute("aria-description");
});

it.each([false, true])("offers a list retry even with cached DMs (phone %s)", async (phone) => {
  useUIStore.setState({ singleConversation: phone });
  useDMStore.setState({ listFailed: true, policyPending: true });
  const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [channel()] });
  render(<DMSection standalone={phone} onShowUserCard={vi.fn()} />);
  expect(screen.getByText("İpek")).toBeInTheDocument();
  const retry = screen.getByRole("button", { name: /Try again/ });
  await act(async () => { fireEvent.click(retry); });
  expect(list).toHaveBeenCalledOnce();
  expect(useDMStore.getState().policyPending).toBe(false);
  expect(screen.queryByText(/Try again/)).toBeNull();
});

it.each(["pending", "accepted"] as const)("keeps the order when a %s DM has no known latest message", (status) => {
  const first = channel({ status, created_at: "2026-01-01T00:00:00Z" });
  const other = channel({ id: "second", last_message_at: "2026-09-01T00:00:00Z" });
  const old = message({ created_at: "2026-05-01T00:00:00Z" });
  const fetchChannels = vi.fn();
  useDMStore.setState({ channels: [first, other], messagesByChannel: { d: [old] }, fetchChannels });
  useDMStore.getState().handleDMMessageDelete({ id: old.id, dm_channel_id: "d" });
  expect(useDMStore.getState().messagesByChannel.d).toEqual([]);
  expect(useDMStore.getState().channels).toEqual([first, other]);
  expect(fetchChannels).not.toHaveBeenCalled();
});

describe("phone inbox", () => {
  it("opens actions on long press, keeps mute options in the sheet and handles back once", () => {
    const pinDM = vi.fn();
    useDMStore.setState({ pinDM });
    render(<DMSection standalone onShowUserCard={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText("İpek"));
    const dialog = screen.getByRole("dialog", { name: "İpek" });
    expect(dialog.closest(".mobile-bottom-sheet.open")).not.toBeNull();
    expect(within(dialog).getByRole("button", { name: "Mark as Read" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Mute Conversation" }));
    expect(within(dialog).getByText("For 1 Hour")).toBeInTheDocument();
    act(() => { handleBack(); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasBackLayer()).toBe(false);
    fireEvent.contextMenu(screen.getByText("İpek"));
    fireEvent.click(screen.getByRole("button", { name: "Pin Conversation" }));
    expect(pinDM).toHaveBeenCalledWith("d");
    expect(useDMStore.getState().selectedDMId).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps profile and close out of the first page and hides the chat only after an explicit choice", () => {
    const hideDM = vi.fn();
    useDMStore.setState({ hideDM });
    render(<DMSection standalone onShowUserCard={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText("İpek"));
    const dialog = screen.getByRole("dialog", { name: "İpek" });
    const sheet = within(dialog);
    expect(sheet.getByText("@istanbul")).toBeInTheDocument();
    expect(sheet.queryByText("View Profile")).toBeNull();
    expect(dialog.querySelector(".user-avatar-btn")).toBeNull();
    expect(sheet.queryByText("Close chat")).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "More actions" }));
    expect(sheet.getByText("Close chat")).toBeInTheDocument();
    expect(sheet.getByText("Block User")).toBeInTheDocument();
    fireEvent.click(sheet.getByText("More actions"));
    expect(sheet.queryByText("Close chat")).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "More actions" }));
    act(() => { handleBack(); });
    expect(sheet.queryByText("Close chat")).toBeNull();
    expect(hideDM).not.toHaveBeenCalled();
    fireEvent.click(sheet.getByRole("button", { name: "More actions" }));
    fireEvent.click(sheet.getByText("Close chat"));
    expect(hideDM).toHaveBeenCalledWith("d");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("calls the selected user from the sheet without opening the chat", () => {
    const initiateCall = vi.fn();
    useP2PCallStore.setState({ initiateCall });
    render(<DMSection standalone onShowUserCard={vi.fn()} />);
    for (const [label, kind] of [["Voice Call", "voice"], ["Video Call", "video"]]) {
      fireEvent.contextMenu(screen.getByText("İpek"));
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(initiateCall).toHaveBeenLastCalledWith(user.id, kind);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useDMStore.getState().selectedDMId).toBeNull();
    }
  });

  it("updates the shortcuts for a muted, pinned conversation and marks it read only on tap", () => {
    const markDMReadAll = vi.fn();
    useDMStore.setState({ channels: [channel({ is_pinned: true, is_muted: true })],
      dmUnreadCounts: { d: 3 }, markDMReadAll });
    render(<DMSection standalone onShowUserCard={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText("İpek"));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByRole("button", { name: "Unpin Conversation" })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "Unmute Conversation" })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: "Search in Messages" })).toBeNull();
    expect(sheet.getByRole("button", { name: "More actions" }).closest(".inbox-shortcuts")).not.toBeNull();
    expect(markDMReadAll).not.toHaveBeenCalled();
    fireEvent.click(sheet.getByRole("button", { name: "Mark as Read" }));
    expect(markDMReadAll).toHaveBeenCalledWith("d");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("omits the former username and call buttons for a deleted account", () => {
    useDMStore.setState({ channels: [channel({ other_user: { ...user, deleted_at: time } })] });
    render(<DMSection standalone onShowUserCard={vi.fn()} />);
    fireEvent.contextMenu(document.querySelector(".inbox-row")!);
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.queryByText("@istanbul")).toBeNull();
    expect(sheet.queryByRole("button", { name: /Call/ })).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "More actions" }));
    expect(sheet.queryByText("Block User")).toBeNull();
    expect(sheet.getByText("Close chat")).toBeInTheDocument();
  });

  it("opens the avatar profile as a sheet over the picker and returns to it on back", () => {
    useFriendStore.setState({ friends: [{ id: "f", user_id: user.id, status: "accepted", user_status: "online",
      user_custom_status: null, created_at: time, avatar_url: null, username: "ipek", display_name: "İpek" }] });
    render(<><NewChatButton /><ProfileCardHost /></>);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const picker = screen.getByRole("dialog", { name: "New chat" });
    fireEvent.click(within(picker).getByRole("button", { name: "İpek" }));
    const profile = screen.getByRole("dialog", { name: "User Profile" });
    expect(profile.closest(".mobile-bottom-sheet.open")).not.toBeNull();
    expect(useDMStore.getState().selectedDMId).toBeNull();
    act(() => { handleBack(); });
    expect(profile).not.toBeInTheDocument();
    expect(picker).toBeInTheDocument();
    expect(document.body.style.overflow).toBe("hidden");
    act(() => { handleBack(); });
    expect(hasBackLayer()).toBe(false);
    expect(document.body.style.overflow).toBe("");
  });

  it("keeps the desktop context menu at the pointer", () => {
    useUIStore.setState({ singleConversation: false });
    render(<DMSection onShowUserCard={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText("İpek"));
    expect(screen.getByText("Pin Conversation").closest(".ctx-menu")).not.toBeNull();
    expect(screen.getByText("View Profile")).toBeInTheDocument();
    expect(screen.getByText("Search in Messages")).toBeInTheDocument();
    expect(document.querySelector(".mobile-bottom-sheet.open")).toBeNull();
  });

  it("keeps live activity across a slow response and reuses decoded text only for the same revision", async () => {
    const dm = useDMStore.getState();
    const live = message({ encryption_version: 1, content: "just arrived" });
    const meta = previewOf({ ...live, content: null });
    const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValueOnce({ success: true, data: [channel()] });
    const pending = dm.fetchChannels();
    dm.handleDMMessageCreate(live);
    await pending;
    mount();
    expect(screen.getByText("just arrived")).toBeInTheDocument();
    list.mockResolvedValueOnce({ success: true, data: [channel({ last_message: meta })] });
    await act(() => dm.fetchChannels());
    expect(screen.getByText("just arrived")).toBeInTheDocument();
    list.mockResolvedValueOnce({ success: true, data: [channel({ last_message: { ...meta, edited_at: time } })] });
    await act(() => dm.fetchChannels());
    expect(screen.queryByText("just arrived")).toBeNull();
    expect(screen.getByText("Encrypted message")).toBeInTheDocument();
  });

  it("keeps cached badges while offline and avoids guessing a legacy preview from a stale page", async () => {
    useDMStore.setState({ dmUnreadCounts: { d: 7 } });
    const dm = useDMStore.getState();
    dm.hydrateConversation("d", [message()], false);
    vi.spyOn(dmApi, "listDMChannels").mockResolvedValueOnce({ success: false, httpStatus: 0 });
    await dm.fetchChannels();
    mount();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.queryByText("hello")).toBeNull();
    expect(dm.fetchMessages).not.toHaveBeenCalled();
  });

  it("can retry a failed first load and show a preview without opening the conversation", async () => {
    useDMStore.setState({ channels: [] });
    vi.spyOn(dmApi, "listDMChannels")
      .mockResolvedValueOnce({ success: false, httpStatus: 0 })
      .mockResolvedValueOnce({ success: true, data: [channel({ last_message: previewOf(message()) })] });
    await useDMStore.getState().fetchChannels();
    mount();
    fireEvent.click(screen.getByText(/Try again/));
    expect(await screen.findByText("hello")).toBeInTheDocument();
    expect(useDMStore.getState().selectedDMId).toBeNull();
  });

  it("shows new messages and edits without fetching or reading an unopened history", () => {
    const dm = useDMStore.getState();
    mount();
    act(() => dm.handleDMMessageCreate(message()));
    expect(screen.getByText("hello")).toBeInTheDocument();
    act(() => dm.handleDMMessageUpdate(message({ content: "corrected", edited_at: time })));
    expect(screen.getByText("corrected")).toBeInTheDocument();
    act(() => dm.handleDMMessageCreate(message()));
    expect(screen.getByText("corrected")).toBeInTheDocument();
    expect(useDMStore.getState().messagesByChannel.d).toBeUndefined();
    expect(dm.fetchMessages).not.toHaveBeenCalled();
    expect(dm.markDMReadUpTo).not.toHaveBeenCalled();
    expect(useDMStore.getState().selectedDMId).toBeNull();
  });

  it("shows local text only for a matching encryption revision, and never after blocking", () => {
    const encrypted = message({ encryption_version: 1, content: null, ciphertext: "private" });
    const last = previewOf(encrypted);
    useDMStore.setState({ channels: [channel({ e2ee_enabled: true, last_message: last })],
      messagesByChannel: { d: [message({ id: "different", encryption_version: 1 })] } });
    mount();
    expect(screen.getByText("Encrypted message")).toBeInTheDocument();
    expect(screen.queryByText("hello")).toBeNull();
    act(() => useDMStore.setState({ messagesByChannel: { d: [{ ...encrypted, content: "decoded" }] } }));
    expect(screen.getByText("decoded")).toBeInTheDocument();
    act(() => useBlockStore.setState({ blockedUserIds: [user.id] }));
    expect(screen.queryByText("decoded")).toBeNull();
    expect(screen.queryByText("private")).toBeNull();
    const revised = channel({ last_message: { ...last, edited_at: time } });
    expect(resolvePreview(revised, { ...encrypted, content: "stale" })?.kind).toBe("encrypted");
    const safe = withoutPreviewBody(channel({ last_message: previewOf({ ...encrypted, content: "decoded" }) }));
    expect(JSON.stringify(safe)).not.toContain("decoded");
  });

  it("should keep the newer of two messages of one second when the older is announced last", () => {
    mount();
    const { handleDMMessageCreate, handleDMMessageUpdate } = useDMStore.getState();
    act(() => handleDMMessageCreate(message({ id: "own", user_id: "me", content: "mine, sent later", change_seq: 8, prev_seq: 7 })));
    act(() => handleDMMessageUpdate(message({ id: "own", user_id: "me", content: "mine, edited", edited_at: time, change_seq: 9, prev_seq: 8 })));
    act(() => handleDMMessageCreate(message({ id: "theirs", content: "theirs, sent first", change_seq: 7, prev_seq: 6 })));
    expect(screen.getByText(/mine, edited/)).toBeInTheDocument();
    act(() => handleDMMessageCreate(message({ id: "next", content: "the newest", change_seq: 10, prev_seq: 9 })));
    expect(screen.getByText(/the newest/)).toBeInTheDocument();
  });

  it("should name a GIF in the preview instead of its address", () => {
    const gif = message({ content: "https://static.klipy.com/ii/abc/cat.gif" });
    useDMStore.setState({ channels: [channel({ last_message: previewOf(gif) })] });
    mount();
    expect(screen.getByText("GIF")).toBeInTheDocument();
    expect(screen.queryByText(/klipy/)).toBeNull();
  });

  it("should show how far the other side got with an own message whose history is not held", () => {
    const at = (s: number) => `2026-12-12T10:00:0${s}Z`;
    const last = previewOf(message({ id: "mine", user_id: "me" }));
    useDMStore.setState({ channels: [channel({ last_message: last, last_message_at: at(2) })] });
    mount();
    const { handleDMDelivered, handleDMReadReceipt } = useDMStore.getState();
    expect(screen.getByLabelText("Sent")).toBeInTheDocument();
    act(() => handleDMDelivered({ dm_channel_id: "d", message_id: "mine", created_at: at(2) }));
    expect(screen.getByLabelText("Delivered")).toBeInTheDocument();
    act(() => handleDMReadReceipt({ dm_channel_id: "d", message_id: "before", created_at: at(1) }));
    expect(screen.getByLabelText("Delivered")).toBeInTheDocument();
    act(() => handleDMReadReceipt({ dm_channel_id: "d", message_id: "mine", created_at: at(2) }));
    expect(screen.getByLabelText("Read")).toBeInTheDocument();
    act(() => useDMStore.setState({ channels: [channel({ last_message: { ...last, id: "next" }, last_message_at: at(3) })] }));
    expect(screen.getByLabelText("Sent")).toBeInTheDocument();
  });

  it("keeps a draft ahead of the latest preview and updates badges from another device", () => {
    const mine = message({ user_id: "me", delivered: true });
    useDMStore.setState({ channels: [channel({ is_pinned: true, is_muted: true })],
      dmUnreadCounts: { d: 3 }, messagesByChannel: { d: [mine] } });
    mount();
    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(screen.getByLabelText("Muted")).toBeInTheDocument();
    expect(screen.getByLabelText("Pinned")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    act(() => useMobileStore.getState().updateDraft(draftKey("me", "dm", "d"), (d) => ({ ...d, text: "unfinished" })));
    expect(screen.getByText("unfinished")).toBeInTheDocument();
    expect(screen.queryByText("hello")).toBeNull();
    act(() => useDMStore.getState().handleDMRead({ dm_channel_id: "d", unread_count: 0 }));
    expect(screen.queryByText("3")).toBeNull();
    act(() => useMobileStore.getState().updateDraft(draftKey("me", "dm", "d"), (d) => ({ ...d, text: "" })));
    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("keeps pins first, restores the previous message after deletion and rejects a stale time", () => {
    const old = message({ id: "old", created_at: "2026-12-11T11:00:00Z", content: "previous" });
    useDMStore.setState({ channels: [channel({ id: "p", is_pinned: true }), channel()],
      messagesByChannel: { d: [old] } });
    mount();
    expect(screen.queryByText("previous")).toBeNull();
    act(() => useDMStore.getState().handleDMMessageCreate(message()));
    expect(useDMStore.getState().channels[0].id).toBe("p");
    act(() => useDMStore.getState().handleDMMessageDelete({ id: "m", dm_channel_id: "d" }));
    expect(screen.getByText("previous")).toBeInTheDocument();
    expect(useDMStore.getState().channels[1].last_message_at).toBe(old.created_at);
  });

  it("filters a long list by name or username, keeping incoming requests separate", () => {
    const rows = Array.from({ length: 100 }, (_, n) => channel({ id: String(n),
      other_user: { ...user, id: String(n), display_name: "User " + n, username: "person" + n } }));
    useDMStore.setState({ channels: [...rows, channel({ status: "pending", initiated_by: user.id })], dmUnreadCounts: { d: 4 } });
    mount();
    const input = screen.getByRole("searchbox");
    expect(screen.queryByText("İpek")).toBeNull();
    fireEvent.change(input, { target: { value: "ipek" } });
    expect(screen.getByText("4")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "person99" } });
    fireEvent.click(screen.getByText("User 99"));
    expect(open).toHaveBeenCalledWith("99", "User 99");
    expect(useDMStore.getState().fetchMessages).not.toHaveBeenCalled();
  });

  it("offers new chat from an empty list, and keeps the picker open on failure", async () => {
    useDMStore.setState({ channels: [], createOrGetChannel: async () => null });
    useFriendStore.setState({ friends: [{ id: "f", user_id: user.id, status: "accepted", user_status: "online",
      user_custom_status: null, created_at: time, avatar_url: null, username: "ipek", display_name: "İpek" }] });
    const navigate = vi.spyOn(useUIStore.getState(), "openTab");
    render(<><NewChatButton /><MobileInbox onOpen={open} onMenu={vi.fn()} /></>);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByText("İpek"));
    expect(await dialog.findByRole("alert")).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("distinguishes media, file, and call previews", () => {
    for (const [mime, kind] of [["audio/webm", "audio"], ["image/png", "image"], ["video/mp4", "video"], ["application/pdf", "file"]]) {
      expect(previewOf(message({ content: null, attachments: [{ id: "a", dm_message_id: "m", filename: "a",
        file_url: "", file_size: 1, mime_type: mime }] })).kind).toBe(kind);
    }
    expect(previewOf(message({ message_type: "call" })).kind).toBe("call");
  });
});

it.each([true, false])("does not roll the last preview back on a same-second echo (loaded %s)", (loaded) => {
  if (loaded) useDMStore.setState({ messagesByChannel: { d: [] } });
  const dm = useDMStore.getState();
  dm.handleDMMessageCreate(message({ id: "first" }));
  dm.handleDMMessageCreate(message({ id: "second" }));
  dm.handleDMMessageCreate(message({ id: "first" }));
  expect(useDMStore.getState().channels[0].last_message?.id).toBe("second");
});

it("updates the quoted DM without losing a draft when its parent disappears", () => {
  const key = draftKey("me", "dm", "d");
  useMobileStore.getState().updateDraft(key, (d) => ({ ...d, reply: message(), text: "unsent" }));
  const dm = useDMStore.getState();
  dm.handleDMMessageUpdate(message({ content: "edited" }));
  expect(useMobileStore.getState().drafts[key].reply?.content).toBe("edited");
  dm.handleDMMessageDelete({ id: "m", dm_channel_id: "d" });
  expect(useMobileStore.getState().drafts[key]).toMatchObject({ text: "unsent", reply: null });
});

it.each([
  ["a name", `<@${user.id}> hi`, `@${user.display_name ?? user.username} hi`],
  ["nothing for a token the preview's length cut", "a".repeat(135) + "<@abc", "a".repeat(135)],
  ["what looks like one in a short message", "press <@", "press <@"],
])("should show %s in the last message", (_what, content, shown) => {
  useDMStore.setState({ channels: [channel({ last_message: { id: "m", user_id: user.id, edited_at: null, kind: "text", content } })] });
  mount();
  expect(document.querySelector(".inbox-preview")!.textContent).toBe(shown);
});
