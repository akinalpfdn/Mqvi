/**
 * Someone sharing their screen is visible on their voice room tile, and the stream can be
 * started and stopped from there without the sidebar.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import VoiceParticipantTile from "./VoiceParticipantTile";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import type { User, VoiceState } from "../../types";

function state(userId: string, isStreaming: boolean): VoiceState {
  return { user_id: userId, channel_id: "vc", username: userId, display_name: userId, is_streaming: isStreaming } as VoiceState;
}

function renderTile(userId: string, compact = false) {
  render(<VoiceParticipantTile userId={userId} rawSpeaking={false} compact={compact} />);
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: "alice", username: "alice" } as User });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    voiceStates: { vc: [state("alice", false), state("bob", true), state("carol", false)] },
    watchingScreenShares: {},
    screenShareViewers: {},
    _wsSend: null,
  });
  useProfileCardStore.setState({ target: null });
});

describe("a live participant's tile", () => {
  it("should show a watch button for someone sharing", () => {
    renderTile("bob");

    expect(screen.getByRole("button", { name: "Watch screen share" })).toBeInTheDocument();
  });

  it("should show nothing live for someone not sharing", () => {
    renderTile("carol");

    expect(screen.queryByRole("button", { name: "Watch screen share" })).not.toBeInTheDocument();
  });

  it("should show how many are watching", () => {
    useVoiceStore.setState({ screenShareViewers: { bob: 3 } });
    renderTile("bob");

    expect(screen.getByTitle("3 watching")).toHaveTextContent("3");
  });

  it("should start the stream from the button and stop it from the same button", () => {
    renderTile("bob");

    fireEvent.click(screen.getByRole("button", { name: "Watch screen share" }));
    expect(useVoiceStore.getState().watchingScreenShares.bob).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Stop watching" }));
    expect(useVoiceStore.getState().watchingScreenShares.bob).toBeUndefined();
  });

  it("should open the profile card from the avatar, not start the stream", () => {
    renderTile("bob");

    fireEvent.click(screen.getByRole("button", { name: "bob" }));

    expect(useProfileCardStore.getState().target?.user.id).toBe("bob");
    expect(useVoiceStore.getState().watchingScreenShares.bob).toBeUndefined();
  });

  it("should open the profile card from the avatar in the strip too", () => {
    useVoiceStore.setState({ watchingScreenShares: { dave: true } });
    renderTile("carol", true);

    fireEvent.click(screen.getByRole("button", { name: "carol" }));

    expect(useProfileCardStore.getState().target?.user.id).toBe("carol");
  });

  it("should let you watch your own share, as the sidebar does", () => {
    useVoiceStore.setState({ voiceStates: { vc: [state("alice", true)] } });
    renderTile("alice");

    fireEvent.click(screen.getByRole("button", { name: "Watch screen share" }));

    expect(useVoiceStore.getState().watchingScreenShares.alice).toBe(true);
  });

  it("should offer a second stream from the strip under the one being watched", () => {
    useVoiceStore.setState({ watchingScreenShares: { dave: true } });
    renderTile("bob", true);

    fireEvent.click(screen.getByRole("button", { name: "Watch screen share" }));

    expect(useVoiceStore.getState().watchingScreenShares).toEqual({ dave: true, bob: true });
  });
});
