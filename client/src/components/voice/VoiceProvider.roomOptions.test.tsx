/**
 * LiveKit builds a new Room whenever the options handed to LiveKitRoom change (it compares them by
 * JSON). Changing the mic or the share quality mid-call used to change them, which dropped the call,
 * the share, and the mic's noise processing.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render } from "@testing-library/react";
import type { RoomOptions } from "livekit-client";

const seen = vi.hoisted(() => ({ options: [] as Array<RoomOptions | undefined> }));

vi.mock("@livekit/components-react", () => ({
  LiveKitRoom: (props: { options?: RoomOptions; children?: React.ReactNode }) => {
    seen.options.push(props.options);
    return props.children ?? null;
  },
  RoomAudioRenderer: () => null,
}));
vi.mock("./VoiceStateManager", () => ({ default: () => null }));
vi.mock("./RoomMedia", () => ({ default: () => null }));
vi.mock("./VoiceRoomControlBridge", () => ({ default: () => null }));
vi.mock("./NativeVoiceStateSync", () => ({ default: () => null }));
vi.mock("../../utils/nativePlugins", () => ({
  usesNativeVoice: () => false,
  nativeVoiceConnect: vi.fn(),
  onNativeVoiceActiveSpeakers: vi.fn(async () => () => {}),
  onNativeVoiceDisconnected: vi.fn(async () => () => {}),
}));
vi.mock("../../utils/voiceConnectWatch", () => ({
  VOICE_CONNECT_FAILURE: "voice_connect_failure",
  watchVoiceConnect: () => ({ connected: () => {}, cancel: () => {} }),
}));
vi.mock("../../errorReporting", () => ({ errorReporting: { reportFailure: vi.fn() } }));
vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));

import VoiceProvider from "./VoiceProvider";
import { useVoiceStore } from "../../stores/voiceStore";

function lastOptions(): string {
  return JSON.stringify(seen.options[seen.options.length - 1]);
}

beforeEach(() => {
  seen.options.length = 0;
  useVoiceStore.setState({
    livekitUrl: null,
    livekitToken: null,
    e2eePassphrase: null,
    inputDevice: "mic-a",
    screenShareQuality: "720p",
  });
});

function joinCall() {
  act(() => {
    useVoiceStore.setState({ livekitUrl: "wss://lk.test", livekitToken: "tok" });
  });
}

describe("VoiceProvider room options", () => {
  it("should open the call on the microphone chosen when joining", () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    joinCall();

    expect(JSON.parse(lastOptions()).audioCaptureDefaults.deviceId).toBe("mic-a");
  });

  it("should not rebuild the room when the microphone changes mid-call", () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    joinCall();
    const before = lastOptions();

    act(() => {
      useVoiceStore.setState({ inputDevice: "mic-b" });
    });

    expect(lastOptions()).toBe(before);
  });

  it("should not rebuild the room when the share quality changes mid-call", () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    joinCall();
    const before = lastOptions();

    act(() => {
      useVoiceStore.setState({ screenShareQuality: "1080p" });
    });

    expect(lastOptions()).toBe(before);
  });
});
