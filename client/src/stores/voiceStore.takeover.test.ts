/**
 * The app whose call another device of the user took over lets everything of it go — the phone's
 * screen share included, which otherwise kept streaming from a device no longer in voice. A join
 * after that starts clean: a takeover flag left set used to silence the next real drop's rejoin.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({ stopNativeScreenShare: vi.fn() }));
vi.mock("../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/nativePlugins")>()),
  stopNativeScreenShare: h.stopNativeScreenShare,
}));
vi.mock("../api/voice", () => ({
  getVoiceToken: vi.fn(async (_s: string, channelId: string) => ({
    success: true,
    data: { token: "t", url: "wss://lk", channel_id: channelId },
  })),
}));
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  ensureFreshToken: vi.fn(async () => "access"),
}));
vi.mock("../utils/devicePermissions", () => ({ ensureMicPermission: vi.fn(async () => true) }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));

import { useVoiceStore } from "./voiceStore";

beforeEach(() => {
  h.stopNativeScreenShare.mockReset().mockResolvedValue(undefined);
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    currentVoiceServerId: "srv",
    livekitToken: "live",
    isStreaming: true,
    wasReplaced: false,
  });
});

describe("a call another device of the user took over", () => {
  it("should stop the phone's screen share with the call", () => {
    useVoiceStore.getState().handleVoiceReplaced("vc");

    expect(h.stopNativeScreenShare).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().isStreaming).toBe(false);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });

  it("should not keep the takeover flag into the next call", async () => {
    useVoiceStore.getState().handleVoiceReplaced("vc");
    expect(useVoiceStore.getState().wasReplaced).toBe(true);

    await useVoiceStore.getState().joinVoiceChannel("next", "srv");

    expect(useVoiceStore.getState().wasReplaced).toBe(false);
  });
});
