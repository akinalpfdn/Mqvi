import { create } from "zustand";
import { getGroupDM, type GroupDM } from "../api/groupDM";
import { hangupGroupCall, readGroupCall, sendGroupCall, type GroupCallState, type GroupCommand } from "../api/groupCalls";
import type { GroupTarget } from "../api/groupChat";
import i18n from "../i18n";
import type { P2PCall, P2PCallType } from "../types";
import { useAuthStore } from "./authStore";
import { useP2PCallStore } from "./p2pCallStore";
import { callClock } from "./shared/callClock";
import { letGoIfMoved, wasMovedAway } from "./callMove";
import { confirmCallEnd, trackCallEnd } from "./shared/p2pCallControl";
import { useToastStore } from "./toastStore";
import { useVoiceStore } from "./voiceStore";
import { isCapacitor } from "../utils/constants";

type View = { supported: boolean; pending: boolean; rooms: Record<string, GroupCallState> };
export const useGroupCalls = create<View>(() => ({ supported: false, pending: false, rooms: {} }));
const calls = () => useP2PCallStore.getState();
const fail = (key = "common:callFailed") => useToastStore.getState().addToast("error", i18n.t(key));

// A change is a hint. Coalesce reads per group, never let an older read undo
// an answer, a local hangup or a change of account.
let epoch = 0;
let socket = "";
const dirty = new Set<string>();
const watching = new Map<string, number>();
let reading = false;
const retries = new Map<string, { count: number; timer: ReturnType<typeof setTimeout> }>();
let ringTimer: ReturnType<typeof setTimeout> | undefined;
type Attempt = GroupTarget & { callId?: string; type?: P2PCallType };
let uncertain: Attempt | undefined;
let sending: Attempt | undefined;

// Only one reservation per user. A fresh end key identifies a new visit
// even when the group keeps the same call ID across multiple joins.
type Leaving = { id: string; key: string; exhausted?: boolean; timer?: ReturnType<typeof setTimeout> };
let leaving: Leaving | undefined;

function finishLeaving() {
  if (!leaving) return;
  clearTimeout(leaving.timer);
  confirmCallEnd(leaving.id);
  leaving = undefined;
}

function release(id: string, key: string) {
  if (leaving?.key === key && !leaving.exhausted) return;
  finishLeaving();
  const visit: Leaving = { id, key };
  leaving = visit;
  trackCallEnd(id);
  async function send(attempt: number) {
    const result = await hangupGroupCall(id, key).catch(() => null);
    if (leaving !== visit) return;
    if (result?.success) return finishLeaving();
    // The server may have processed a lost reply. Check before retrying.
    syncGroupCall("");
    if (attempt >= 6) {
      visit.exhausted = true;
      fail();
      return;
    }
    visit.timer = setTimeout(() => void send(attempt + 1), 1000 * 2 ** attempt);
  }
  void send(0);
}

export function readyGroupCalls(enabled: boolean, session = "") {
  ++epoch;
  if (sending) uncertain = sending;
  sending = undefined;
  for (const retry of retries.values()) clearTimeout(retry.timer);
  retries.clear();
  socket = enabled ? session : "";
  dirty.clear();
  clearTimeout(ringTimer);
  if (!socket) {
    finishLeaving();
    uncertain = undefined;
    if (calls().activeCall?.group) calls().cleanup();
    useGroupCalls.setState({ supported: false, pending: false, rooms: {} });
    return;
  }
  useGroupCalls.setState({ supported: true, pending: false });
  if (leaving?.exhausted) release(leaving.id, leaving.key);
  for (const id of watching.keys()) dirty.add(id);
  const current = calls().activeCall;
  if (current?.group) dirty.add(current.group.id);
  // A known owner has a short socket grace. Rebind before waiting on any
  // sidebar reads (including a read still outstanding on the old socket).
  if (current?.group && current.end_key && !leaving && !calls()._adoptCandidate && useAuthStore.getState().user?.id) {
    void request(current.group, { action: "resume", call_id: current.id }, current.call_type);
    return;
  }
  syncGroupCall("");
}

