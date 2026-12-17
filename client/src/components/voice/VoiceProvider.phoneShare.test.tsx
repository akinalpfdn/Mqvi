/**
 * The phone's screen share runs beside the call on both phones. It used to live in VoiceStateManager,
 * which iOS's native voice does not mount, so the share button on iOS started nothing.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ nativeVoice: false, capacitor: false }));

vi.mock("@livekit/components-react", () => ({
  LiveKitRoom: (props: { children?: React.ReactNode }) => props.children ?? null,
  RoomAudioRenderer: () => null,
}));
vi.mock("./VoiceStateManager", () => ({ default: () => null }));
vi.mock("./RoomMedia", () => ({ default: () => null }));
vi.mock("./VoiceRoomControlBridge", () => ({ default: () => null }));
vi.mock("./NativeVoiceStateSync", () => ({ default: () => null }));
vi.mock("./PhoneScreenShareSync", () => ({ default: () => <div data-testid="phone-share" /> }));
vi.mock("../../utils/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/constants")>()),
  isCapacitor: () => h.capacitor,
}));
vi.mock("../../utils/nativePlugins", () => ({
  NativeVoice: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    getCameraState: vi.fn(async () => ({})),
  },
  usesNativeVoice: () => h.nativeVoice,
  nativeVoiceConnect: vi.fn(async () => undefined),
  onNativeVoiceActiveSpeakers: vi.fn(async () => () => {}),
  onNativeVoiceDisconnected: vi.fn(async () => () => {}),
  onNativeVoiceMoved: vi.fn(async () => () => {}),
  onNativeVoiceMoveFailed: vi.fn(async () => () => {}),
  onNativeVoiceEndedBySystem: vi.fn(async () => () => {}),
  onNativeVoiceMutedBySystem: vi.fn(async () => () => {}),
}));
vi.mock("../../utils/voiceConnectWatch", () => ({
  VOICE_CONNECT_FAILURE: "voice_connect_failure",
  watchVoiceConnect: () => ({ connected: () => {}, cancel: () => {} }),
}));
vi.mock("../../errorReporting", () => ({ errorReporting: { reportFailure: vi.fn() } }));
vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));

import VoiceProvider from "./VoiceProvider";
import { useVoiceStore } from "../../stores/voiceStore";

beforeEach(() => {
  useVoiceStore.setState({ livekitUrl: null, livekitToken: null, e2eePassphrase: null });
});

function inCall(platform: { capacitor: boolean; nativeVoice: boolean }) {
  h.capacitor = platform.capacitor;
  h.nativeVoice = platform.nativeVoice;
  render(<VoiceProvider>{null}</VoiceProvider>);
  act(() => useVoiceStore.setState({ livekitUrl: "wss://lk.test", livekitToken: "tok" }));
}

describe("the phone's screen share", () => {
  it("should run on iOS, where the call is native", () => {
    inCall({ capacitor: true, nativeVoice: true });

    expect(screen.queryByTestId("phone-share")).not.toBeNull();
  });

  it("should run on Android", () => {
    inCall({ capacitor: true, nativeVoice: false });

    expect(screen.queryByTestId("phone-share")).not.toBeNull();
  });

  it("should not run on desktop", () => {
    inCall({ capacitor: false, nativeVoice: false });

    expect(screen.queryByTestId("phone-share")).toBeNull();
  });
});
