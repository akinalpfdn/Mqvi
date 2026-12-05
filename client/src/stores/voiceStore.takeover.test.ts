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
import { useAuthStore } from "./authStore";
import type { User, VoiceState } from "../types";

const own = (channel_id: string) =>
  ({ user_id: "me", channel_id, username: "me", display_name: "me", avatar_url: "" }) as VoiceState;

beforeEach(() => {
  h.stopNativeScreenShare.mockReset().mockResolvedValue(undefined);
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    currentVoiceServerId: "srv",
    livekitToken: "live",
    isStreaming: true,
    wasReplaced: false,
    voiceStates: { vc: [own("vc")] },
  });
  // Fixture: the store reads only the id.
  useAuthStore.setState({ user: { id: "me" } as unknown as User });
});

describe("a call another device of the user took over", () => {
  it("should stop the phone's screen share with the call", () => {
    useVoiceStore.getState().handleVoiceReplaced("vc");

    expect(h.stopNativeScreenShare).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().isStreaming).toBe(false);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });

  // The PC took the call over in the same channel: the user is still there, and the server sends only
  // an update for them. Scrubbing them here showed the channel empty on the phone.
  it("should leave the user in the channel list, where the other device holds the call", () => {
    useVoiceStore.getState().handleVoiceReplaced("vc");

    expect(useVoiceStore.getState().voiceStates.vc?.map((s) => s.user_id)).toEqual(["me"]);
  });

  it("should still take the user out of the channel list on a leave", () => {
    useVoiceStore.getState().leaveVoiceChannel();

    expect(useVoiceStore.getState().voiceStates.vc).toBeUndefined();
  });

  it("should not keep the takeover flag into the next call", async () => {
    useVoiceStore.getState().handleVoiceReplaced("vc");
    expect(useVoiceStore.getState().wasReplaced).toBe(true);

    await useVoiceStore.getState().joinVoiceChannel("next", "srv");

    expect(useVoiceStore.getState().wasReplaced).toBe(false);
  });
});