export function watchGroupCall(id: string) {
  watching.set(id, (watching.get(id) ?? 0) + 1);
  syncGroupCall(id);
  return () => {
    const count = (watching.get(id) ?? 1) - 1;
    if (count) watching.set(id, count);
    else {
      watching.delete(id);
      const rooms = { ...useGroupCalls.getState().rooms };
      delete rooms[id];
      useGroupCalls.setState({ rooms });
    }
  };
}

export function syncGroupCall(id: string) {
  if (!socket) return;
  dirty.add(id);
  void drain();
}

function later(id: string) {
  const pending = retries.get(id);
  const count = (pending?.count ?? 0) + 1;
  clearTimeout(pending?.timer);
  if (count > 4) { retries.delete(id); return; }
  retries.set(id, { count, timer: setTimeout(() => syncGroupCall(id), 750 * 2 ** count) });
}

async function drain() {
  if (reading || !socket || useGroupCalls.getState().pending) return;
  reading = true;
  try {
    while (dirty.size && !useGroupCalls.getState().pending) {
      const id = dirty.values().next().value ?? "";
      dirty.delete(id);
      const version = epoch;
      try {
        const response = await readGroupCall(id, AbortSignal.timeout(8000));
        if (version !== epoch || dirty.has(id)) continue;
        if (!response.success || !response.data) throw new Error("call state");
        await apply(id, response.data, version);
        if (version === epoch) {
          clearTimeout(retries.get(id)?.timer);
          retries.delete(id);
        }
      } catch {
        if (version === epoch) later(id);
      }
    }
  } finally {
    reading = false;
    if (dirty.size && !useGroupCalls.getState().pending) void drain();
  }
}

function remember(id: string, state: GroupCallState) {
  if (!watching.has(id)) return;
  const { active, call_id, membership_id, participants } = state;
  useGroupCalls.setState((s) => ({ rooms: { ...s.rooms, [id]: { active, call_id, membership_id, participants } } }));
}

function present(state: GroupCallState, group: GroupDM, me: string, previous?: P2PCall | null): P2PCall | null {
  const membership = group.members.find((m) => m.user_id === me);
  if (!membership || membership.id !== state.membership_id || group.id !== state.group_id ||
      !state.call_id || !state.caller_id || !state.call_type || !state.participants) return null;
  const participants = group.members.filter((m) => state.participants?.includes(m.user_id));
  const mine = state.caller_id === me;
  // Shared tab, ring and native controls use the conversation as their label.
  // Participant identities always come from the membership snapshot.
  return {
    id: state.call_id, group: { id: group.id, name: group.name, membership_id: membership.id,
      roomId: state.room_id, rejoinKey: state.rejoin_key ?? previous?.group?.rejoinKey, participants },
    caller_id: state.caller_id, receiver_id: mine ? "" : me,
    caller_username: group.name, caller_display_name: group.name, caller_avatar: group.avatar_url,
    receiver_username: group.name, receiver_display_name: group.name, receiver_avatar: group.avatar_url,
    call_type: previous?.status === "active" ? previous.call_type : state.call_type, status: state.ring_id || !state.active ? "ringing" : "active",
    created_at: previous?.created_at ?? new Date().toISOString(),
    move_seq: state.move_seq ?? previous?.move_seq,
    end_key: state.end_key ?? previous?.end_key, keep_alive_ms: state.keep_alive_ms ?? previous?.keep_alive_ms,
  };
}

