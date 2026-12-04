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

// VOWN: while the socket was down the server may have moved or removed the call. Re-asserting the old
// channel undid an admin's move or kick; against a server that says whose a call is, the app asks.
describe("a resync that does not show this app in its call", () => {
  const joinVoiceChannel = vi.fn();

  beforeEach(() => {
    joinVoiceChannel.mockReset().mockResolvedValue({ token: "t", url: "wss://lk", channel_id: "target" });
    useVoiceStore.setState({ serverVoiceOwnership: true, joinVoiceChannel });
  });

  function serverSays(answer: object) {
    api.getVoiceSelf.mockResolvedValue({ success: true, data: answer });
  }

  it("should end the call an admin ended while the socket was down", async () => {
    serverSays({ owner: "none", ended: "removed" });

    await resync([entry("someone", "c1")]);

    await vi.waitFor(() => expect(teardown).toHaveBeenCalledTimes(1));
    expect(sendVoiceJoin).not.toHaveBeenCalled();
  });

  it("should follow a move made while the socket was down", async () => {
    serverSays({ owner: "this", channel_id: "target", server_id: "s1" });

    await resync([entry(ME, "target")]);

    await vi.waitFor(() => expect(sendVoiceJoin).toHaveBeenCalledWith("target", "join"));
    expect(sendVoiceJoin).not.toHaveBeenCalledWith("c1", "reassert");
  });

  it("should re-assert a call the server reaped", async () => {
    serverSays({ owner: "none", ended: "reaped" });

    await resync([entry("someone", "c1")]);

    await vi.waitFor(() => expect(sendVoiceJoin).toHaveBeenCalledWith("c1", "reassert"));
  });

  it("should let go of a call another device took over", async () => {
    serverSays({ owner: "other", channel_id: "c1" });

    await resync([entry(ME, "c1")].map((e) => ({ ...e, channel_id: "elsewhere" })));

    await vi.waitFor(() => expect(teardown).toHaveBeenCalledWith({ wasReplaced: true }));
    expect(sendVoiceJoin).not.toHaveBeenCalled();
  });

  // A server restart forgets every call; the question can also overtake the app's own re-register.
  it("should re-assert a call the server cannot say ended", async () => {
    serverSays({ owner: "none" });

    await resync([]);

    await vi.waitFor(() => expect(sendVoiceJoin).toHaveBeenCalledWith("c1", "reassert"));
    expect(teardown).not.toHaveBeenCalled();
  });

  it("should end a call the user left from another app meanwhile", async () => {
    serverSays({ owner: "none", ended: "left" });

    await resync([]);

    await vi.waitFor(() => expect(teardown).toHaveBeenCalledTimes(1));
    expect(sendVoiceJoin).not.toHaveBeenCalled();
  });

  it("should re-assert as before when the server gives no answer", async () => {
    api.getVoiceSelf.mockResolvedValue({ success: false, error: "offline" });

    await resync([entry("someone", "c1")]);

    await vi.waitFor(() => expect(sendVoiceJoin).toHaveBeenCalledWith("c1", "reassert"));
  });
});
