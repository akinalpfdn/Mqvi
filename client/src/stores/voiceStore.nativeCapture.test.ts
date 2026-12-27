/**
 * The helper is started from here for both engines. What it is handed decides what viewers get:
 * the HDR engine must carry "Sharp Video"'s own bitrate, and the token must come from the voice
 * channel's server — not whichever server happens to be on screen, which refuses it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../api/voice", () => ({
  getVoiceToken: vi.fn(),
  getScreenShareToken: vi.fn(),
  reportScreenShareFallback: vi.fn(() => Promise.resolve()),
  reportScreenShareStop: vi.fn(() => Promise.resolve()),
  getCallScreenShareToken: vi.fn(),
  reportCallScreenShareFallback: vi.fn(() => Promise.resolve()),
  reportCallScreenShareStop: vi.fn(() => Promise.resolve()),
}));
vi.mock("../api/client", () => ({ ensureFreshToken: vi.fn() }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k, language: "en" } }));
vi.mock("./serverStore", () => ({
  useServerStore: { getState: () => ({ activeServerId: "browsing-server" }) },
}));

import { useVoiceStore } from "./voiceStore";
import { useToastStore } from "./toastStore";
import * as voiceApi from "../api/voice";
import { INSTANCE_ID } from "../utils/deviceId";
import { CALL_END_GRACE_MS } from "../utils/callShareEnd";

const startGameCapture = vi.fn();
const stopGameCapture = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.mocked(voiceApi.getScreenShareToken).mockResolvedValue({
    success: true,
    data: { url: "wss://lk", token: "tok", e2ee_passphrase: "pass", channel_id: "c1" },
  } as Awaited<ReturnType<typeof voiceApi.getScreenShareToken>>);
  vi.mocked(voiceApi.reportScreenShareFallback).mockClear();
  vi.mocked(voiceApi.reportScreenShareStop).mockClear();
  stopGameCapture.mockClear();
  startGameCapture.mockReset().mockResolvedValue({ started: true });
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    platform: "win32",
    startGameCapture,
    stopGameCapture,
  };
  useToastStore.setState({ toasts: [] });
  useVoiceStore.setState({
    voiceTarget: { kind: "channel", channelId: "c1", serverId: "voice-server" },
    currentVoiceChannelId: "c1",
    currentVoiceServerId: "voice-server",
    screenShareQuality: "1080p",
    isNativeCapturing: false,
  });
});

afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe("startNativeCapture", () => {
  it("should hand the HDR engine the browser engine's own bitrate", async () => {
    await useVoiceStore.getState().startNativeCapture("screen:1:0", "sharp_hdr");

    expect(startGameCapture).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "sharp", maxBitrate: 3_000_000, maxHeight: 1080 })
    );
  });

  it("should start smooth with no engine flags, exactly as before", async () => {
    await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");

    const opts = startGameCapture.mock.calls[0][0] as Record<string, unknown>;
    expect(opts.engine).toBeUndefined();
    expect(opts.maxBitrate).toBeUndefined();
  });

  it("should ask the voice channel's server for the token, not the one on screen", async () => {
    await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");

    expect(voiceApi.getScreenShareToken).toHaveBeenCalledWith("voice-server", "c1");
  });

  it("should mark the share live only once the helper is publishing", async () => {
    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "sharp_hdr");

    expect(result).toEqual({ ok: true });
    expect(useVoiceStore.getState().isNativeCapturing).toBe(true);
    expect(useVoiceStore.getState().nativeCapture?.engine).toBe("sharp_hdr");
  });

  it("should carry the engine in a failure, so the report can name it", async () => {
    startGameCapture.mockResolvedValue({ started: false, error: "boom" });

    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "sharp_hdr");

    expect(result).toMatchObject({ ok: false, engine: "sharp_hdr", reason: "helper_failed", detail: "boom" });
    expect(useVoiceStore.getState().isNativeCapturing).toBe(false);
  });
});

describe("reportNativeFallback", () => {
  const failure = { ok: false, reason: "helper_failed", place: { serverId: "s1", channelId: "c1" } } as const;

  it("should tell the user the HDR correction did not start, not that smooth did not", () => {
    useVoiceStore.getState().reportNativeFallback({ ...failure, engine: "sharp_hdr" as const });

    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(["voice:hdrSharpFellBack"]);
    expect(voiceApi.reportScreenShareFallback).toHaveBeenCalledWith("s1", "c1", "sharp_hdr", "helper_failed", undefined);
  });

  it("should keep the smooth wording for smooth", () => {
    useVoiceStore.getState().reportNativeFallback({ ...failure, engine: "smooth" as const });

    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(["voice:smoothFellBackToSharp"]);
  });

  it("should stay silent when nothing was attempted", () => {
    useVoiceStore.getState().reportNativeFallback({ ok: false });

    expect(useToastStore.getState().toasts).toEqual([]);
    expect(voiceApi.reportScreenShareFallback).not.toHaveBeenCalled();
  });
});

describe("endNativeCaptureByHelper", () => {
  const toasts = () => useToastStore.getState().toasts;

  beforeEach(() => {
    useVoiceStore.setState({
      isNativeCapturing: true,
      nativeCapture: { engine: "sharp_hdr", startedAt: Date.now() - 60_000 },
    });
  });

  // Closing the shared window is the user ending the share. The browser engine ends quietly then;
  // the helper engines used to call it "stopped unexpectedly", under a mode the user never picked.
  it("should end quietly when the shared source went away", () => {
    useVoiceStore.getState().endNativeCaptureByHelper(3, "");

    expect(toasts()).toEqual([]);
    expect(useVoiceStore.getState().isNativeCapturing).toBe(false);
    expect(useVoiceStore.getState().nativeCapture).toBeNull();
    const [, , engine, reason, aliveMs] = vi.mocked(voiceApi.reportScreenShareStop).mock.calls[0];
    expect([engine, reason]).toEqual(["sharp_hdr", "track_ended"]);
    expect(aliveMs).toBeGreaterThanOrEqual(60_000);
  });

  it("should name the engine that really failed, and report why", () => {
    useVoiceStore.getState().endNativeCaptureByHelper(1, "encoder failed 30 frames in a row");

    expect(toasts().map((t) => t.message)).toEqual(["voice:sharpCaptureStopped"]);
    expect(voiceApi.reportScreenShareStop).toHaveBeenCalledWith(
      "voice-server", "c1", "sharp_hdr", "helper_exited", expect.any(Number), "encoder failed 30 frames in a row"
    );
  });

  it("should keep the smooth wording for a smooth share", () => {
    useVoiceStore.setState({ nativeCapture: { engine: "smooth", startedAt: Date.now() } });
    useVoiceStore.getState().endNativeCaptureByHelper(1, "");

    expect(toasts().map((t) => t.message)).toEqual(["voice:smoothCaptureStopped"]);
  });

  it("should do nothing for a helper we stopped ourselves", () => {
    useVoiceStore.setState({ isNativeCapturing: false, nativeCapture: null });
    useVoiceStore.getState().endNativeCaptureByHelper(0, "");

    expect(toasts()).toEqual([]);
    expect(voiceApi.reportScreenShareStop).not.toHaveBeenCalled();
  });
});

// A stop, or the call ending, while the helper comes up must end the share; the start must not
// bring it back afterwards, and nobody may fall back or warn about it.
describe("startNativeCapture overtaken by a stop", () => {
  it("should not mark the share live when it was stopped while the token was fetched", async () => {
    vi.mocked(voiceApi.getScreenShareToken).mockImplementation(async () => {
      useVoiceStore.getState().stopNativeCapture();
      return {
        success: true,
        data: { url: "wss://lk", token: "tok", e2ee_passphrase: "pass", channel_id: "c1" },
      } as Awaited<ReturnType<typeof voiceApi.getScreenShareToken>>;
    });

    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");

    expect(result).toEqual({ ok: false, cancelled: true });
    expect(startGameCapture).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().isNativeCapturing).toBe(false);
  });

  it("should not mark the share live when the call ended while the helper came up", async () => {
    startGameCapture.mockImplementation(async () => {
      useVoiceStore.getState()._teardownSession();
      return { started: true };
    });

    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");

    expect(result).toEqual({ ok: false, cancelled: true });
    // Nothing was live yet, but the helper was coming up: only main can end it.
    expect(stopGameCapture).toHaveBeenCalled();
    expect(useVoiceStore.getState().isNativeCapturing).toBe(false);
    expect(voiceApi.reportScreenShareFallback).not.toHaveBeenCalled();
  });
});


describe("the room's key", () => {
  it("should give the helper a channel's key", async () => {
    await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");

    expect(startGameCapture).toHaveBeenCalledWith(expect.objectContaining({ e2eePassphrase: "pass" }));
  });

  // A channel's shares are encrypted. An answer without the key must never become a share in the clear.
  it("should not share in a channel whose key did not come", async () => {
    vi.mocked(voiceApi.getScreenShareToken).mockResolvedValue({
      success: true, data: { url: "wss://lk", token: "tok", channel_id: "c1" },
    } as Awaited<ReturnType<typeof voiceApi.getScreenShareToken>>);

    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");

    expect(result).toMatchObject({ ok: false, reason: "no_token" });
    expect(startGameCapture).not.toHaveBeenCalled();
  });
});

describe("in a DM or group call", () => {
  const grant = (e2ee_enabled: boolean) => ({ success: true, data: { url: "wss://call", token: "call-tok", e2ee_enabled } });

  beforeEach(() => {
    vi.mocked(voiceApi.getScreenShareToken).mockClear();
    vi.mocked(voiceApi.getCallScreenShareToken).mockReset().mockResolvedValue(grant(false));
    vi.mocked(voiceApi.reportCallScreenShareFallback).mockClear();
    vi.mocked(voiceApi.reportCallScreenShareStop).mockClear();
    useVoiceStore.setState({
      voiceTarget: { kind: "call", callId: "call-1" }, currentVoiceChannelId: null, currentVoiceServerId: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    useVoiceStore.setState({ voiceTarget: null });
  });

  it("should share into the call's room, which has no key", async () => {
    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "sharp_hdr");

    expect(result).toEqual({ ok: true });
    expect(voiceApi.getCallScreenShareToken).toHaveBeenCalledWith("call-1", INSTANCE_ID);
    expect(voiceApi.getScreenShareToken).not.toHaveBeenCalled();
    expect(startGameCapture).toHaveBeenCalledWith(
      expect.objectContaining({ url: "wss://call", token: "call-tok", e2eePassphrase: null, engine: "sharp" }));
  });

  it.each([
    ["is refused", { success: false, error: "forbidden", httpStatus: 403 }],
    ["says the room is encrypted", grant(true)],
  ])("should not start the helper when the token %s, and report it to the call", async (_, response) => {
    vi.mocked(voiceApi.getCallScreenShareToken).mockResolvedValue(response);

    const result = await useVoiceStore.getState().startNativeCapture("screen:1:0", "smooth");
    expect(result).toMatchObject({ ok: false, reason: "no_token", place: { callId: "call-1" } });
    expect(startGameCapture).not.toHaveBeenCalled();

    if (!result.ok) useVoiceStore.getState().reportNativeFallback(result);
    expect(voiceApi.reportCallScreenShareFallback).toHaveBeenCalledWith("call-1", "smooth", "no_token", expect.any(String));
    expect(voiceApi.reportScreenShareFallback).not.toHaveBeenCalled();
  });

  it("should warn and report a helper that died only when the call goes on", () => {
    vi.useFakeTimers();
    const die = () => {
      useVoiceStore.setState({ isNativeCapturing: true, nativeCapture: { engine: "smooth", startedAt: Date.now() } });
      useVoiceStore.getState().endNativeCaptureByHelper(1, "encoder failed");
      expect(useVoiceStore.getState().isNativeCapturing).toBe(false);
    };
    die();
    vi.advanceTimersByTime(CALL_END_GRACE_MS);
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(["voice:smoothCaptureStopped"]);
    expect(voiceApi.reportCallScreenShareStop).toHaveBeenCalledExactlyOnceWith(
      "call-1", "smooth", "helper_exited", 0, "encoder failed");

    // The other side hung up: the room closed under the helper before the call's end arrived here.
    useToastStore.setState({ toasts: [] });
    vi.mocked(voiceApi.reportCallScreenShareStop).mockClear();
    die();
    useVoiceStore.setState({ voiceTarget: null });
    vi.advanceTimersByTime(CALL_END_GRACE_MS);
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(voiceApi.reportCallScreenShareStop).not.toHaveBeenCalled();
  });
});
