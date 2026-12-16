/**
 * Server mute and deafen hold in the whole server until a moderator lifts them, so the voice menu
 * offers them only on the role permission: a channel override that grants MuteMembers no longer does
 * (the server refuses it too). Disconnect and move stay channel permissions.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const setModeration = vi.fn(async () => true);
vi.mock("../../api/voiceModeration", () => ({
  listVoiceModeration: vi.fn(),
  setVoiceModeration: vi.fn(),
}));

import VoiceUserContextMenu from "./VoiceUserContextMenu";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useServerStore } from "../../stores/serverStore";
import { useMemberStore } from "../../stores/memberStore";
import { useChannelPermissionStore } from "../../stores/channelPermissionStore";
import { useVoiceModerationStore } from "../../stores/voiceModerationStore";
import { Permissions } from "../../utils/permissions";
import type { MemberWithRoles, User, VoiceState } from "../../types";

const target: VoiceState = {
  user_id: "target", channel_id: "vc", server_id: "s1", username: "target", display_name: "Target", avatar_url: "",
  is_muted: false, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false,
};

// Fixture: the menu reads the moderator's id, roles and effective permissions.
function moderator(effectivePermissions: number): MemberWithRoles {
  return { id: "mod", username: "mod", roles: [{ id: "r-mod" }], effective_permissions: effectivePermissions } as unknown as MemberWithRoles;
}

function renderMenu() {
  render(
    <VoiceUserContextMenu userId="target" username="target" displayName="Target" avatarUrl="" position={{ x: 0, y: 0 }} onClose={() => {}} />
  );
}

beforeEach(() => {
  setModeration.mockClear();
  useRoomCameraStore.setState({ hidden: new Set() });
  useVoiceStore.setState({ currentVoiceChannelId: null });
  useAuthStore.setState({ user: { id: "mod" } as unknown as User });
  useServerStore.setState({ activeServerId: "s1" });
  useVoiceStore.setState({ voiceStates: { vc: [target] }, _wsSend: vi.fn() });
  useChannelPermissionStore.setState({ overridesByChannel: {} });
  useVoiceModerationStore.setState({ setModeration });
});

describe("voice user menu moderation", () => {
  it("should not offer server mute or deafen on a channel override alone", () => {
    useMemberStore.setState({ membersByServer: { s1: [moderator(Permissions.ConnectVoice)] } });
    useChannelPermissionStore.setState({
      overridesByChannel: {
        // Fixture: the resolver reads role_id, allow and deny.
        vc: [{ role_id: "r-mod", allow: Permissions.MuteMembers | Permissions.DeafenMembers | Permissions.MoveMembers, deny: 0 } as never],
      },
    });

    renderMenu();

    expect(screen.queryByText("Server Mute")).toBeNull();
    expect(screen.queryByText("Server Deafen")).toBeNull();
    expect(screen.getByText("Disconnect from Voice")).toBeInTheDocument(); // move/disconnect stay per channel
  });

  it("should offer them on the role permission and act in the target's server", () => {
    useMemberStore.setState({ membersByServer: { s1: [moderator(Permissions.MuteMembers | Permissions.DeafenMembers)] } });

    renderMenu();
    fireEvent.click(screen.getByText("Server Mute"));
    fireEvent.click(screen.getByText("Server Deafen"));

    expect(setModeration).toHaveBeenCalledWith("s1", "target", { server_muted: true });
    expect(setModeration).toHaveBeenCalledWith("s1", "target", { server_deafened: true });
  });

  // A mute set on a moderator comes from someone who outranks them: they must not lift it themselves.
  it("should not offer a moderator to lift a server mute set on them", () => {
    useMemberStore.setState({ membersByServer: { s1: [moderator(Permissions.MuteMembers | Permissions.DeafenMembers)] } });
    useVoiceStore.setState({ voiceStates: { vc: [{ ...target, user_id: "mod", is_server_muted: true, is_server_deafened: true }] } });

    render(
      <VoiceUserContextMenu userId="mod" username="mod" displayName="Mod" avatarUrl="" position={{ x: 0, y: 0 }} onClose={() => {}} />
    );

    expect(screen.queryByText("Server Unmute")).toBeNull();
    expect(screen.queryByText("Server Undeafen")).toBeNull();
  });
});

describe("local camera visibility", () => {
  it("hides and restores the camera locally without changing the publisher or their audio", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "vc", voiceStates: { vc: [{ ...target, is_camera_on: true }] } });
    renderMenu();
    fireEvent.click(screen.getByText("Hide camera for me"));
    expect(useRoomCameraStore.getState().hidden.has("target")).toBe(true);
    fireEvent.click(screen.getByText("Show camera"));
    expect(useRoomCameraStore.getState().hidden.has("target")).toBe(false);
    expect(useVoiceStore.getState()._wsSend).not.toHaveBeenCalled();
  });

  it("does not offer to hide a camera in another channel", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "other", voiceStates: { vc: [{ ...target, is_camera_on: true }] } });
    renderMenu();
    expect(screen.queryByText("Hide camera for me")).toBeNull();
  });
});
