/**
 * Presence, not a LiveKit track going away, says a share ended: a track also goes away while a share
 * restarts at a new quality. So the watch is dropped here when the streamer stops or leaves.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({ playJoinSound: vi.fn(), playLeaveSound: vi.fn() }));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { useVoiceStore } from "../../stores/voiceStore";
import type { WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const entry = (user_id: string, is_streaming: boolean) => ({
  user_id, channel_id: "c1", server_id: "s1", username: user_id, display_name: user_id, avatar_url: "",
  is_muted: false, is_deafened: false, is_streaming, is_server_muted: false, is_server_deafened: false,
});

const ctx = { sendVoiceJoin: vi.fn() } as unknown as WSHandlerContext;

function event(op: string, d: unknown): WSMessage {
  return { op, d, seq: 1 } as unknown as WSMessage;
}

beforeEach(() => {
  useVoiceStore.setState({
    currentVoiceChannelId: "c1",
    voiceStates: { c1: [entry("bob", true)] },
    watchingScreenShares: { bob: true },
  });
});

describe("watching a share, driven by presence", () => {
  it("should stop watching when the streamer stops sharing", async () => {
    await handleVoiceEvent(event("voice_state_update", { ...entry("bob", false), action: "update" }), ctx);

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBeUndefined();
  });

  it("should stop watching when the streamer leaves", async () => {
    await handleVoiceEvent(event("voice_state_update", { ...entry("bob", true), action: "leave" }), ctx);

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBeUndefined();
  });

  it("should keep watching through an update that still says sharing", async () => {
    await handleVoiceEvent(event("voice_state_update", { ...entry("bob", true), is_muted: true, action: "update" }), ctx);

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBe(true);
  });

  it("should stop watching a share a resync no longer shows", async () => {
    await handleVoiceEvent(event("voice_states_sync", { states: [entry("bob", false)] }), ctx);

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBeUndefined();
  });
});
