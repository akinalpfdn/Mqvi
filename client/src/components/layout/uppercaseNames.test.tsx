import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { useChannelStore } from "../../stores/channelStore";
import { useMemberStore } from "../../stores/memberStore";
import { useServerStore } from "../../stores/serverStore";
import { useSidebarStore } from "../../stores/sidebarStore";
import type { CategoryWithChannels, MemberWithRoles, Role } from "../../types";
import ReleaseNotes from "../shared/ReleaseNotes";
import ReleaseMessages from "../welcome/ReleaseMessages";
import ChannelTree from "./ChannelTree";
import MemberList from "./MemberList";

vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));

/** The language CSS capitals are made in: Turkish turns "i" into "İ". */
const languageOf = (element: Element) => element.closest("[lang]")!.getAttribute("lang");

beforeEach(async () => {
  await act(() => i18n.changeLanguage("tr"));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useSidebarStore.setState({ expandedSections: {} });
  useServerStore.setState({ ...useServerStore.getInitialState(), activeServerId: "s",
    servers: [{ id: "s", name: "Studio", icon_url: null, owner_id: "owner", e2ee_enabled: false }] });
  useChannelStore.setState({ ...useChannelStore.getInitialState(), categories: [{
    category: { id: "c", name: "Voice Channels", server_id: "s", position: 0 },
    channels: [{ id: "voice", type: "voice", category_id: "c", name: "Lounge", topic: null, position: 0, user_limit: 0, bitrate: 0, created_at: "" }],
  } as CategoryWithChannels] });
  const admin = { id: "r", name: "Admin", position: 5, color: "", permissions: 0 } as Role;
  const member = { id: "me", username: "me", display_name: null, avatar_url: null, status: "online", custom_status: null,
    created_at: "", effective_permissions: 0, roles: [admin] } as MemberWithRoles;
  useMemberStore.setState({ ...useMemberStore.getInitialState(), membersByServer: { s: [member] }, onlineUserIds: new Set(["me"]) });
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  await act(() => i18n.changeLanguage("en"));
});

it("should not take a category's name for Turkish when the app is Turkish", () => {
  render(<ChannelTree onJoinVoice={vi.fn()} />);
  expect(languageOf(screen.getByText("Voice Channels"))).toBe("");
});

it("should not take a role's name for Turkish, but the app's own words", () => {
  const { container } = render(<MemberList />);
  expect(languageOf(screen.getByText("Admin"))).toBe("");
  expect(languageOf(container.querySelector(".members-header h3")!)).toBe("tr");
});

it.each([["app", ReleaseNotes], ["public page", ReleaseMessages]])("should mark the release notes of the %s as English", (_, Notes) => {
  const { container } = render(<Notes />);
  const headings = [...container.querySelectorAll(".rn-section-heading")];
  expect(headings.length).toBeGreaterThan(0);
  expect(new Set(headings.map(languageOf))).toEqual(new Set(["en"]));
});
