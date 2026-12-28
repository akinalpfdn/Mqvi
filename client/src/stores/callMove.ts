/**
 * Carrying a running DM or group call from one of the user's devices to another. The new device asks
 * the server for the call and joins the room; the server tells the old one, which lets go without
 * hanging up. A group call goes through groupCalls, which owns the group's call state.
 */

import { create } from "zustand";
import { isTransientStatus } from "../api/client";
import { moveCall, readOwnCall } from "../api/callMove";
import { readGroupCall } from "../api/groupCalls";
import type { GroupTarget } from "../api/groupChat";
import i18n from "../i18n";
import { dismissIncomingCallUI } from "../native/callNotifications";
import type { P2PCall } from "../types";
import { canUseMicForCall } from "../utils/devicePermissions";
import { useAuthStore } from "./authStore";
import { dropMovedGroupCall, moveGroupCall, syncGroupCall } from "./groupCalls";
import { useP2PCallStore } from "./p2pCallStore";
import { callClock } from "./shared/callClock";
import { REJOIN_WINDOW_MS, waitOrOnline, voiceRetryDelay } from "./shared/voiceRejoin";
import { useToastStore } from "./toastStore";

type CallMoveStore = {
  /** The server can move a call (`ready.call_move`). */
  supported: boolean;
  /** This user's answered 1:1 call, wherever it runs. Shown only while it is not this app's. */
  own: P2PCall | null;
  /** A move to this device is under way. */
  pending: boolean;
};

export const useCallMove = create<CallMoveStore>(() => ({ supported: false, own: null, pending: false }));

const READ_TIMEOUT_MS = 8_000;
const MOVE_TIMEOUT_MS = 10_000;
const READ_RETRIES = 4;

const calls = () => useP2PCallStore.getState();
const toast = (kind: "info" | "error", key: string) => useToastStore.getState().addToast(kind, i18n.t(key), 6000);

/** The `ready` session_id of the live socket; the server moves a call to the app behind it. */
let socket = "";
/** Raised by everything that makes a read in flight out of date. */
let version = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
/** The latest move this app was told about, per call: the notice can overtake the answer to its own move. */
const movedTo = new Map<string, number>();

/** Every `ready`, and sign-out with supported = false. */
export function readyCallMove(supported: boolean, session = ""): void {
  socket = supported ? session : "";
  clearTimeout(retry);
  version++;
  if (!socket) {
    movedTo.clear();
    useCallMove.setState({ supported: false, own: null, pending: false });
    return;
  }
  useCallMove.setState({ supported: true });
  syncOwnCall();
}

/** Reads where the user's 1:1 call is. Called when one was answered or moved, and on connect. */
export function syncOwnCall(attempt = 0): void {
  if (!socket) return;
  clearTimeout(retry);
  const mine = ++version;
  void readOwnCall(AbortSignal.timeout(READ_TIMEOUT_MS)).catch(() => null).then((res) => {
    if (mine !== version) return;
    if (res?.success && res.data) {
      const { call } = res.data;
      // Hung up here with the server not told yet.
      const ended = call && (calls()._endedHere[call.id]?.until ?? 0) > Date.now();
      useCallMove.setState({ own: ended ? null : call });
      return;
    }
    if (attempt < READ_RETRIES && isTransientStatus(res?.httpStatus)) {
      retry = setTimeout(() => syncOwnCall(attempt + 1), 750 * 2 ** (attempt + 1));
    }
  });
}

/** The call is over, or this app has just left it. */
export function forgetOwnCall(callId: string): void {
  if (useCallMove.getState().own?.id !== callId) return;
  version++;
  useCallMove.setState({ own: null });
}

/** The user's call with this person while another of their devices holds it. */
export function useCallElsewhere(peerId: string | undefined): P2PCall | null {
  const own = useCallMove((s) => s.own);
  const here = useP2PCallStore((s) => s.activeCall?.id);
  if (!own || !peerId || own.id === here) return null;
  return own.caller_id === peerId || own.receiver_id === peerId ? own : null;
}

async function mayStart(): Promise<boolean> {
  if (useCallMove.getState().pending || !socket || calls().activeCall || calls()._adoptCandidate) return false;
  useCallMove.setState({ pending: true });
  // Before the server is asked: refused here, the call stays on the device it is on.
  if (await canUseMicForCall()) return true;
  useCallMove.setState({ pending: false });
  toast("error", "dm:continueCallNeedsMic");
  return false;
}

