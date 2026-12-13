/**
 * The phone's screen share runs in the native plugin's own `{id}_ss` room, so the call's LiveKit
 * participant never shows it published. Presence used to follow only that participant: the share
 * reached the SFU and nobody could watch it. On iOS the start was never even reached — it lived in
 * VoiceStateManager, which iOS's native voice does not mount.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  getScreenShareToken: vi.fn(),
  reportScreenShareStop: vi.fn(),
  startNativeScreenShare: vi.fn(),
  stopNativeScreenShare: vi.fn(),
  nativeShareStopped: null as (() => void) | null,
  nativeShareStartedBySystem: null as (() => void) | null,
}));

vi.mock("../../api/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/voice")>()),
  getScreenShareToken: h.getScreenShareToken,
  reportScreenShareStop: h.reportScreenShareStop,
}));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  startNativeScreenShare: h.startNativeScreenShare,
  stopNativeScreenShare: h.stopNativeScreenShare,
  onNativeScreenShareStopped: async (handler: () => void) => {
    h.nativeShareStopped = handler;
    return () => {};
  },
  onNativeScreenShareStartedBySystem: async (handler: () => void) => {
    h.nativeShareStartedBySystem = handler;
    return () => {};
  },
}));

import PhoneScreenShareSync from "./PhoneScreenShareSync";
import { useVoiceStore } from "../../stores/voiceStore";

const wsSend = vi.fn();

beforeEach(() => {
  h.getScreenShareToken.mockReset().mockResolvedValue({ success: true, data: { url: "wss://lk", token: "tok" } });
  h.reportScreenShareStop.mockReset().mockResolvedValue(undefined);
  h.startNativeScreenShare.mockReset();
  h.stopNativeScreenShare.mockReset().mockResolvedValue(undefined);
  h.nativeShareStopped = null;
  h.nativeShareStartedBySystem = null;
  wsSend.mockReset();
  useVoiceStore.setState({
    currentVoiceServerId: "s1",
    currentVoiceChannelId: "c1",
    isStreaming: false,
    screenShareQuality: "720p",
    pickedShareSourceId: null,
    _wsSend: wsSend,
  });
});

function announced(isStreaming: boolean) {
  return wsSend.mock.calls.some(
    ([op, d]) => op === "voice_state_update_request" && (d as { is_streaming: boolean }).is_streaming === isStreaming
  );
}

/** The user presses share; `start` is the plugin's start, which waits on the system prompt. */
function share(start: () => Promise<boolean>) {
  h.startNativeScreenShare.mockImplementation(start);
  const view = render(<PhoneScreenShareSync />);
  act(() => useVoiceStore.setState({ isStreaming: true }));
  return view;
}

describe("presence of a phone share", () => {
  it("should tell the server the share is on once it starts", async () => {
    share(async () => true);

    await waitFor(() => expect(announced(true)).toBe(true));
  });

  it("should not tell the server while the capture prompt is up", async () => {
    share(() => new Promise<boolean>(() => {}));
    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalled());

    expect(announced(true)).toBe(false);
  });

  it("should not tell the server the share is on when it fails to start", async () => {
    share(async () => {
      throw new Error("Screen capture permission denied");
    });

    await waitFor(() => expect(useVoiceStore.getState().isStreaming).toBe(false));
    expect(announced(true)).toBe(false);
  });

  it("should tell the server the share stopped when the user stops it", async () => {
    share(async () => true);
    await waitFor(() => expect(announced(true)).toBe(true));

    act(() => useVoiceStore.setState({ isStreaming: false }));

    await waitFor(() => expect(announced(false)).toBe(true));
    expect(h.stopNativeScreenShare).toHaveBeenCalled();
  });

  // Control Center on iOS, the system notification on Android, or the server closing the share's room.
  it("should tell the server the share stopped when the system ends it", async () => {
    share(async () => true);
    await waitFor(() => expect(announced(true)).toBe(true));

    act(() => h.nativeShareStopped?.());

    await waitFor(() => expect(announced(false)).toBe(true));
    expect(useVoiceStore.getState().isStreaming).toBe(false);
  });
});

describe("starting a phone share", () => {
  it("should ask the voice channel's server for the share's token", async () => {
    share(async () => true);

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith("wss://lk", "tok"));
    expect(h.getScreenShareToken).toHaveBeenCalledWith("s1", "c1");
  });

  // The button used to stay lit with nothing shared.
  it("should turn the share off when the server refuses a token", async () => {
    h.getScreenShareToken.mockResolvedValue({ success: false, error: "forbidden" });
    share(async () => true);

    await waitFor(() => expect(useVoiceStore.getState().isStreaming).toBe(false));
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();
  });

  it("should not start a share that was already wanted when it mounted", async () => {
    useVoiceStore.setState({ isStreaming: true });
    render(<PhoneScreenShareSync />);

    await act(async () => {});
    expect(h.getScreenShareToken).not.toHaveBeenCalled();
  });

  // The system's capture prompt can be up for as long as the user takes. A leave or kick in that
  // time stops a share that has no room yet; the start then finishes and must be stopped too.
  it("should stop the share once its start finishes after the call was left", async () => {
    let finishStart!: (started: boolean) => void;
    const { unmount } = share(
      () => new Promise<boolean>((resolve) => {
        finishStart = resolve;
      })
    );
    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalled());

    unmount(); // the call left
    act(() => useVoiceStore.setState({ isStreaming: false }));
    h.stopNativeScreenShare.mockClear();
    finishStart(true);

    await waitFor(() => expect(h.stopNativeScreenShare).toHaveBeenCalledTimes(1));
    expect(announced(true)).toBe(false);
  });

  it("should stop a share the user cancels while the capture prompt is up", async () => {
    share(() => new Promise<boolean>(() => {}));
    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalled());

    act(() => useVoiceStore.setState({ isStreaming: false }));

    await waitFor(() => expect(h.stopNativeScreenShare).toHaveBeenCalled());
    expect(announced(true)).toBe(false);
  });
});

// iOS Control Center can start the app's broadcast with no share asked for by the page. The plugin no
// longer lets the call's room publish it (it did, as a second share), so the page starts the share and
// the plugin's start publishes the running broadcast.
describe("a broadcast started from Control Center", () => {
  it("should start the share while in a call", async () => {
    h.startNativeScreenShare.mockResolvedValue(true);
    render(<PhoneScreenShareSync />);
    await waitFor(() => expect(h.nativeShareStartedBySystem).not.toBeNull());

    act(() => h.nativeShareStartedBySystem?.());

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith("wss://lk", "tok"));
    expect(useVoiceStore.getState().isStreaming).toBe(true);
  });

  it("should end the broadcast outside a call", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null });
    render(<PhoneScreenShareSync />);
    await waitFor(() => expect(h.nativeShareStartedBySystem).not.toBeNull());

    act(() => h.nativeShareStartedBySystem?.());

    await waitFor(() => expect(h.stopNativeScreenShare).toHaveBeenCalled());
    expect(useVoiceStore.getState().isStreaming).toBe(false);
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();
  });
});