async function apply(id: string, state: GroupCallState, version: number) {
  const me = useAuthStore.getState().user?.id;
  if (!me) return;
  const local = calls().activeCall;
  const groupId = state.group_id ?? id;
  remember(groupId, state);
  const same = local?.group && local.id === state.call_id && local.group.membership_id === state.membership_id;
  const owner = same && local.end_key && state.participants?.includes(me);
  const candidate = calls()._adoptCandidate;
  if (!id && leaving && (leaving.id !== state.call_id || !state.participants?.includes(me))) finishLeaving();
  if (!id && uncertain && (uncertain.id !== groupId || uncertain.membership_id !== state.membership_id ||
      (uncertain.callId && uncertain.callId !== state.call_id) || !state.participants?.includes(me))) {
    uncertain = undefined;
  }
  if (state.call_id && state.membership_id && state.participants?.includes(me) &&
      ((candidate?.callId === state.call_id && candidate.groupId === groupId) || (!id && (owner || uncertain)))) {
    const adopting = candidate?.callId === state.call_id;
    await request({ id: groupId, membership_id: state.membership_id }, {
      action: adopting ? "adopt" : "resume", call_id: state.call_id,
      previous_instance_id: adopting ? candidate.instanceId : undefined,
    }, adopting ? undefined : uncertain?.type);
    return;
  }
  if (local?.group && (id === local.group.id || !id) && !owner && !(same && state.ring_id)) {
    calls().handleCallEnd({ call_id: local.id });
  }
  if (!state.call_id || (!owner && !state.ring_id)) return;
  if (calls().activeCall && !same) return;
  const res = await getGroupDM(groupId, AbortSignal.timeout(8000));
  if (version !== epoch || dirty.has(id)) return;
  if (!res.data) {
    if (res.httpStatus !== 403 && res.httpStatus !== 404) throw new Error("group");
    if (same) calls().handleCallEnd({ call_id: state.call_id });
    return;
  }
  const call = present(state, res.data, me, same ? local : null);
  if (!call) return;
  if (state.ring_id) {
    if (!same) calls().handleCallInitiate(call);
    clearTimeout(ringTimer);
    ringTimer = setTimeout(() => syncGroupCall(groupId), 35_000);
  } else if (owner) publish(call);
}

function publish(call: P2PCall) {
  const current = calls();
  const previous = current.activeCall;
  if (previous && previous.id !== call.id) return;
  if (current._adoptCandidate?.callId === call.id) {
    current.handleCallAdopted(call);
    return;
  }
  const entering = call.status === "active" && previous?.status !== "active";
  useP2PCallStore.setState({
    activeCall: call, incomingCall: null, _acceptSentFor: null,
    ...(entering ? callClock(useP2PCallStore.setState, call.id) : {}),
  });
  if (entering) void calls().joinCallRoom();
  else if (previous?.group?.roomId && previous.group.roomId !== call.group?.roomId && !isCapacitor()) {
    const voice = useVoiceStore.getState();
    if (voice.voiceTarget?.kind !== "call" || voice.voiceTarget.callId !== call.id) return;
    voice.stopNativeCapture();
    useVoiceStore.setState({ voiceTarget: { ...voice.voiceTarget }, livekitToken: null, livekitUrl: null,
      isStreaming: false, pickedShareSourceId: null, watchingScreenShares: {} });
    void calls().refreshRoom();
  }
}

type Action = Omit<GroupCommand, "membership_id" | "socket_id">;

async function request(target: GroupTarget, command: Action, recoveredType?: P2PCallType) {
  const me = useAuthStore.getState().user?.id;
  if (!me || !socket || useGroupCalls.getState().pending) return;
  const version = ++epoch;
  const socket_id = socket;
  useGroupCalls.setState({ pending: true });
  const { id, membership_id } = target;
  const type = command.action === "join" ? command.call_type ?? "voice" : recoveredType ?? command.call_type;
  sending = command.action === "decline" ? undefined : { id, membership_id, callId: command.call_id, type };
  let granted: GroupCallState | undefined;
  let refused = false;
  function releaseStale(state?: GroupCallState) {
    if (socket && useAuthStore.getState().user?.id === me && state?.call_id && state.end_key &&
        uncertain?.id !== id && sending?.id !== id && !leaving && !calls().activeCall) {
      release(state.call_id, state.end_key);
    }
  }
  try {
    const res = await sendGroupCall(id, { ...command, membership_id, socket_id }, AbortSignal.timeout(10000));
    if (version !== epoch) return releaseStale(res.data);
    if (!res.success || !res.data) {
      if (res.httpStatus && res.httpStatus < 500 && res.httpStatus !== 429 && res.httpStatus !== 408) {
        refused = true;
        if (command.action === "adopt") await calls().abandonAdoption();
        uncertain = undefined;
        if (command.action === "resume" && await lostToAnotherDevice(command.call_id)) return;
        if (command.action === "resume" && calls().activeCall?.id === command.call_id) calls().cleanup();
      }
      throw new Error("command");
    }
    uncertain = undefined;
    if (command.action === "decline") return;
    granted = res.data;
    const group = await getGroupDM(id, AbortSignal.timeout(8000));
    if (version !== epoch) return releaseStale(granted);
    const call = group.data && present(granted, group.data, me,
      calls().activeCall?.id === granted.call_id ? calls().activeCall : null);
    if (!call?.end_key || !granted.participants?.includes(me)) throw new Error("membership");
    if (leaving?.key === call.end_key) {
      release(call.id, call.end_key);
      return fail();
    }
    finishLeaving();
    if (type) call.call_type = type;
    clearTimeout(retries.get("")?.timer);
    retries.delete("");
    remember(id, granted);
    publish(call);
  } catch {
    if (version !== epoch) return;
    if (!granted && sending && !refused) uncertain = sending;
    if (granted?.call_id && granted.end_key) {
      if (command.action === "resume" || command.action === "adopt" || command.action === "move") uncertain = sending;
      else release(granted.call_id, granted.end_key);
    }
    useP2PCallStore.setState({ _acceptSentFor: null });
    fail(command.action === "move" ? "dm:continueCallFailed" : undefined);
  } finally {
    if (version === epoch) {
      sending = undefined;
      useGroupCalls.setState({ pending: false });
      if (uncertain) later("");
      else syncGroupCall(id);
    }
  }
}

