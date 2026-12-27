/**
 * iOS shows channel voice to CallKit as a call, so it is not suspended in the background with nothing
 * playing (measured 2026-12-11). The system call screen can then end the call or mute it, and the page
 * has to follow: the engine has already acted, possibly while the page slept.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render } from "@testing-library/react";

const h = vi.hoisted(() => ({
  ended: null as null | (() => void),
  muted: null as null | ((muted: boolean, callId?: string) => void),
  announceVoiceLeave: vi.fn(),
}));

vi.mock("@livekit/components-react", () => ({
  LiveKitRoom: (props: { children?: React.ReactNode }) => props.children ?? null,
  RoomAudioRenderer: () => null,
}));
vi.mock("./VoiceStateManager", () => ({ default: () => null }));
vi.mock("./RoomMedia", () => ({ default: () => null }));
vi.mock("./VoiceRoomControlBridge", () => ({ default: () => null }));
vi.mock("./NativeVoiceStateSync", () => ({ default: () => null }));
vi.mock("./PhoneScreenShareSync", () => ({ default: () => null }));
vi.mock("../../stores/shared/voiceLeaveOutbox", () => ({ announceVoiceLeave: h.announceVoiceLeave }));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  NativeVoice: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    setCameraEffect: vi.fn(async () => ({ needsImages: false })),
    getCameraState: vi.fn(async () => ({})),
  },
  usesNativeVoice: () => true,
  nativeVoiceConnect: vi.fn(async () => true),
  nativeVoiceSetMic: vi.fn(async () => {}),
  stopNativeVoiceSession: vi.fn(),
  onNativeVoiceActiveSpeakers: vi.fn(async () => () => {}),
  onNativeVoiceDisconnected: vi.fn(async () => () => {}),
  onNativeVoiceMoved: vi.fn(async () => () => {}),
  onNativeVoiceMoveFailed: vi.fn(async () => () => {}),
  onNativeVoiceEndedBySystem: vi.fn(async (handler: () => void) => {
    h.ended = handler;
    return () => {};
  }),
  onNativeVoiceMutedBySystem: vi.fn(async (handler: (muted: boolean, callId?: string) => void) => {
    h.muted = handler;
    return () => {};
  }),
}));
vi.mock("../../utils/voiceConnectWatch", () => ({
  VOICE_CONNECT_FAILURE: "voice_connect_failure",
  watchVoiceConnect: () => ({ connected: () => {}, cancel: () => {} }),
}));
vi.mock("../../errorReporting", () => ({ errorReporting: { reportFailure: vi.fn() } }));
vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));

import VoiceProvider from "./VoiceProvider";
import { useVoiceStore } from "../../stores/voiceStore";

const wsSend = vi.fn();

beforeEach(async () => {
  h.ended = null;
  h.muted = null;
  h.announceVoiceLeave.mockReset();
  wsSend.mockReset();
  useVoiceStore.setState({
    voiceTarget: { kind: "channel", channelId: "vc", serverId: "srv" },
    currentVoiceChannelId: "vc",
    currentVoiceServerId: "srv",
    livekitUrl: "wss://lk.test",
    livekitToken: "tok",
    isMuted: false,
    isDeafened: false,
    _wsSend: wsSend,
  });
  render(<VoiceProvider>{null}</VoiceProvider>);
  await vi.waitFor(() => expect(h.muted).not.toBeNull());
});

describe("the system call screen", () => {
  it("should leave the channel, telling the server, when it ends the call", () => {
    act(() => h.ended?.());

    expect(h.announceVoiceLeave).toHaveBeenCalledWith("vc", "ended_by_system");
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });

  it("should mute the app and tell the server when it mutes the call", () => {
    act(() => h.muted?.(true));

    expect(useVoiceStore.getState().isMuted).toBe(true);
    expect(wsSend).toHaveBeenCalledWith("voice_state_update_request", { is_muted: true, is_deafened: false });
  });

  it("applies only the current DM mute and never announces it to a channel", () => {
    act(() => useVoiceStore.setState({ currentVoiceChannelId: null, voiceTarget: { kind: "call", callId: "dm" } }));
    act(() => h.muted?.(true, "previous"));
    act(() => h.muted?.(true));
    expect(useVoiceStore.getState().isMuted).toBe(false);
    act(() => h.muted?.(true, "dm"));
    expect(useVoiceStore.getState().isMuted).toBe(true);
    expect(wsSend).not.toHaveBeenCalled();
  });

  it("should do nothing when the app is already as the screen says", () => {
    act(() => h.muted?.(false));

    expect(wsSend).not.toHaveBeenCalled();
  });
});
