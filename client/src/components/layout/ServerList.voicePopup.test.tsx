/**
 * The server row's voice preview is drawn above everything; a profile card opened from one of its
 * avatars would sit under it, so the preview closes when the card opens.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));

import "../../i18n";
import ServerList from "./ServerList";
import { useServerStore } from "../../stores/serverStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import type { Server, VoiceState } from "../../types";

const participant = {
  user_id: "u2",
  channel_id: "v1",
  channel_name: "Lobby",
  server_id: "s1",
  username: "azra",
  display_name: "Azra",
  avatar_url: "",
  is_muted: false,
  is_deafened: false,
  is_streaming: false,
  is_server_muted: false,
  is_server_deafened: false,
} as VoiceState;

beforeEach(() => {
  vi.useFakeTimers();
  // Only the fields the row draws are read.
  useServerStore.setState({ servers: [{ id: "s1", name: "Home", icon_url: null } as Server], activeServerId: null });
  useVoiceStore.setState({ voiceStates: { v1: [participant] } });
  useProfileCardStore.setState({ target: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the server voice preview", () => {
  it("should close when a profile card opens from one of its avatars", () => {
    render(
      <ServerList onAddServer={() => {}} onCreateChannel={() => {}} onInviteServer={() => {}} onMuteServer={() => {}} renderServerBody={() => null} />
    );

    fireEvent.mouseEnter(screen.getByRole("button", { name: /Home/ }));
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(document.querySelector(".server-voice-popup")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Azra" }));

    expect(useProfileCardStore.getState().target?.user.id).toBe("u2");
    expect(document.querySelector(".server-voice-popup")).toBeNull();
  });
});
