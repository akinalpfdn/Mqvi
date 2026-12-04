/**
 * After a reconnect the server sends the full voice picture. A client still in a call re-asserts it
 * when the server has lost it, and otherwise leaves the call alone: a resync must never end a call
 * that is still running (the April 2026 regression came through the same re-register).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import type { User, WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const ME = "me";
const sendVoiceJoin = vi.fn();
const leaveVoiceChannel = vi.fn();
const teardown = vi.fn();

const entry = (user_id: string, channel_id: string) => ({
  user_id, channel_id, server_id: "s1", username: user_id, display_name: user_id, avatar_url: "",
  is_muted: false, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false,
});

beforeEach(() => {
  sendVoiceJoin.mockReset();
  leaveVoiceChannel.mockReset();
  teardown.mockReset();
  // Fixture: the handler reads only the id.
  useAuthStore.setState({ user: { id: ME } as unknown as User });
  useVoiceStore.setState({
    currentVoiceChannelId: "c1",
    currentVoiceServerId: "s1",
    livekitToken: "live",
    voiceStates: {},
    wasReplaced: false,
    leaveVoiceChannel,
    _teardownSession: teardown,
  });
});

async function resync(states: ReturnType<typeof entry>[]) {
  await handleVoiceEvent(
    { op: "voice_states_sync", d: { states }, seq: 1 } as unknown as WSMessage,
    { sendVoiceJoin } as unknown as WSHandlerContext
  );
}

function stillInTheCall() {
  expect(useVoiceStore.getState().currentVoiceChannelId).toBe("c1");
  expect(useVoiceStore.getState().livekitToken).toBe("live");
  expect(leaveVoiceChannel).not.toHaveBeenCalled();
  expect(teardown).not.toHaveBeenCalled();
}

describe("a resync while in a call", () => {
  it("should re-assert the call when the server has lost it, and keep it", async () => {
    await resync([entry("someone", "c1")]);

    expect(sendVoiceJoin.mock.calls).toEqual([["c1"]]);
    stillInTheCall();
  });

  it("should leave the call alone when the server agrees", async () => {
    await resync([entry(ME, "c1"), entry("someone", "c1")]);

    expect(sendVoiceJoin).not.toHaveBeenCalled();
    stillInTheCall();
  });
});
