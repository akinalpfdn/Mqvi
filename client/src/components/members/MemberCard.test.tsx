/**
 * The card opened from a bare user — a message author, a voice tile — finds them in the open server's
 * members for roles and the real join date, and shows no date rather than a made-up one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));
vi.mock("../../hooks/useLogout", () => ({ useLogout: () => () => {} }));
vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));

import "../../i18n";
import MemberCard from "./MemberCard";
import { useMemberStore } from "../../stores/memberStore";
import { useServerStore } from "../../stores/serverStore";
import { useAuthStore } from "../../stores/authStore";
import type { MemberWithRoles, User } from "../../types";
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
