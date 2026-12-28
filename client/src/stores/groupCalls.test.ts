import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getGroupDM } from "../api/groupDM";
import { hangupGroupCall, readGroupCall, sendGroupCall, type GroupCallState } from "../api/groupCalls";
import { useAuthStore } from "./authStore";
import { useP2PCallStore } from "./p2pCallStore";
import { useVoiceStore } from "./voiceStore";
import { useToastStore } from "./toastStore";
import { continueGroupCallHere, handleCallMoved, readyCallMove } from "./callMove";
import { readyGroupCalls, redialGroup, startGroupCall, syncGroupCall, useGroupCalls, watchGroupCall } from "./groupCalls";

vi.mock("../api/groupCalls", () => ({
  readGroupCall: vi.fn(), sendGroupCall: vi.fn(), hangupGroupCall: vi.fn(),
}));
vi.mock("../api/callMove", () => ({ readOwnCall: vi.fn(async () => ({ success: true, data: { call: null } })), moveCall: vi.fn() }));
vi.mock("../api/groupDM", async (load) => ({ ...await load<typeof import("../api/groupDM")>(), getGroupDM: vi.fn() }));

const target = { id: "team", membership_id: "m-me" };
const active: GroupCallState = {
  call_id: "group-call", group_id: "team", membership_id: "m-me", caller_id: "other",
  call_type: "video", active: true, room_id: "r1", participants: ["me", "other", "third"],
};
const grant = { ...active, end_key: "end", rejoin_key: "rejoin" };
const ring = { ...active, ring_id: "personal", room_id: undefined, participants: ["other", "third"] };
const group = {
  id: "team", name: "Team", description: "", owner_id: "other", revision: 1, avatar_url: null, created_at: "",
  members: ["me", "other", "third"].map((user_id) => ({ user_id, id: "m-" + user_id, display_name: null,
    username: user_id, avatar_url: null, is_admin: false, joined_at: "" })),
};
const calls = () => useP2PCallStore.getState();
const join = vi.fn(async () => {});
const refresh = vi.fn(async () => {});
const send = vi.fn();
const ok = <T>(data: T) => ({ success: true, data });
let state: GroupCallState;
let stop: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  state = { active: false };
  vi.mocked(readGroupCall).mockImplementation(async () => ok(state));
  vi.mocked(getGroupDM).mockResolvedValue(ok(group));
  vi.mocked(hangupGroupCall).mockResolvedValue(ok(null));
  vi.mocked(sendGroupCall).mockImplementation(async () => {
    state = active;
    return ok(grant);
  });
  useAuthStore.setState({ user: { id: "me" } as never });
  useP2PCallStore.setState({ _sendWS: send, joinCallRoom: join, refreshRoom: refresh });
  readyGroupCalls(true, "socket");
  stop = watchGroupCall(target.id);
});
afterEach(() => {
  stop();
  readyGroupCalls(false);
  readyCallMove(false);
  vi.useRealTimers();
  useVoiceStore.setState({ voiceTarget: null });
  useP2PCallStore.setState({ _adoptCandidate: null });
});

it.each(["timeout", "reconnect"])("preserves a voice join to a video room after %s", async (loss) => {
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(sendGroupCall).mockImplementationOnce(async () => {
    state = active;
    if (loss === "reconnect") readyGroupCalls(true, "replacement");
    throw new Error("response lost");
  });
  startGroupCall(target, "voice", active.call_id);
  await vi.advanceTimersByTimeAsync(2000);
  expect(join).toHaveBeenCalledOnce();
  expect(calls().activeCall?.call_type).toBe("voice");
});

it("retries a failed group hangup while the socket stays connected", async () => {
  vi.useFakeTimers();
  startGroupCall(target, "voice", active.call_id);
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(hangupGroupCall).mockResolvedValueOnce({ success: false, httpStatus: 429 });
  calls().endCall();
  expect(calls().activeCall).toBeNull();
  await vi.advanceTimersByTimeAsync(4000);
  expect(vi.mocked(hangupGroupCall).mock.calls).toEqual([["group-call", "end"], ["group-call", "end"]]);
  expect(join).toHaveBeenCalledOnce();
});

