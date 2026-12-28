/** A running 1:1 call carried between a user's devices, seen from the one it comes to and the one it leaves. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  read: vi.fn(), move: vi.fn(), token: vi.fn(), group: vi.fn(), mic: vi.fn(), toast: vi.fn(), ws: vi.fn(), system: vi.fn(),
  discard: vi.fn(async () => {}),
}));
vi.mock("../api/callMove", () => ({ readOwnCall: h.read, moveCall: h.move }));
vi.mock("../api/groupCalls", () => ({ readGroupCall: h.group, sendGroupCall: vi.fn(), hangupGroupCall: vi.fn(async () => ({ success: true })) }));
vi.mock("../api/voice", () => ({ getCallToken: h.token }));
vi.mock("../utils/devicePermissions", () => ({ canUseMicForCall: h.mic, ensureMicPermission: async () => true }));
vi.mock("../native/callNotifications", async (load) => ({
  ...await load<typeof import("../native/callNotifications")>(), dismissIncomingCallUI: h.system,
}));
vi.mock("../utils/nativePlugins", async (load) => ({
  ...await load<typeof import("../utils/nativePlugins")>(), NativeVoice: { discardOrphanedCall: h.discard },
}));
vi.mock("../i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("./toastStore", () => ({ useToastStore: { getState: () => ({ addToast: h.toast }) } }));

import { continueCallHere, handleCallMoved, handleMovedNatively, readyCallMove, useCallMove } from "./callMove";
import { useAuthStore } from "./authStore";
import { useP2PCallStore } from "./p2pCallStore";
import { useVoiceStore } from "./voiceStore";
import { INSTANCE_ID } from "../utils/deviceId";
import type { AdoptableCall } from "../native/callRoom";
import type { P2PCall, User } from "../types";

const running: P2PCall = {
  id: "dm", status: "active", call_type: "video", created_at: "", accepted_at: "2026-12-28T10:00:00Z",
  caller_id: "me", caller_username: "me", caller_display_name: null, caller_avatar: null,
  receiver_id: "peer", receiver_username: "peer", receiver_display_name: null, receiver_avatar: null,
};
const mine = { ...running, end_key: "new-key", keep_alive_ms: "15000", move_seq: 1 };
const ok = (data: unknown) => ({ success: true, data });
const refused = (httpStatus: number) => ({ success: false, httpStatus });
const calls = useP2PCallStore.getState;
const toasts = () => h.toast.mock.calls.map((c) => c[1]);
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const ended = () => h.ws.mock.calls.filter(([op]) => op === "p2p_call_end");

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-28T10:05:00Z") });
  vi.clearAllMocks();
  h.read.mockResolvedValue(ok({ call: running }));
  h.move.mockResolvedValue(ok(mine));
  h.token.mockResolvedValue(ok({ url: "wss://test.invalid", token: "t", e2ee_enabled: false }));
  h.mic.mockResolvedValue(true);
  useAuthStore.setState({ user: { id: "me" } as User });
  useP2PCallStore.setState({ activeCall: null, incomingCall: null, _adoptCandidate: null, _sendWS: h.ws, _endedHere: {}, _sessionId: "s1" });
  readyCallMove(true, "s1");
  await flush();
});

afterEach(() => {
  calls().cleanup();
  readyCallMove(false);
  vi.useRealTimers();
});

describe("a phone whose native side left the call while the page slept", () => {
  const group = { ...running, end_key: "k", group: { id: "team", membership_id: "m", name: "Team", participants: [] } } as unknown as P2PCall;

  it("should let the call go, offer it again and not hang it up", async () => {
    useP2PCallStore.setState({ activeCall: { ...running, end_key: "k" } });
    await handleMovedNatively("dm");
    await flush();
    expect(calls().activeCall).toBeNull();
    expect(ended()).toEqual([]);
    expect(calls()._endedHere).toEqual({});
    expect(useCallMove.getState().own?.id).toBe("dm");
    expect(toasts()).toEqual(["voice:voiceMovedToAnotherDevice"]);
    expect(h.system).toHaveBeenCalledWith("dm", "answeredElsewhere");
  });

  it.each(["notice", "native"])("should still offer a call that moved before the page took it over (%s)", async (told) => {
    useP2PCallStore.setState({ _adoptCandidate: { callId: "dm", instanceId: "native" } as AdoptableCall });
    if (told === "notice") handleCallMoved({ call_id: "dm", move_seq: 1 });
    else await handleMovedNatively("dm");
    await flush();
    expect(h.discard).toHaveBeenCalledWith({ callId: "dm", instanceId: "native" });
    expect(calls()._adoptCandidate).toBeNull();
    expect(useCallMove.getState().own?.id).toBe("dm");
  });

  it("should leave another call alone", async () => {
    useP2PCallStore.setState({ activeCall: { ...running, id: "next", end_key: "k" } });
    await handleMovedNatively("dm");
    expect(calls().activeCall?.id).toBe("next");
    calls().cleanup();
  });

  it("should ask first in a group, where the refusal can also mean it is over", async () => {
    useP2PCallStore.setState({ activeCall: group });
    h.group.mockResolvedValue(ok({ call_id: "dm", participants: ["me", "peer"] }));
    await handleMovedNatively("dm");
    expect(toasts()).toEqual(["voice:voiceMovedToAnotherDevice"]);

    h.toast.mockClear();
    useP2PCallStore.setState({ activeCall: group });
    h.group.mockResolvedValue(ok({ active: false }));
    await handleMovedNatively("dm");
    await flush();
    expect(calls().activeCall).toBeNull();
    expect(toasts()).not.toContain("voice:voiceMovedToAnotherDevice");
  });
});

describe("the device the call comes to", () => {
  it("should learn of the call on connect and carry it on, camera off, time running", async () => {
    expect(useCallMove.getState().own?.id).toBe("dm");

    await continueCallHere(running);
    await flush();

    expect(h.move).toHaveBeenCalledWith("dm", "s1", expect.anything());
    expect(calls().activeCall).toMatchObject({ id: "dm", status: "active", end_key: "new-key", move_seq: 1 });
    expect(calls().callDuration).toBe(300);
    expect(calls().isVideoOn).toBe(false);
    expect(useVoiceStore.getState()).toMatchObject({ voiceTarget: { kind: "call", callId: "dm" }, livekitToken: "t" });
    expect(ended()).toEqual([]);
  });

  it("should do nothing with a server that cannot move calls", async () => {
    readyCallMove(false);
    h.read.mockClear();
    readyCallMove(false, "s2");
    await flush();
    await continueCallHere(running);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.move).not.toHaveBeenCalled();
    expect(useCallMove.getState().own).toBeNull();
  });

  it("should leave the call where it is when the microphone is refused", async () => {
    h.mic.mockResolvedValue(false);
    await continueCallHere(running);
    expect(h.move).not.toHaveBeenCalled();
    expect(calls().activeCall).toBeNull();
    expect(toasts()).toEqual(["dm:continueCallNeedsMic"]);
    expect(useCallMove.getState().pending).toBe(false);
  });

  it("should ask once for a double press", async () => {
    await Promise.all([continueCallHere(running), continueCallHere(running)]);
    expect(h.move).toHaveBeenCalledTimes(1);
  });

  it.each([403, 404, 409])("should say so and hang nothing up when refused with %i", async (status) => {
    h.move.mockResolvedValue(refused(status));
    h.read.mockResolvedValue(ok({ call: null }));
    await continueCallHere(running);
    await flush();
    expect(h.move).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual(["dm:continueCallFailed"]);
    expect(ended()).toEqual([]);
    expect(useCallMove.getState()).toMatchObject({ own: null, pending: false });
  });

  it("should ask again when the answer is lost", async () => {
    h.move.mockRejectedValueOnce(new Error("timeout"));
    const done = continueCallHere(running);
    await flush(3_000);
    await done;
    expect(calls().activeCall?.end_key).toBe("new-key");
  });

  it("should name the new socket when the old one died, and rebind a call bound to the dead one", async () => {
    h.move.mockImplementationOnce(async () => {
      readyCallMove(true, "s2");
      return refused(403);
    }).mockImplementationOnce(async (_id: string, socket: string) => {
      expect(socket).toBe("s2");
      readyCallMove(true, "s3");
      return ok(mine);
    });
    const done = continueCallHere(running);
    await flush(10);
    await done;
    expect(calls().activeCall?.id).toBe("dm");
    expect(h.ws).toHaveBeenCalledWith("p2p_call_resume", { call_id: "dm" });
  });

  it("should free the other side when it never learns whether the call got here", async () => {
    h.move.mockRejectedValue(new Error("offline"));
    const done = continueCallHere(running);
    await flush(120_000);
    await done;
    expect(ended()).toEqual([["p2p_call_end", { call_id: "dm" }]]);
    expect(calls().activeCall).toBeNull();
    expect(useCallMove.getState().pending).toBe(false);
  });

  it("should stop asking when the call ends meanwhile", async () => {
    h.move.mockRejectedValue(new Error("offline"));
    const done = continueCallHere(running);
    await flush(100);
    calls().handleCallEnd({ call_id: "dm" });
    await flush(60_000);
    await done;
    expect(h.move).toHaveBeenCalledTimes(1);
    expect(ended()).toEqual([]);
  });

  it("should not take the call back from a third device", async () => {
    // The answer to this device's own move is behind the notice that a third one took the call.
    h.move.mockImplementationOnce(async () => {
      handleCallMoved({ call_id: "dm", move_seq: 2 });
      return ok(mine);
    });
    await continueCallHere(running);
    expect(calls().activeCall).toBeNull();

    // The same with the answer lost.
    h.move.mockClear();
    h.move.mockImplementationOnce(async () => {
      handleCallMoved({ call_id: "dm", move_seq: 4 });
      throw new Error("timeout");
    });
    const done = continueCallHere(running);
    await flush(60_000);
    await done;
    expect(h.move).toHaveBeenCalledTimes(1);
    expect(calls().activeCall).toBeNull();
  });

  it("should not carry a call into another account", async () => {
    h.move.mockImplementationOnce(async () => {
      readyCallMove(false);
      useAuthStore.setState({ user: { id: "someone" } as User });
      return ok(mine);
    });
    await continueCallHere(running);
    expect(calls().activeCall).toBeNull();
  });
});

describe("where the call is", () => {
  it("should be read when another device answers", async () => {
    calls().handleCallEnd({ call_id: "dm" });
    expect(useCallMove.getState().own).toBeNull();
    calls().handleCallAccept({ call_id: "dm" });
    await flush();
    expect(useCallMove.getState().own?.id).toBe("dm");
  });

  it("should not be brought back by a read that was under way when it ended", async () => {
    let answer: (value: unknown) => void = () => {};
    h.read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    calls().handleCallAccept({ call_id: "dm" });
    calls().handleCallEnd({ call_id: "dm" });
    answer(ok({ call: running }));
    await flush();
    expect(useCallMove.getState().own).toBeNull();
  });

  it("should not be offered again right after hanging up here", async () => {
    useP2PCallStore.setState({ activeCall: mine });
    calls().endCall();
    readyCallMove(true, "s2"); // reconnects before the server heard the hang-up
    await flush();
    expect(useCallMove.getState().own).toBeNull();
  });

  it("should be read again after a failed read", async () => {
    h.read.mockResolvedValueOnce(refused(503));
    readyCallMove(true, "s2");
    useCallMove.setState({ own: null });
    await flush(2_000);
    expect(useCallMove.getState().own?.id).toBe("dm");
  });
});

describe("the device the call leaves", () => {
  beforeEach(async () => {
    useP2PCallStore.setState({ activeCall: { ...running, end_key: "old-key" } });
    await calls().joinCallRoom();
    h.ws.mockClear();
  });

  it("should let go quietly and offer the way back", async () => {
    handleCallMoved({ call_id: "dm", move_seq: 1 });
    await flush();
    expect(calls().activeCall).toBeNull();
    expect(useVoiceStore.getState().voiceTarget).toBeNull();
    expect(h.ws).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["voice:voiceMovedToAnotherDevice"]);
    expect(useCallMove.getState().own?.id).toBe("dm");
  });

  it("should keep a call it got back after the move it hears of", async () => {
    useP2PCallStore.setState({ activeCall: { ...mine, move_seq: 2 } });
    handleCallMoved({ call_id: "dm", move_seq: 1 });
    handleCallMoved({ call_id: "dm", move_seq: 2 });
    expect(calls().activeCall?.id).toBe("dm");
    handleCallMoved({ call_id: "dm", move_seq: 3 });
    expect(calls().activeCall).toBeNull();
  });

  it("should ignore a notice about another call or one still ringing", async () => {
    handleCallMoved({ call_id: "other", move_seq: 1 });
    expect(calls().activeCall?.id).toBe("dm");
    useP2PCallStore.setState({ activeCall: { ...running, status: "ringing" } });
    handleCallMoved({ call_id: "dm", move_seq: 1 });
    expect(calls().activeCall?.id).toBe("dm");
    expect(toasts()).toEqual([]);
  });

  it("should let go without an error when the room drops before the notice", async () => {
    useVoiceStore.setState({ livekitToken: null });
    h.token.mockResolvedValue(refused(403));
    await calls().refreshRoom();
    await flush();
    expect(calls().activeCall).toBeNull();
    expect(h.ws).not.toHaveBeenCalled();
    handleCallMoved({ call_id: "dm", move_seq: 1 }); // the notice, late
    expect(toasts()).toEqual(["voice:voiceMovedToAnotherDevice"]);
  });

  it.each([true, false])("should tell a moved group call from one it was removed from (moved: %s)", async (moved) => {
    const group = { id: "team", name: "Team", membership_id: "m", participants: [] };
    useP2PCallStore.setState({ activeCall: { ...running, end_key: "old-key", group } });
    useVoiceStore.setState({ livekitToken: null });
    h.token.mockResolvedValue(refused(403));
    h.group.mockResolvedValue(ok({ active: true, call_id: "dm", participants: moved ? ["me", "peer"] : ["peer"] }));
    await calls().refreshRoom();
    await flush();
    expect(calls().activeCall).toBeNull();
    expect(toasts()).toContain(moved ? "voice:voiceMovedToAnotherDevice" : "voice:livekitConnectionError");
    expect(toasts()).toHaveLength(1);
  });

  it("should still fail as before when the refused call is over", async () => {
    useVoiceStore.setState({ livekitToken: null });
    h.token.mockResolvedValue(refused(403));
    h.read.mockResolvedValue(ok({ call: null }));
    await calls().refreshRoom();
    await flush();
    expect(calls().activeCall).toBeNull();
    expect(toasts()).toEqual(["voice:livekitConnectionError"]);
  });

  it("should hang up, not let go, when its own room cannot be reached", async () => {
    // The server answers, but not with a refusal: this app still holds the call.
    useVoiceStore.setState({ livekitToken: null });
    h.token.mockResolvedValue(ok({ url: "", token: "", e2ee_enabled: false }));
    await calls().refreshRoom();
    await flush();
    expect(ended()).toEqual([["p2p_call_end", { call_id: "dm" }]]);
    expect(toasts()).toEqual(["voice:livekitConnectionError"]);
  });

  it("should not read a sibling's accept as its own", () => {
    calls().handleCallAccept({ call_id: "dm", accepted_by_instance: INSTANCE_ID });
    expect(calls().activeCall?.id).toBe("dm");
  });
});
