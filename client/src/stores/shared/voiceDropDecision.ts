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
  | { action: "rejoin" }
  | { action: "stay" }
  | { action: "drop" }
  /** Another app of the user holds the call now: let it go, send no leave. */
  | { action: "replaced" }
  /** The server moved this app's call; the move signal may not have arrived yet. */
  | { action: "move"; target: VoiceMoveTarget };

/**
 * decideAfterVoiceDrop for a server that says whose a call is (`ready.voice_ownership`). It asks after
 * every drop: a duplicate identity is another app of the user connecting under the same identity, and
 * a phone waking up after another device took its call reads its own drop as a network one — either
 * reconnecting blindly cut the other device off. The caller fetches the rejoin's token meanwhile, so
 * the question costs no time. A plain drop the server cannot account for is rejoined (a restart
 * forgets every call); a removal it cannot account for is not, as before. Without the capability, or
 * with no answer, the decision is decideAfterVoiceDrop's.
 */
export async function decideAfterVoiceDropOwned(params: {
  ownership: boolean;
  serverId: string | null;
  userId: string | null;
  channelId: string;
  removedBySFU: boolean;
  duplicateIdentity: boolean;
}): Promise<VoiceDropAction> {
  const { ownership, channelId, removedBySFU } = params;
  const legacy = async (): Promise<VoiceDropAction> => ({
    action: await decideAfterVoiceDrop({ ...params, removedBySFU }),
  });
  if (!ownership) return legacy();

  let res;
  try {
    res = await getVoiceSelf(INSTANCE_ID);
  } catch {
    return legacy();
  }
  if (!res.success || !res.data) return legacy();

  return actionFromSelf(res.data, channelId, removedBySFU ? "drop" : "rejoin");
}

/**
 * What to do with the call in channelId when the server's voice list, after a websocket reconnect,
 * does not show this app in it: the server may have moved or removed the call while the socket was
 * down, and re-asserting the old channel undid that. With no answer, the call is re-asserted as before.
 */
export async function decideAfterResync(channelId: string): Promise<VoiceDropAction> {
  try {
    const res = await getVoiceSelf(INSTANCE_ID);
    // An end the server cannot name is re-asserted: a restart forgets every call, and this question
    // can overtake the app's own re-register — dropping then would cut everyone off at each deploy.
    if (res.success && res.data) return actionFromSelf(res.data, channelId, "rejoin");
  } catch {
    // no answer: as before
  }
  return { action: "rejoin" };
}

/** unknownEnd is what to do when the user is not in voice and the server cannot say why. */
function actionFromSelf(self: VoiceSelf, channelId: string, unknownEnd: "rejoin" | "drop"): VoiceDropAction {
  if (self.owner === "other") return { action: "replaced" };
  if (self.owner === "this") {
    if (!self.channel_id || self.channel_id === channelId) return { action: "rejoin" };
    return { action: "move", target: { channelId: self.channel_id, serverId: self.server_id } };
  }
  // Not in voice: a call the server reaped as abandoned is rejoined; one ended on purpose is not.
  if (self.ended === "reaped") return { action: "rejoin" };
  if (self.ended === "left" || self.ended === "removed") return { action: "drop" };
  return { action: unknownEnd };
}
