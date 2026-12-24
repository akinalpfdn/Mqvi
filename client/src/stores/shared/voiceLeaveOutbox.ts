/**
 * A leave reaches the server even through a half-open websocket: it goes over the socket and over HTTP
 * (servers with `voice_ownership` only) and is re-sent until answered. It names its call's join and one
 * leave id, so a late copy never ends a call made since; a new join forgets it.
 */
import { leaveVoiceSession } from "../../api/voice";
import { isTransientStatus } from "../../api/client";
import { INSTANCE_ID } from "../../utils/deviceId";
import { randomId } from "../../utils/randomId";
import { useVoiceStore } from "../voiceStore";
import type { VoiceLeaveReason } from "../../types";

type Leave = { channelId: string; leaveId: string; joinId: string | null; reason: VoiceLeaveReason };

let pending: Leave | null = null;
let listening = false;

/**
 * Tells the server this app leaves its call in channelId. Called before the call is torn down: it names the call's
 * join — the store's, unless joinId names the call (a switch has replaced the store's by then).
 */
export function announceVoiceLeave(
  channelId: string,
  reason: VoiceLeaveReason,
  joinId: string | null = useVoiceStore.getState().voiceJoinId,
): void {
  const { _wsSend, serverVoiceOwnership } = useVoiceStore.getState();
  const leave = { channelId, leaveId: randomId(), joinId, reason };
  _wsSend?.("voice_leave", leaveMessage(leave));
  if (!serverVoiceOwnership) return;
  pending = leave;
  listenForTheNetwork();
  void sendPending();
}

/** Sends a leave the server has not answered yet again: the websocket opened, or the network is back. */
export function replayVoiceLeave(): void {
  if (pending === null) return;
  useVoiceStore.getState()._wsSend?.("voice_leave", leaveMessage(pending));
  void sendPending();
}

/** A new join: a leave still waiting belongs to a call that is over and must not end this one. */
export function forgetVoiceLeave(): void {
  pending = null;
}

/** For tests: the channel of a leave still waiting for the server. */
export function pendingVoiceLeave(): string | null {
  return pending?.channelId ?? null;
}

async function sendPending(): Promise<void> {
  const leave = pending;
  if (leave === null) return;
  const res = await leaveVoiceSession(leave.channelId, INSTANCE_ID, leave.leaveId, leave.joinId, leave.reason);
  // Answered — left, or nothing of this app's there to leave — or refused for good: done either way.
  // No answer keeps it for the next chance.
  if (pending === leave && (res.success || !isTransientStatus(res.httpStatus))) {
    pending = null;
  }
}

function leaveMessage(leave: Leave) {
  return {
    channel_id: leave.channelId,
    leave_id: leave.leaveId,
    reason: leave.reason,
    ...(leave.joinId ? { join_id: leave.joinId } : {}),
  };
}

function listenForTheNetwork(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("online", replayVoiceLeave);
}