it("does not use an uncertain join to resume a replacement membership or call", async () => {
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(sendGroupCall).mockImplementationOnce(async () => {
    state = { ...active, membership_id: "new", call_id: "other-call" };
    throw new Error("response lost");
  });
  startGroupCall(target, "voice", active.call_id);
  await vi.advanceTimersByTimeAsync(3000);
  expect(sendGroupCall).toHaveBeenCalledOnce();
  expect(join).not.toHaveBeenCalled();
});

it("bounds failed hangups and retries on reconnect without resuming the call", async () => {
  vi.useFakeTimers();
  startGroupCall(target, "voice", active.call_id);
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(hangupGroupCall).mockResolvedValue({ success: false, httpStatus: 503 });
  calls().endCall();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(hangupGroupCall).toHaveBeenCalledTimes(7);
  vi.mocked(hangupGroupCall).mockResolvedValue(ok(null));
  readyGroupCalls(true, "replacement");
  await vi.advanceTimersByTimeAsync(0);
  expect(hangupGroupCall).toHaveBeenCalledTimes(8);
  expect(calls().activeCall).toBeNull();
  expect(join).toHaveBeenCalledOnce();
});

it("stops retrying when the server already released the participant", async () => {
  vi.useFakeTimers();
  startGroupCall(target, "voice", active.call_id);
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(hangupGroupCall).mockImplementationOnce(async () => {
    state = { active: false };
    throw new Error("ack lost");
  });
  vi.mocked(readGroupCall).mockClear();
  calls().endCall();
  await vi.advanceTimersByTimeAsync(5000);
  expect(readGroupCall).toHaveBeenCalledWith("", expect.anything());
  expect(hangupGroupCall).toHaveBeenCalledOnce();
});

it.each(["logout", "rejoin"])("retires pending hangups on %s", async (action) => {
  vi.useFakeTimers();
  startGroupCall(target, "voice", active.call_id);
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(hangupGroupCall).mockResolvedValueOnce({ success: false, httpStatus: 503 });
  calls().endCall();
  await vi.advanceTimersByTimeAsync(0);
  if (action === "logout") readyGroupCalls(false);
  else {
    vi.mocked(sendGroupCall).mockResolvedValueOnce(ok({ ...grant, end_key: "next" }));
    startGroupCall(target, "voice", active.call_id);
  }
  await vi.advanceTimersByTimeAsync(5000);
  expect(hangupGroupCall).toHaveBeenCalledOnce();
  if (action === "rejoin") expect(calls().activeCall?.end_key).toBe("next");
});

it("shows an ongoing call without ringing a muted member, joins with camera off and follows rotation", async () => {
  state = { ...ring, ring_id: undefined };
  syncGroupCall("team");
  await vi.waitFor(() => expect(useGroupCalls.getState().rooms.team?.call_id).toBe(active.call_id));
  expect(calls().incomingCall).toBeNull();
  startGroupCall(target, "voice", active.call_id);
  await vi.waitFor(() => expect(join).toHaveBeenCalledOnce());
  expect(calls().activeCall?.call_type).toBe("voice");
  expect(useGroupCalls.getState().rooms.team).not.toHaveProperty("end_key");
  useVoiceStore.setState({ voiceTarget: { kind: "call", callId: "group-call" }, isNativeCapturing: true });
  state = { ...active, participants: ["me", "third"], room_id: "r2" };
  syncGroupCall("team");
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(useVoiceStore.getState().isNativeCapturing).toBe(false); // the helper was in the old room
  expect(calls().activeCall?.group?.participants.map((m) => m.user_id)).toEqual(["me", "third"]);
  expect(calls().activeCall?.group?.rejoinKey).toBe("rejoin");
  expect(calls().activeCall?.call_type).toBe("voice");
  calls().endCall();
  expect(hangupGroupCall).toHaveBeenCalledWith("group-call", "end");
  expect(send).not.toHaveBeenCalled();
});

