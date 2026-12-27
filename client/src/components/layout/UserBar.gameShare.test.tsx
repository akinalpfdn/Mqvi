/** The running game is offered in a DM or group call as it is in a voice channel. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import UserBar from "./UserBar";
import { useAuthStore } from "../../stores/authStore";
import { useVoiceStore, type VoiceTarget } from "../../stores/voiceStore";
import type { User } from "../../types";

let detected: (game: { name: string; sourceId: string; icon: null }) => void = () => {};

beforeEach(() => {
  // Fixture: only what the row asks of Electron.
  window.electronAPI = {
    platform: "win32",
    startGameDetection: () => Promise.resolve(),
    stopGameDetection: () => Promise.resolve(),
    removeGameDetectionListeners: () => {},
    onGameDetected: (cb: typeof detected) => { detected = cb; },
  } as unknown as typeof window.electronAPI;
  detected = () => {};
  useAuthStore.setState({ user: { id: "alice", username: "alice" } as User });
});

afterEach(() => {
  act(() => useVoiceStore.setState({ voiceTarget: null, currentVoiceChannelId: null }));
  window.electronAPI = undefined;
});

const channel: VoiceTarget = { kind: "channel", channelId: "vc", serverId: "s" };
const call: VoiceTarget = { kind: "call", callId: "call-1" };

it.each([["a channel", channel, true], ["a call", call, true], ["neither", null, false]])(
  "should follow being in %s", (_, voiceTarget, offered) => {
    useVoiceStore.setState({ voiceTarget, currentVoiceChannelId: voiceTarget?.kind === "channel" ? "vc" : null });
    render(<UserBar onToggleMute={vi.fn()} onToggleDeafen={vi.fn()} onToggleScreenShare={vi.fn()} onDisconnect={vi.fn()} />);
    act(() => detected({ name: "Kenshi", sourceId: "window:42:0", icon: null }));

    expect(screen.queryByText("Kenshi") !== null).toBe(offered);
  });
