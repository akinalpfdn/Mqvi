/**
 * A leave this app decided must reach the server, or the user stays in the channel for everyone else
 * until the orphan sweep (35 s) — or for good, if the websocket the leave went into was half-open.
 *
 * The leave goes over the websocket and over HTTP. It is kept until the server answers the HTTP one,
 * and sent again when the websocket opens and when the network comes back. A new join forgets it, so
 * a leave that landed late can never end a call made since; the server scopes it to this app and the
 * call's join as well. Both copies carry one leave id and the server acts on it once, so the copy
 * that arrives second — after the user came straight back to the same channel — ends nothing.
 *
 * Over HTTP and kept only against a server that binds calls to apps (`ready.voice_ownership`): an
 * older one has no such endpoint, and its websocket leave is the one from before.
 */
import { leaveVoiceSession } from "../../api/voice";
import { isTransientStatus } from "../../api/client";
import { INSTANCE_ID } from "../../utils/deviceId";
import { randomId } from "../../utils/randomId";
import { useVoiceStore } from "../voiceStore";

type Leave = { channelId: string; leaveId: string; joinId: string | null };

let pending: Leave | null = null;
let listening = false;

/** Tells the server this app leaves its call in channelId. Called before the call is torn down: it names the call's join. */
export function announceVoiceLeave(channelId: string): void {
  const { _wsSend, serverVoiceOwnership, voiceJoinId } = useVoiceStore.getState();
  const leave = { channelId, leaveId: randomId(), joinId: voiceJoinId };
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
  const res = await leaveVoiceSession(leave.channelId, INSTANCE_ID, leave.leaveId, leave.joinId);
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
    ...(leave.joinId ? { join_id: leave.joinId } : {}),
  };
}

function listenForTheNetwork(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("online", replayVoiceLeave);
}
