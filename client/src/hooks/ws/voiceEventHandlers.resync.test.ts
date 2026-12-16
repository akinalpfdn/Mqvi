/**
 * After a reconnect the server sends the full voice picture. A client still in a call re-asserts it
 * when the server has lost it, and otherwise leaves the call alone: a resync must never end a call
 * that is still running (the April 2026 regression came through the same re-register).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
const api = vi.hoisted(() => ({ getVoiceSelf: vi.fn() }));
vi.mock("../../api/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/voice")>()),
  getVoiceSelf: api.getVoiceSelf,
}));
vi.mock("../../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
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
  useRoomCameraStore.setState({ publishingIn: null });
  leaveVoiceChannel.mockReset();
  teardown.mockReset();
  // Fixture: the handler reads only the id.
  useAuthStore.setState({ user: { id: ME } as unknown as User });
  useVoiceStore.setState({
    currentVoiceChannelId: "c1",
    voiceTarget: { kind: "channel", channelId: "c1", serverId: "s1" },
    _wsSend: vi.fn(),
    currentVoiceServerId: "s1",
    livekitToken: "live",
    voiceStates: {},
    wasReplaced: false,
    voiceJoinId: "j1",
    voiceJoinAcked: true,
    serverVoiceOwnership: false,
    leaveVoiceChannel,
    _teardownSession: teardown,
  });
  api.getVoiceSelf.mockReset();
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
  it("repairs a missed camera toggle without rejoining or repeating a matching update", async () => {
    useRoomCameraStore.setState({ publishingIn: "c1" });
    await resync([entry(ME, "c1")]);
    const send = useVoiceStore.getState()._wsSend;
    expect(send).toHaveBeenCalledWith("voice_state_update_request", {
      channel_id: "c1", join_id: "j1", is_camera_on: true,
    });
    const synced = { ...entry(ME, "c1"), is_camera_on: true };
    await resync([synced]);
    expect(send).toHaveBeenCalledOnce();
    expect(sendVoiceJoin).not.toHaveBeenCalled();
  });

  it("should re-assert the call when the server has lost it, and keep it", async () => {
    await resync([entry("someone", "c1")]);

    expect(sendVoiceJoin.mock.calls).toEqual([["c1", "reassert"]]);
    stillInTheCall();
  });

  it("should leave the call alone when the server agrees", async () => {
    await resync([entry(ME, "c1"), entry("someone", "c1")]);

    expect(sendVoiceJoin).not.toHaveBeenCalled();
    stillInTheCall();
  });
});

// VOWN: while the socket was down the server may have moved or removed the call — or the app's own
// join may have died with the socket. Only the server can tell these apart (by the call's join id):
// deciding here from /voice/self pulled a user whose switch was lost back to the old channel.
describe("a resync that does not show this app in its call", () => {
  beforeEach(() => {
    useVoiceStore.setState({ serverVoiceOwnership: true });
  });

  it.each([
    ["the server has the user elsewhere", [entry(ME, "elsewhere")]],
    ["the server has no call for the user", []],
  ])("should re-assert the call and leave the answer to the server when %s", async (_name, states) => {
    await resync(states);

    expect(sendVoiceJoin.mock.calls).toEqual([["c1", "reassert"]]);
    expect(api.getVoiceSelf).not.toHaveBeenCalled();
    stillInTheCall();
  });
});

describe("the server's acknowledgement of a join", () => {
  it("should mark this call's join applied, and nothing for another join", async () => {
    useVoiceStore.setState({ voiceJoinId: "j1", voiceJoinAcked: false });

    await handleVoiceEvent({ op: "voice_joined", d: { channel_id: "c1", join_id: "old" }, seq: 1 } as unknown as WSMessage, { sendVoiceJoin } as unknown as WSHandlerContext);
    expect(useVoiceStore.getState().voiceJoinAcked).toBe(false);

    await handleVoiceEvent({ op: "voice_joined", d: { channel_id: "c1", join_id: "j1" }, seq: 2 } as unknown as WSMessage, { sendVoiceJoin } as unknown as WSHandlerContext);
    expect(useVoiceStore.getState().voiceJoinAcked).toBe(true);
  });
});

