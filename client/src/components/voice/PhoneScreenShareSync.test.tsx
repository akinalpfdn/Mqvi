/**
 * The phone's screen share runs in the native plugin's own `{id}_ss` room, so the call's LiveKit
 * participant never shows it published. Presence used to follow only that participant: the share
 * reached the SFU and nobody could watch it. On iOS the start was never even reached — it lived in
 * VoiceStateManager, which iOS's native voice does not mount.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  getScreenShareToken: vi.fn(),
  getCallScreenShareToken: vi.fn(),
  reportScreenShareStop: vi.fn(),
  reportCallScreenShareStop: vi.fn(),
  isNativeCallShareActive: vi.fn(),
  startNativeScreenShare: vi.fn(),
  stopNativeScreenShare: vi.fn(),
  nativeShareStopped: null as (() => void) | null,
  nativeShareStartedBySystem: null as (() => void) | null,
}));

vi.mock("../../api/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/voice")>()),
  getScreenShareToken: h.getScreenShareToken,
  reportScreenShareStop: h.reportScreenShareStop,
  getCallScreenShareToken: h.getCallScreenShareToken,
  reportCallScreenShareStop: h.reportCallScreenShareStop,
}));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  startNativeScreenShare: h.startNativeScreenShare,
  stopNativeScreenShare: h.stopNativeScreenShare,
  isNativeCallShareActive: h.isNativeCallShareActive,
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
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { INSTANCE_ID } from "../../utils/deviceId";
import { CALL_END_GRACE_MS } from "../../utils/callShareEnd";

const wsSend = vi.fn();
const limits720 = { shortSide: 720, maxBitrate: 2_000_000 };
const callGrant = { success: true, data: { url: "wss://call", token: "call-tok", e2ee_enabled: false } };

beforeEach(() => {
  h.getScreenShareToken.mockReset().mockResolvedValue({ success: true, data: { url: "wss://lk", token: "tok" } });
  h.reportScreenShareStop.mockReset().mockResolvedValue(undefined);
  h.getCallScreenShareToken.mockReset().mockResolvedValue(callGrant);
  h.reportCallScreenShareStop.mockReset().mockResolvedValue(undefined);
  h.isNativeCallShareActive.mockReset().mockResolvedValue(false);
  h.startNativeScreenShare.mockReset();
  h.stopNativeScreenShare.mockReset().mockResolvedValue(undefined);
  h.nativeShareStopped = null;
  h.nativeShareStartedBySystem = null;
  wsSend.mockReset();
  useP2PCallStore.setState({ mediaStatus: null });
  useVoiceStore.setState({
    voiceTarget: { kind: "channel", channelId: "c1", serverId: "s1" },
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

  it.each(["user", "system"])("should tell the server once per start and stop (%s)", async (by) => {
    share(async () => true);
    await waitFor(() => expect(announced(true)).toBe(true));

    act(() => (by === "user" ? useVoiceStore.setState({ isStreaming: false }) : h.nativeShareStopped?.()));
    await act(async () => {});

    expect(wsSend.mock.calls.map(([, d]) => (d as { is_streaming: boolean }).is_streaming)).toEqual([true, false]);
  });
});

describe("starting a phone share", () => {
  it("should ask the voice channel's server for the share's token", async () => {
    share(async () => true);

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith("wss://lk", "tok", limits720));
    expect(h.getScreenShareToken).toHaveBeenCalledWith("s1", "c1");
  });

  // The choice used to change only the label viewers saw.
  it("should start at the chosen quality", async () => {
    useVoiceStore.setState({ screenShareQuality: "1080p" });
    share(async () => true);

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith(
      "wss://lk", "tok", { shortSide: 1080, maxBitrate: 5_000_000 }));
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

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith("wss://lk", "tok", limits720));
    expect(useVoiceStore.getState().isStreaming).toBe(true);
  });

  it("should end the broadcast outside a call", async () => {
    useVoiceStore.setState({ voiceTarget: null, currentVoiceChannelId: null });
    render(<PhoneScreenShareSync />);
    await waitFor(() => expect(h.nativeShareStartedBySystem).not.toBeNull());

    act(() => h.nativeShareStartedBySystem?.());

    await waitFor(() => expect(h.stopNativeScreenShare).toHaveBeenCalled());
    expect(useVoiceStore.getState().isStreaming).toBe(false);
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();
  });
});

// Calls were moved to the same LiveKit rooms as channels, but the phone's share stayed channel-only:
// the button turned on and nothing was sent.
describe("a phone share in a DM or group call", () => {
  beforeEach(() => {
    useP2PCallStore.setState({ mediaStatus: "connected" });
    useVoiceStore.setState({
      voiceTarget: { kind: "call", callId: "call-1" },
      currentVoiceServerId: null,
      currentVoiceChannelId: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const notReady = () => Object.assign(new Error("The call is not connected"), { code: "CALL_NOT_READY" });
  const isStreaming = () => useVoiceStore.getState().isStreaming;

  it("should share into the call's room, tied to the call, without telling a channel", async () => {
    share(async () => true);

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith("wss://call", "call-tok", limits720, "call-1"));
    expect(h.getCallScreenShareToken).toHaveBeenCalledWith("call-1", INSTANCE_ID);
    expect(h.getScreenShareToken).not.toHaveBeenCalled();
    await act(async () => {});
    expect(isStreaming()).toBe(true);
    expect(wsSend).not.toHaveBeenCalled();
  });

  it("should wait for the call's connection and take a fresh token each time", async () => {
    vi.useFakeTimers();
    useP2PCallStore.setState({ mediaStatus: "connecting" });
    h.getCallScreenShareToken.mockResolvedValueOnce({ success: false, httpStatus: 409, error: "conflict" });
    h.startNativeScreenShare.mockRejectedValueOnce(notReady()).mockResolvedValue(true);
    render(<PhoneScreenShareSync />);
    act(() => useVoiceStore.setState({ isStreaming: true }));
    await act(async () => {});
    expect(h.getCallScreenShareToken).not.toHaveBeenCalled();

    useP2PCallStore.setState({ mediaStatus: "connected" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(h.startNativeScreenShare).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    expect(h.startNativeScreenShare).toHaveBeenCalledTimes(2);
    expect(h.getCallScreenShareToken).toHaveBeenCalledTimes(3);
    expect(isStreaming()).toBe(true);
  });

  it("should give up and report it when the call never gets ready", async () => {
    vi.useFakeTimers();
    h.getCallScreenShareToken.mockResolvedValue({ success: false, httpStatus: 409, error: "conflict" });
    share(async () => true);

    await act(() => vi.advanceTimersByTimeAsync(6_500 + CALL_END_GRACE_MS));

    expect(isStreaming()).toBe(false);
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();
    expect(h.reportCallScreenShareStop).toHaveBeenCalledExactlyOnceWith(
      "call-1", "mobile", "start_failed", 0, expect.stringContaining("not ready"));
    expect(h.reportScreenShareStop).not.toHaveBeenCalled();
  });

  it.each([
    ["the server refuses", { success: false, httpStatus: 403, error: "forbidden" }],
    ["the room expects encryption", { success: true, data: { ...callGrant.data, e2ee_enabled: true } }],
  ])("should not share and not ask again when %s", async (_, response) => {
    h.getCallScreenShareToken.mockResolvedValue(response);
    share(async () => true);

    await waitFor(() => expect(isStreaming()).toBe(false));
    expect(h.getCallScreenShareToken).toHaveBeenCalledTimes(1);
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();
  });

  it("should bring up nothing when the call ends while the share waits for it", async () => {
    vi.useFakeTimers();
    h.startNativeScreenShare.mockRejectedValueOnce(notReady()).mockResolvedValue(true);
    render(<PhoneScreenShareSync />);
    act(() => useVoiceStore.setState({ isStreaming: true }));
    await act(async () => {});
    expect(h.startNativeScreenShare).toHaveBeenCalledTimes(1);

    act(() => useVoiceStore.setState({ isStreaming: false }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));

    expect(h.getCallScreenShareToken).toHaveBeenCalledTimes(1);
    expect(h.startNativeScreenShare).toHaveBeenCalledTimes(1);
    expect(h.stopNativeScreenShare).toHaveBeenCalled();
    expect(h.reportCallScreenShareStop).not.toHaveBeenCalled();
  });

  // VoiceProvider clears the token and isStreaming for a call's reconnect; the capture went on.
  it("should stop the capture when the call's connection drops", async () => {
    share(async () => true);
    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalled());
    await act(async () => {});

    act(() => useVoiceStore.setState({
      voiceTarget: { kind: "call", callId: "call-1" }, livekitToken: null, livekitUrl: null, isStreaming: false,
    }));

    expect(h.stopNativeScreenShare).toHaveBeenCalled();
  });

  it("should share a broadcast started from Control Center", async () => {
    h.startNativeScreenShare.mockResolvedValue(true);
    render(<PhoneScreenShareSync />);
    await waitFor(() => expect(h.nativeShareStartedBySystem).not.toBeNull());

    act(() => h.nativeShareStartedBySystem?.());

    await waitFor(() => expect(h.startNativeScreenShare).toHaveBeenCalledWith("wss://call", "call-tok", limits720, "call-1"));
    expect(h.stopNativeScreenShare).not.toHaveBeenCalled();
  });

  it("should show a share the previous page left running, and stop it from the button", async () => {
    h.isNativeCallShareActive.mockResolvedValue(true);
    render(<PhoneScreenShareSync />);

    await waitFor(() => expect(isStreaming()).toBe(true));
    expect(h.isNativeCallShareActive).toHaveBeenCalledWith("call-1");
    expect(h.startNativeScreenShare).not.toHaveBeenCalled();

    act(() => useVoiceStore.setState({ isStreaming: false }));
    expect(h.stopNativeScreenShare).toHaveBeenCalled();
  });

  it("should report a share that ended on its own only when the call goes on", async () => {
    vi.useFakeTimers();
    share(async () => true);
    await act(async () => {});
    act(() => h.nativeShareStopped?.());
    expect(isStreaming()).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS));
    expect(h.reportCallScreenShareStop).toHaveBeenCalledExactlyOnceWith(
      "call-1", "mobile", "track_ended", expect.any(Number), undefined);

    h.reportCallScreenShareStop.mockClear();
    act(() => useVoiceStore.setState({ isStreaming: true }));
    await act(async () => {});
    act(() => h.nativeShareStopped?.());
    act(() => useVoiceStore.setState({ voiceTarget: null })); // the end arrives a moment later
    await act(() => vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS));
    expect(h.reportCallScreenShareStop).not.toHaveBeenCalled();
  });
});
