/**
 * A leave this app decided must reach the server, or the user stays in the channel for everyone else
 * until the orphan sweep (35 s) — or for good, if the websocket the leave went into was half-open.
 *
 * The leave goes over the websocket and over HTTP. It is kept until the server answers the HTTP one,
 * and sent again when the websocket opens and when the network comes back. A new join forgets it, so
 * a leave that landed late can never end a call made since; the server scopes it to this app and the
 * call's channel as well.
 *
 * Over HTTP and kept only against a server that binds calls to apps (`ready.voice_ownership`): an
 * older one has no such endpoint, and its websocket leave is the one from before.
 */
import { leaveVoiceSession } from "../../api/voice";
import { isTransientStatus } from "../../api/client";
import { INSTANCE_ID } from "../../utils/deviceId";
import { useVoiceStore } from "../voiceStore";

let pending: string | null = null;
let listening = false;

/** Tells the server this app leaves its call in channelId. */
export function announceVoiceLeave(channelId: string): void {
  const { _wsSend, serverVoiceOwnership } = useVoiceStore.getState();
  _wsSend?.("voice_leave", { channel_id: channelId });
  if (!serverVoiceOwnership) return;
  pending = channelId;
  listenForTheNetwork();
  void sendPending();
}

/** Sends a leave the server has not answered yet again: the websocket opened, or the network is back. */
export function replayVoiceLeave(): void {
  if (pending === null) return;
  useVoiceStore.getState()._wsSend?.("voice_leave", { channel_id: pending });
  void sendPending();
}

/** A new join: a leave still waiting belongs to a call that is over and must not end this one. */
export function forgetVoiceLeave(): void {
  pending = null;
}

/** For tests: whether a leave is still waiting for the server. */
export function pendingVoiceLeave(): string | null {
  return pending;
}

async function sendPending(): Promise<void> {
  const channelId = pending;
  if (channelId === null) return;
  const res = await leaveVoiceSession(channelId, INSTANCE_ID);
  // Answered — left, or nothing of this app's there to leave — or refused for good: done either way.
  // No answer keeps it for the next chance.
  if (pending === channelId && (res.success || !isTransientStatus(res.httpStatus))) {
    pending = null;
  }
}

function listenForTheNetwork(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("online", replayVoiceLeave);
}
