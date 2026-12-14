/**
 * The card opened from a bare user — a message author, a voice tile — finds them in the open server's
 * members for roles and the real join date, and shows no date rather than a made-up one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));
vi.mock("../../hooks/useLogout", () => ({ useLogout: () => () => {} }));
vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));

import "../../i18n";
import MemberCard from "./MemberCard";
import { useMemberStore } from "../../stores/memberStore";
import { useUIStore } from "../../stores/uiStore";
import { useRoleStore } from "../../stores/roleStore";
import { handleBack } from "../../utils/backStack";
import { useServerStore } from "../../stores/serverStore";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { useBlockStore } from "../../stores/blockStore";
import { useFriendStore } from "../../stores/friendStore";
import type { FriendshipWithUser, DMChannelWithUser, MemberWithRoles, User } from "../../types";
import { Permissions } from "../../utils/permissions";

const author: User = {
  id: "u2",
  username: "azra",
  display_name: null,
  avatar_url: null,
  status: "online",
  custom_status: null,
  email: null,
  language: "en",
  is_platform_admin: false,
  has_seen_download_prompt: false,
  has_seen_welcome: false,
  dm_privacy: "message_request",
  // What the server sends for a message author: Go's zero time.
  created_at: "0001-01-01T00:00:00Z",
};

const member: MemberWithRoles = {
  id: "u2",
  username: "azra",
  display_name: null,
  avatar_url: null,
  status: "online",
  custom_status: null,
  created_at: "2025-03-14T10:00:00Z",
  roles: [{ id: "r1", name: "Moderator", color: "#ff0000", position: 2, permissions: 0, is_default: false } as MemberWithRoles["roles"][number]],
  effective_permissions: 0,
};

beforeEach(() => {
  // Only the id is read here.
  useAuthStore.setState({ user: { id: "me" } as User });
  useServerStore.setState({ activeServerId: "s1" });
  useMemberStore.setState({ membersByServer: { s1: [] } });
});

describe("the profile card's join date", () => {
  it("should leave the date out for a user the server sent without one", () => {
    render(<MemberCard user={author} position={{ top: 0, left: 0 }} onClose={() => {}} />);

    expect(screen.getByText("azra")).toBeInTheDocument();
    expect(screen.queryByText(/Joined/)).not.toBeInTheDocument();
  });

  it("should show the member's real date and roles when the user belongs to the open server", () => {
    useMemberStore.setState({ membersByServer: { s1: [member] } });

    render(<MemberCard user={author} position={{ top: 0, left: 0 }} onClose={() => {}} />);

    expect(screen.getByText(`Joined ${new Date("2025-03-14T10:00:00Z").toLocaleDateString()}`)).toBeInTheDocument();
    expect(screen.getByText("Moderator")).toBeInTheDocument();
  });
});

describe("the profile card without a user", () => {
  it("should draw nothing, and draw the card once a user arrives", () => {
    const { container, rerender } = render(<MemberCard position={{ top: 0, left: 0 }} onClose={() => {}} />);
    expect(container).toBeEmptyDOMElement();

    // The same hooks run either way; returning before some of them broke this re-render.
    rerender(<MemberCard user={author} position={{ top: 0, left: 0 }} onClose={() => {}} />);

    expect(screen.getByText("azra")).toBeInTheDocument();
  });
});

describe("the profile card's moderation buttons", () => {
  beforeEach(() => {
    const me = { ...member, id: "me", username: "me", roles: [], effective_permissions: Permissions.KickMembers | Permissions.BanMembers };
    useMemberStore.setState({ membersByServer: { s1: [me, member] } });
  });

  it("should show them on a card opened from the open server's member", () => {
    render(<MemberCard member={member} position={{ top: 0, left: 0 }} onClose={() => {}} />);

    expect(screen.getByRole("button", { name: /Kick/ })).toBeInTheDocument();
  });

  it("should leave them off a card opened from a bare user, though it shows their roles", () => {
    // A DM, a friend row or another server's voice preview: a kick here would hit the open server.
    render(<MemberCard user={author} position={{ top: 0, left: 0 }} onClose={() => {}} />);

    expect(screen.getByText("Moderator")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Kick/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Ban/ })).not.toBeInTheDocument();
  });
});

describe("the profile card of a deleted account", () => {
  it("should not open, so the old name and avatar never show", () => {
    const { container } = render(
      <MemberCard user={{ ...author, display_name: "Real Name", deleted_at: "2026-12-01T00:00:00Z" }} position={{ top: 0, left: 0 }} onClose={() => {}} />
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText("Real Name")).not.toBeInTheDocument();
  });
});

it("opens one mobile role sheet, respects role hierarchy and returns to the profile on back or save", async () => {
  const actor = { ...member, id: "me", effective_permissions: Permissions.ManageRoles | Permissions.BanMembers,
    roles: [{ ...member.roles[0], id: "high", position: 5 }] };
  const modify = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
  const originalRole = useRoleStore.getState();
  const originalMember = useMemberStore.getState();
  const originalMode = useUIStore.getState().singleConversation;
  useUIStore.setState({ singleConversation: true });
  useMemberStore.setState({ membersByServer: { s1: [actor, member] }, modifyMemberRoles: modify });
  useRoleStore.setState({ fetchRoles: vi.fn(), rolesByServer: { s1: [
    ...actor.roles, ...member.roles, { ...member.roles[0], id: "implicit", is_default: true },
  ] } });
  const close = vi.fn();
  const { unmount } = render(<MemberCard member={member} position={{ top: 0, left: 0 }} onClose={close} />);
  try {
    expect(screen.queryByRole("button", { name: "Ban" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Moderation" }));
    expect(screen.getByRole("button", { name: "Ban" })).toBeInTheDocument();
    act(() => { handleBack(); });
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More actions, Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Roles" }));
    expect(screen.getByRole("dialog", { name: "Edit Roles" }).closest(".mobile-bottom-sheet")).toBeTruthy();
    expect(document.querySelectorAll(".mobile-bottom-sheet.open")).toHaveLength(1);
    expect(document.querySelector(".role-editor-popup")).toBeNull();
    expect(screen.getByRole("checkbox")).toBeChecked();
    act(() => { handleBack(); });
    expect(screen.getByRole("dialog", { name: "User Profile" })).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit Roles" }));
    fireEvent.click(screen.getByRole("checkbox"));
    const save = screen.getByRole("button", { name: "Save" });
    await act(async () => { fireEvent.click(save); });
    expect(modify).toHaveBeenCalledWith(member.id, []);
    expect(save).toBeEnabled();
    await act(async () => { fireEvent.click(save); });
    expect(screen.getByRole("dialog", { name: "User Profile" })).toBeInTheDocument();
  } finally {
    unmount();
    useUIStore.setState({ singleConversation: originalMode });
    useRoleStore.setState(originalRole);
    useMemberStore.setState(originalMember);
  }
});

describe("phone profile content", () => {
  const channel = { id: "d1", other_user: author, status: "accepted" } as DMChannelWithUser;
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const card = () => render(<MemberCard user={author} position={{ top: 0, left: 0 }} onClose={vi.fn()} />);

  beforeEach(() => {
    useUIStore.setState({ singleConversation: true });
    useBlockStore.setState({ hasLoaded: true, blockedUserIds: [] });
    useDMStore.setState({ channels: [channel] });
  });

  it("keeps shared content in the conversation and contact actions in the profile", () => {
    card();
    expect(screen.queryByText("Shared content")).toBeNull();
    expect(screen.getByText("Send Message")).toBeInTheDocument();
    act(() => useBlockStore.setState({ blockedUserIds: [author.id] }));
    expect(screen.queryByText("Send Message")).toBeNull();
    click("More actions");
    expect(screen.getByText("Unblock")).toBeInTheDocument();
    click("Report");
    expect(document.querySelector(".report-modal")).toBeInTheDocument();
    act(() => useDMStore.setState({ channels: [{ ...channel, other_user: { ...author, deleted_at: "2026-01-01" } }] }));
    expect(screen.queryByText("azra")).toBeNull();
    expect(document.querySelector(".report-modal")).toBeNull();
  });

  it("keeps removal behind confirmation and offers no shared history for pending chats", async () => {
    const remove = vi.fn();
    useFriendStore.setState({ friends: [{ user_id: author.id } as FriendshipWithUser], removeFriend: remove });
    useDMStore.setState({ channels: [{ ...channel, status: "pending" }] });
    card();
    expect(screen.queryByText("Shared content")).toBeNull();
    click("More actions");
    await act(async () => { click("Remove Friend"); });
    expect(remove).not.toHaveBeenCalled();
  });
});