export function startGroupCall(target: GroupTarget, type: P2PCallType, existing?: string) {
  if (calls().activeCall || calls()._adoptCandidate || !socket) return fail();
  void request(target, existing ? { action: "join", call_id: existing, call_type: type } : { action: "start", call_type: type });
}

export async function redialGroup(peer: string, type: P2PCallType) {
  const [, id, membership_id, extra] = peer.split(":");
  if (!socket || !id || !membership_id || extra !== undefined) return fail();
  const version = epoch;
  const result = await readGroupCall(id, AbortSignal.timeout(8000)).catch(() => null);
  if (version !== epoch) return;
  if (!result?.success || !result.data || useVoiceStore.getState().currentVoiceChannelId ||
      (result.data.call_id && result.data.membership_id !== membership_id)) return fail();
  // The command checks the original membership even if the previous call is over.
  startGroupCall({ id, membership_id }, type, result.data.call_id);
}

export function answerGroup(call: P2PCall) {
  if (!call.group || calls()._acceptSentFor || useGroupCalls.getState().pending) return;
  useP2PCallStore.setState({ _acceptSentFor: call.id });
  void request(call.group, { action: "accept", call_id: call.id });
}

/** Brings the user's place in a running group call here from their other device, camera off. */
export function moveGroupCall(target: GroupTarget, callId: string): Promise<void> {
  return request(target, { action: "move", call_id: callId }, "voice");
}

/** The refused app's place may only have moved. True when the call was let go for that reason. */
async function lostToAnotherDevice(callId: string | undefined): Promise<boolean> {
  if (!callId) return false;
  if (wasMovedAway(callId)) return true;
  const call = calls().activeCall;
  return call?.id === callId && letGoIfMoved(call);
}

/** Another device holds the call: forget this app's place in it without giving the place up. */
export function dropMovedGroupCall() {
  ++epoch;
  sending = undefined;
  uncertain = undefined;
  clearTimeout(ringTimer);
  useGroupCalls.setState({ pending: false });
}

/** The user just left here; until the server says so the list would offer to continue on this device. */
function forgetMyPlace(groupId: string) {
  const me = useAuthStore.getState().user?.id;
  useGroupCalls.setState((s) => {
    const room = s.rooms[groupId];
    if (!room?.participants) return s;
    return { rooms: { ...s.rooms, [groupId]: { ...room, participants: room.participants.filter((id) => id !== me) } } };
  });
}

export function leaveGroupCall(call: P2PCall) {
  if (!call.group) return;
  forgetMyPlace(call.group.id);
  ++epoch;
  sending = undefined;
  clearTimeout(ringTimer);
  useGroupCalls.setState({ pending: false });
  uncertain = undefined;
  if (call.end_key) {
    release(call.id, call.end_key);
  } else {
    void request(call.group, { action: "decline", call_id: call.id });
  }
}
