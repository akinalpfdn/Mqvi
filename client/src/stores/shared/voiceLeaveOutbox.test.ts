/**
 * A leave the app decided reaches the server even when the websocket it went into was half-open:
 * before, the user stayed in the channel for everyone else until the orphan sweep, or for good.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({ leaveVoiceSession: vi.fn() }));
vi.mock("../../api/voice", () => ({ leaveVoiceSession: h.leaveVoiceSession }));
vi.mock("../../utils/deviceId", () => ({ INSTANCE_ID: "app-1" }));
vi.mock("../../utils/randomId", () => ({ randomId: () => "leave-1" }));

import { announceVoiceLeave, replayVoiceLeave, forgetVoiceLeave, pendingVoiceLeave } from "./voiceLeaveOutbox";
import { useVoiceStore } from "../voiceStore";

const wsSend = vi.fn();
const noAnswer = { success: false, error: "offline", httpStatus: 0 };

beforeEach(() => {
  forgetVoiceLeave();
  wsSend.mockReset();
  h.leaveVoiceSession.mockReset().mockResolvedValue({ success: true, data: { left: true }, httpStatus: 200 });
  useVoiceStore.setState({ _wsSend: wsSend, serverVoiceOwnership: true, voiceJoinId: "j1" });
});

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

function leavesOverHttp() {
  return h.leaveVoiceSession.mock.calls;
}

describe("a leave the app decided", () => {
  // The call's join id: a late leave never ends the next call in the same channel.
  it("should go over the websocket and over HTTP, naming the call and this app", async () => {
    announceVoiceLeave("vc", "hang_up");
    await settle();

    expect(wsSend).toHaveBeenCalledWith("voice_leave", { channel_id: "vc", leave_id: "leave-1", reason: "hang_up", join_id: "j1" });
    expect(leavesOverHttp()).toEqual([["vc", "app-1", "leave-1", "j1", "hang_up"]]);
    expect(pendingVoiceLeave()).toBeNull();
  });

  it("should be kept and sent again when the server gave no answer", async () => {
    h.leaveVoiceSession.mockResolvedValueOnce(noAnswer);
    announceVoiceLeave("vc", "hang_up");
    await settle();
    expect(pendingVoiceLeave()).toBe("vc");

    replayVoiceLeave();
    await settle();

    // The same leave, so the server acts on it once whichever copy lands first.
    expect(leavesOverHttp()).toEqual([["vc", "app-1", "leave-1", "j1", "hang_up"], ["vc", "app-1", "leave-1", "j1", "hang_up"]]);
    expect(wsSend).toHaveBeenLastCalledWith("voice_leave", { channel_id: "vc", leave_id: "leave-1", reason: "hang_up", join_id: "j1" });
    expect(pendingVoiceLeave()).toBeNull();
  });

  it("should be sent again when the network comes back", async () => {
    h.leaveVoiceSession.mockResolvedValueOnce(noAnswer);
    announceVoiceLeave("vc", "hang_up");
    await settle();

    window.dispatchEvent(new Event("online"));
    await settle();

    expect(leavesOverHttp()).toHaveLength(2);
  });

  it("should be dropped when the server refuses it for good", async () => {
    h.leaveVoiceSession.mockResolvedValueOnce({ success: false, error: "bad request", httpStatus: 400 });
    announceVoiceLeave("vc", "hang_up");
    await settle();

    expect(pendingVoiceLeave()).toBeNull();
  });

  // Leave X lost, then a join: a replay must not end the call made since.
  it("should never be replayed after a new join", async () => {
    h.leaveVoiceSession.mockResolvedValueOnce(noAnswer);
    announceVoiceLeave("vc", "hang_up");
    await settle();

    forgetVoiceLeave();
    replayVoiceLeave();
    await settle();

    expect(leavesOverHttp()).toHaveLength(1);
  });

  it("should go over the websocket only to a server that does not bind calls to apps", async () => {
    useVoiceStore.setState({ serverVoiceOwnership: false });

    announceVoiceLeave("vc", "hang_up");
    await settle();

    expect(wsSend).toHaveBeenCalledWith("voice_leave", { channel_id: "vc", leave_id: "leave-1", reason: "hang_up", join_id: "j1" });
    expect(leavesOverHttp()).toHaveLength(0);
    expect(pendingVoiceLeave()).toBeNull();
  });
});