export async function continueCallHere(call: P2PCall): Promise<void> {
  if (!await mayStart()) return;
  const me = useAuthStore.getState().user?.id;
  const deadline = Date.now() + REJOIN_WINDOW_MS;
  const signedOut = () => !socket || useAuthStore.getState().user?.id !== me;
  const toldBefore = movedTo.get(call.id) ?? 0;
  // Set once a request may have reached the server without its answer reaching us.
  let unsure = false;
  try {
    for (let attempt = 0; Date.now() < deadline; attempt++) {
      const from = socket;
      const res = await moveCall(call.id, from, AbortSignal.timeout(MOVE_TIMEOUT_MS)).catch(() => null);
      if (signedOut()) return;
      if (res?.success && res.data) {
        take(res.data, from);
        return;
      }
      // The socket it named was replaced meanwhile. The new one asks again.
      const replaced = res?.httpStatus === 403 && socket !== from;
      if (!replaced && res && !isTransientStatus(res.httpStatus)) {
        toast("error", "dm:continueCallFailed");
        syncOwnCall();
        return;
      }
      // Refused unread only when limited or named by a dead socket; otherwise it may have been done.
      if (!replaced && res?.httpStatus !== 429) unsure = true;
      await waitOrOnline(replaced ? 0 : voiceRetryDelay(attempt));
      // The call ended while we waited: its end arrived on the socket.
      if (signedOut() || useCallMove.getState().own?.id !== call.id) return;
      // It did get here, and another device has taken it since. Asking again would take it back.
      if ((movedTo.get(call.id) ?? 0) > toldBefore) return syncOwnCall();
    }
    // Perhaps moved here with nobody in it. The server ends a call only for the app that holds it, so
    // this frees the other side in that case and does nothing in any other.
    if (unsure) calls()._sendWS?.("p2p_call_end", { call_id: call.id });
    toast("error", "dm:continueCallFailed");
    syncOwnCall();
  } finally {
    useCallMove.setState({ pending: false });
  }
}

function take(call: P2PCall, from: string): void {
  // Another device took it from this one before the answer got here.
  if ((movedTo.get(call.id) ?? 0) > (call.move_seq ?? 0)) return syncOwnCall();
  if (calls().activeCall) return;
  const acceptedAt = call.accepted_at ? Date.parse(call.accepted_at) : NaN;
  useP2PCallStore.setState({
    activeCall: { ...call, status: "active" }, incomingCall: null, _acceptSentFor: null,
    ...callClock(useP2PCallStore.setState, call.id, acceptedAt),
  });
  void calls().joinCallRoom(false);
  // The server bound the call to a socket that has died since.
  if (socket !== from) calls()._sendWS?.("p2p_call_resume", { call_id: call.id });
}

export async function continueGroupCallHere(target: GroupTarget, callId: string): Promise<void> {
  if (!await mayStart()) return;
  try {
    await moveGroupCall(target, callId);
  } finally {
    useCallMove.setState({ pending: false });
  }
}

/** `call_moved`: another device of this user holds the call now. */
export function handleCallMoved({ call_id, move_seq }: { call_id: string; move_seq: number }): void {
  movedTo.set(call_id, Math.max(move_seq, movedTo.get(call_id) ?? 0));
  dropMovedCandidate(call_id);
  const { activeCall } = calls();
  // Only the holder of an answered call has something to let go of, and not for an earlier move.
  if (activeCall?.id === call_id && activeCall.status === "active" && (activeCall.move_seq ?? 0) < move_seq) {
    letGo(activeCall);
  }
}

/** A call answered on the system screen moved before this page had taken it over. */
function dropMovedCandidate(callId: string): void {
  if (calls()._adoptCandidate?.callId !== callId) return;
  void calls().abandonAdoption();
  // Giving it up counts as ending it here, and that would hide the call from this device.
  const ended = { ...calls()._endedHere };
  delete ended[callId];
  useP2PCallStore.setState({ _endedHere: ended });
  syncOwnCall();
}

/** Leaves the room and closes the call here without hanging up: it runs on elsewhere. */
function letGo(call: P2PCall): void {
  // First, so the system's call list does not record it as hung up or failed.
  dismissIncomingCallUI(call.id, "answeredElsewhere");
  if (call.group) dropMovedGroupCall();
  calls().cleanup();
  toast("info", "voice:voiceMovedToAnotherDevice");
  if (call.group) syncGroupCall(call.group.id);
  else syncOwnCall();
}

/** The native side lost its place in the call, perhaps while this page slept, and has left the room. */
export async function handleMovedNatively(callId: string): Promise<void> {
  dropMovedCandidate(callId);
  const { activeCall } = calls();
  if (activeCall?.id !== callId) return;
  if (!activeCall.group) return letGo(activeCall);
  // In a group the same refusal means that the call is over or that the user was taken out of it.
  if (!await letGoIfMoved(activeCall)) calls().endCall();
}

/** Whether this app was already told that the call left it. */
export function wasMovedAway(callId: string): boolean {
  return movedTo.has(callId) && calls().activeCall?.id !== callId;
}

/**
 * The server refused this app its place in a call. Either the call is over, or it moved and the
 * refusal overtook the notice. True once the call was let go as moved.
 */
export async function letGoIfMoved(call: P2PCall): Promise<boolean> {
  if (!socket) return false;
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  const me = useAuthStore.getState().user?.id ?? "";
  const runs = call.group
    ? await readGroupCall(call.group.id, signal).then((r) => r.data?.call_id === call.id && !!r.data.participants?.includes(me), () => false)
    : await readOwnCall(signal).then((r) => r.data?.call?.id === call.id, () => false);
  if (calls().activeCall?.id !== call.id) return true; // settled while we asked
  if (runs) letGo(call);
  return runs;
}
