/**
 * What to do after the SFU drops this client while the store still says it is in voice.
 *
 * A network drop should be healed by rejoining. A removal should not: an admin disconnect, kick,
 * AFK kick or lost permission removes the user from the SFU at the same moment the server sends
 * its own signal over the WebSocket, and the two travel separately. When the SFU's word arrives
 * first, rejoining put the user straight back in the channel they were just removed from.
 *
 * The server's voice state decides. It is changed before the server asks the SFU to remove anyone,
 * so by the time a removal reaches the client it already says where the user is now.
 */
import { getVoiceStates, getVoiceSelf } from "../../api/voice";
import { isTransientStatus } from "../../api/client";
import { voiceRetryDelay, waitOrOnline } from "./voiceRejoin";
import { INSTANCE_ID } from "../../utils/deviceId";
import type { VoiceMoveTarget } from "./voiceMove";
import type { VoiceSelf } from "../../types";

export type VoiceDropDecision = "rejoin" | "stay" | "drop";

export async function decideAfterVoiceDrop(params: {
  serverId: string | null;
  userId: string | null;
  channelId: string;
  /** The SFU said it removed us (or deleted the room). A plain drop is rejoined without asking. */
  removedBySFU: boolean;
}): Promise<VoiceDropDecision> {
  const { serverId, userId, channelId, removedBySFU } = params;
  if (!removedBySFU || !serverId || !userId) return "rejoin";

  let res;
  try {
    res = await getVoiceStates(serverId);
  } catch {
    return "rejoin";
  }
  // No answer is not a "no": behave as before and let the rejoin's own token request decide.
  if (!res.success || !res.data) return "rejoin";

  const own = res.data.find((s) => s.user_id === userId);
  if (!own) return "drop"; // removed from voice
  if (own.channel_id === channelId) return "rejoin"; // the server still has us here
  return "stay"; // moved: the force-move signal switches rooms
}

/** What a drop leads to, against a server that binds a call to the app that joined it. */
export type VoiceDropAction =
  | { action: "rejoin"; confirmed?: true; unaccounted?: true }
  | { action: "stay" }
  | { action: "drop" }
  | { action: "afk"; channelName: string; serverName: string }
  /** Another app of the user holds the call now: let it go, send no leave. */
  | { action: "replaced" }
  /** The server moved this app's call; the move signal may not have arrived yet. */
  | { action: "move"; target: VoiceMoveTarget };

/**
 * decideAfterVoiceDrop for a server that says whose a call is: it asks after every drop, as reconnecting
 * blindly cut off another device that took the call. Only normal recovery can fall back on a roster.
 */
export async function decideAfterVoiceDropOwned(params: {
  ownership: boolean;
  serverId: string | null;
  userId: string | null;
  channelId: string;
  /** The call this app holds: one another device took over is answered as that device's. */
  joinId: string | null;
  /** The server acknowledged the call's join; until it has, it knows nothing of the call to answer. */
  joinAcked: boolean;
  removedBySFU: boolean;
  /** Retry a transient lookup only while this join still owns recovery. */
  retryOwnership?: () => boolean;
  /** A token awaiting confirmation can use the rest of its original window. */
  retryUntil?: number;
}): Promise<VoiceDropAction> {
  const { ownership, channelId, removedBySFU } = params;
  // The join is re-sent with the rejoin, and the server decides it then.
  if (ownership && !params.joinAcked) return { action: "rejoin" };
  const legacy = async (): Promise<VoiceDropAction> => ({
    action: await decideAfterVoiceDrop({ ...params, removedBySFU }),
  });
  if (!ownership) return legacy();

  for (let attempt = 0; ; attempt++) {
    const remaining = params.retryUntil === undefined ? undefined : params.retryUntil - Date.now();
    if (remaining !== undefined && remaining <= 0) return { action: "rejoin" };
    let transient: boolean;
    try {
      const res = remaining === undefined
        ? await getVoiceSelf(INSTANCE_ID, params.joinId)
        : await getVoiceSelf(INSTANCE_ID, params.joinId, remaining);
      if (res.success && res.data) {
        return actionFromSelf(res.data, channelId, removedBySFU ? "drop" : "rejoin");
      }
      if (!params.retryOwnership && (res.httpStatus === 401 || res.httpStatus === 403)) return { action: "drop" };
      transient = !res.success && isTransientStatus(res.httpStatus);
    } catch (err) {
      transient = err instanceof DOMException && err.name === "TimeoutError";
    }
    if (!params.retryOwnership) return legacy();
    // Without a pending token (late wake or refusal) only retry once.
    if (!transient || !params.joinId || (params.retryUntil === undefined && attempt > 0)) return { action: "rejoin" };
    if (!params.retryOwnership()) return { action: "stay" };
    const left = params.retryUntil === undefined ? Infinity : params.retryUntil - Date.now();
    if (left <= 0) return { action: "rejoin" };
    await waitOrOnline(Math.min(voiceRetryDelay(attempt), left));
    if (!params.retryOwnership()) return { action: "stay" };
  }
}

/** unknownEnd is what to do when the user is not in voice and the server cannot say why. */
function actionFromSelf(self: VoiceSelf, channelId: string, unknownEnd: "rejoin" | "drop"): VoiceDropAction {
  if (self.owner === "other") return { action: "replaced" };
  if (self.owner === "this") {
    if (!self.channel_id || self.channel_id === channelId) return { action: "rejoin", confirmed: true };
    return { action: "move", target: { channelId: self.channel_id, serverId: self.server_id } };
  }
  // Not in voice: a call the server reaped as abandoned is rejoined; one ended on purpose is not.
  if (self.ended === "reaped") return { action: "rejoin", confirmed: true };
  if (self.ended === "removed" && self.afk) {
    return { action: "afk", channelName: self.afk.channel_name, serverName: self.afk.server_name };
  }
  if (self.ended === "left" || self.ended === "removed") return { action: "drop" };
  // A successful lookup after a restart is distinct from a lost response.
  if (unknownEnd === "rejoin" && self.owner === "none" && !self.ended) {
    return { action: "rejoin", unaccounted: true };
  }
  return { action: unknownEnd };
}
