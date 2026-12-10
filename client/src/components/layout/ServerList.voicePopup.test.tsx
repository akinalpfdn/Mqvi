/**
 * The server row's voice preview is drawn above everything; a profile card opened from one of its
 * avatars would sit under it, so the preview closes when the card opens. It is a hover preview: a
 * touch screen, where a tap fakes the hover, never gets it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const pointer = vi.hoisted(() => ({ canHover: true }));

vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => false }));
vi.mock("../../hooks/useMediaQuery", () => ({
  useMediaQuery: (query: string) => (query === "(hover: hover)" ? pointer.canHover : false),
  useIsMobile: () => false,
  useIsTablet: () => false,
  useIsTouch: () => !pointer.canHover,
}));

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
  pointer.canHover = true;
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

  it("should not open on a touch screen, where a tap would leave it covering the channels", () => {
    pointer.canHover = false;
    render(
      <ServerList onAddServer={() => {}} onCreateChannel={() => {}} onInviteServer={() => {}} onMuteServer={() => {}} renderServerBody={() => null} />
    );

    fireEvent.mouseEnter(screen.getByRole("button", { name: /Home/ }));
    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(document.querySelector(".server-voice-popup")).toBeNull();
  });
});