it("rings a member even if two others already answered and declines only this ring", async () => {
  state = ring;
  syncGroupCall("team");
  await vi.waitFor(() => expect(calls().incomingCall?.status).toBe("ringing"));
  vi.mocked(sendGroupCall).mockImplementationOnce(async () => ok(state = { active: false }));
  calls().declineCall("group-call");
  expect(sendGroupCall).toHaveBeenCalledWith("team", { action: "decline", membership_id: "m-me",
    socket_id: "socket", call_id: "group-call" }, expect.anything());
  await vi.waitFor(() => expect(useGroupCalls.getState().pending).toBe(false));
  expect(calls().activeCall).toBeNull();
  expect(join).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("waits for an answer before moving channel audio and resumes only the same owner", async () => {
  const started = { ...grant, active: false, caller_id: "me", room_id: undefined, participants: ["me"] };
  vi.mocked(sendGroupCall).mockImplementationOnce(async () => ok(state = started));
  startGroupCall(target, "video");
  await vi.waitFor(() => expect(calls().activeCall?.status).toBe("ringing"));
  expect(join).not.toHaveBeenCalled();
  state = { ...active, caller_id: "me" };
  syncGroupCall("team");
  await vi.waitFor(() => expect(join).toHaveBeenCalledOnce());
  readyGroupCalls(true, "new");
  await vi.waitFor(() => expect(sendGroupCall).toHaveBeenCalledWith("team",
    expect.objectContaining({ action: "resume", socket_id: "new" }), expect.anything()));
  expect(join).toHaveBeenCalledOnce();
});

it("will not answer or redial a different membership and disables controls for an old server", async () => {
  state = { ...ring, membership_id: "replaced" };
  await redialGroup("group:team:m-me", "voice");
  expect(calls().incomingCall).toBeNull();
  readyGroupCalls(false);
  startGroupCall(target, "voice");
  expect(useGroupCalls.getState().supported).toBe(false);
  expect(sendGroupCall).not.toHaveBeenCalled();
});

it("releases a late answer after the user hangs up", async () => {
  state = ring;
  syncGroupCall("team");
  await vi.waitFor(() => expect(calls().incomingCall).not.toBeNull());
  let resolve!: (result: ReturnType<typeof ok<GroupCallState>>) => void;
  vi.mocked(sendGroupCall).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  calls().acceptCall("group-call");
  state = { active: false };
  calls().endCall();
  resolve(ok(grant));
  await vi.waitFor(() => expect(hangupGroupCall).toHaveBeenCalledWith("group-call", "end"));
  expect(join).not.toHaveBeenCalled();
});

it("adopts the native group room without joining it twice or switching on the camera", async () => {
  state = active;
  useP2PCallStore.getState().holdAdoptableCall({
    callId: "group-call", groupId: "team", instanceId: "native", isCaller: false,
    state: "connected", micEnabled: false, deafened: false, videoEnabled: false,
    facing: "front", remoteVideo: true, volume: 100, inCallKit: true,
  });
  calls().resumeCallAfterReconnect();
  await vi.waitFor(() => expect(calls()._adopted?.instanceId).toBe("native"));
  expect(sendGroupCall).toHaveBeenCalledWith("team", expect.objectContaining({
    action: "adopt", previous_instance_id: "native", call_id: "group-call", membership_id: "m-me",
  }), expect.anything());
  expect(send).not.toHaveBeenCalled();
  expect(join).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
  expect(calls().isVideoOn).toBe(false);
  expect(calls().isMuted).toBe(true);
  useP2PCallStore.setState({ _adopted: null });
});

it("bounds resume retries when the grant succeeds but membership reads keep failing", async () => {
  startGroupCall(target, "voice");
  await vi.waitFor(() => expect(join).toHaveBeenCalledOnce());
  vi.useFakeTimers();
  try {
    stop();
    vi.mocked(getGroupDM).mockRejectedValue(new Error("offline"));
    vi.mocked(sendGroupCall).mockClear();
    readyGroupCalls(true, "reconnected");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendGroupCall).toHaveBeenCalledTimes(5);
    expect(join).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("resumes the owner immediately even if a previous roster read is still blocked", async () => {
  startGroupCall(target, "voice");
  await vi.waitFor(() => expect(calls().activeCall?.end_key).toBe("end"));
  let unblock = () => {};
  vi.mocked(readGroupCall).mockImplementationOnce(() => new Promise((resolve) => {
    unblock = () => resolve(ok(state));
  }));
  syncGroupCall("team");
  readyGroupCalls(true, "fresh");
  try {
    expect(sendGroupCall).toHaveBeenCalledWith("team", expect.objectContaining({
      action: "resume", membership_id: "m-me", socket_id: "fresh", call_id: "group-call",
    }), expect.anything());
  } finally {
    unblock();
  }
  await vi.waitFor(() => expect(useGroupCalls.getState().pending).toBe(false));
  expect(join).toHaveBeenCalledOnce();
});

it("brings a group call here from the user's other device with the camera off", async () => {
  readyCallMove(true, "socket");
  state = active;
  syncGroupCall(target.id);
  await vi.waitFor(() => expect(useGroupCalls.getState().rooms.team?.call_id).toBe("group-call"));
  vi.mocked(sendGroupCall).mockResolvedValueOnce(ok({ ...grant, move_seq: 1 }));

  await continueGroupCallHere(target, "group-call");

  expect(sendGroupCall).toHaveBeenCalledWith("team",
    expect.objectContaining({ action: "move", call_id: "group-call", socket_id: "socket" }), expect.anything());
  expect(calls().activeCall).toMatchObject({ id: "group-call", status: "active", call_type: "voice", move_seq: 1 });
  expect(join).toHaveBeenCalled();
});

it("asks where the group call is instead of hanging up when the answer to a move is lost", async () => {
  vi.useFakeTimers();
  readyCallMove(true, "socket");
  await vi.advanceTimersByTimeAsync(0);
  state = active;
  vi.mocked(sendGroupCall).mockRejectedValueOnce(new Error("timeout"));
  const done = continueGroupCallHere(target, "group-call");
  await vi.advanceTimersByTimeAsync(3_000);
  await done;
  expect(vi.mocked(sendGroupCall).mock.calls.map(([, c]) => c.action)).toEqual(["move", "resume"]);
  expect(calls().activeCall?.id).toBe("group-call");
  expect(hangupGroupCall).not.toHaveBeenCalled();
});

it("keeps a group call that got here when the group itself cannot be read", async () => {
  vi.useFakeTimers();
  readyCallMove(true, "socket");
  await vi.advanceTimersByTimeAsync(0);
  vi.mocked(getGroupDM).mockRejectedValueOnce(new Error("offline"));
  const done = continueGroupCallHere(target, "group-call");
  await vi.advanceTimersByTimeAsync(3_000);
  await done;
  expect(hangupGroupCall).not.toHaveBeenCalled();
  expect(calls().activeCall?.id).toBe("group-call");
});

it.each(["notice", "resume"])("lets a group call go without hanging up on %s", async (how) => {
  readyCallMove(true, "socket");
  const toast = vi.spyOn(useToastStore.getState(), "addToast");
  startGroupCall(target, "voice", "group-call");
  await vi.waitFor(() => expect(calls().activeCall?.status).toBe("active"));
  if (how === "notice") handleCallMoved({ call_id: "group-call", move_seq: 1 });
  else {
    vi.mocked(sendGroupCall).mockResolvedValueOnce({ success: false, httpStatus: 403 });
    readyGroupCalls(true, "socket-2");
  }
  await vi.waitFor(() => expect(calls().activeCall).toBeNull());
  await vi.waitFor(() => expect(useGroupCalls.getState().pending).toBe(false));
  expect(hangupGroupCall).not.toHaveBeenCalled();
  expect(toast.mock.calls.map(([kind]) => kind)).toEqual(["info"]);
  expect(useGroupCalls.getState().rooms.team?.participants).toContain("me");
  toast.mockRestore();
});

it("does not offer to continue a group call the user has just left", async () => {
  startGroupCall(target, "voice", "group-call");
  await vi.waitFor(() => expect(useGroupCalls.getState().rooms.team?.participants).toContain("me"));
  const seen: (string[] | undefined)[] = [];
  const stopWatching = useGroupCalls.subscribe((s) => seen.push(s.rooms.team?.participants));
  state = { ...active, participants: ["other", "third"] };
  calls().endCall();
  await vi.waitFor(() => expect(hangupGroupCall).toHaveBeenCalled());
  stopWatching();
  expect(seen.some((p) => p?.includes("me"))).toBe(false);
});
