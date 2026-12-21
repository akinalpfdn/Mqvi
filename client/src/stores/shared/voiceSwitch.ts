/** The user switching their call to another voice channel: the target's token first, then the room swapped under the call. */
import { useVoiceStore } from "../voiceStore";
import { useServerStore } from "../serverStore";
import { channelNameIn, useChannelStore } from "../channelStore";
import { ensureMicPermission } from "../../utils/devicePermissions";
import { endP2PCallForVoice } from "./p2pCallControl";
import { announceVoiceLeave } from "./voiceLeaveOutbox";
import { claimVoiceCall } from "./voiceCallClaim";
import { isNativeVoiceReplaced, nativeVoiceConnect, usesNativeVoice } from "../../utils/nativePlugins";

// Once disconnect starts, another click cannot safely keep the old room.
// Let the switch commit before claiming the next generation. Leave, takeover
// and moderator moves still supersede both clicks.
let committing: { generation: number; done: Promise<void>; latest?: symbol } | undefined;

/**
 * switched: in the target. kept: the target cannot be joined, the call stays. failed: the call ended
 * after fallback or on mobile. abandoned: a join, leave or move won meanwhile. unavailable: switch by leave and join.
 */
export type VoiceSwitchOutcome = "switched" | "kept" | "failed" | "abandoned" | "unavailable";

export async function switchVoiceChannel(
  channelId: string,
  sendVoiceLeave: (channelId: string, joinId: string | null) => void,
): Promise<VoiceSwitchOutcome> {
  const pending = committing;
  if (pending && pending.generation === useVoiceStore.getState()._joinGeneration) {
    const server = useServerStore.getState().activeServerId;
    const click = Symbol();
    pending.latest = click;
    await pending.done;
    if (pending.latest !== click) return "abandoned";
    const now = useVoiceStore.getState();
    if (now._joinGeneration !== pending.generation || server !== useServerStore.getState().activeServerId ||
        !now.currentVoiceChannelId || now.currentVoiceChannelId === channelId) return "abandoned";
  }
  const before = useVoiceStore.getState();
  const from = before.currentVoiceChannelId;
  // A click joins on the server on screen, as joinVoiceChannel does.
  const serverId = useServerStore.getState().activeServerId;
  const native = usesNativeVoice();
  const control = before._voiceRoomControl;
  if (!from || from === channelId || !serverId || (!native && !control)) return "unavailable";

  // A join, a leave or a move made meanwhile wins.
  const { generation, stillOurs } = claimVoiceCall();

  // Leaving first and then failing to join dropped the user out of voice altogether; the call they are
  // in is kept instead.
  if (!(await ensureMicPermission())) return stillOurs() ? "kept" : "abandoned";
  const outcome = await before.fetchVoiceToken(channelId, serverId);
  if (!stillOurs()) return "abandoned";
  if (!("token" in outcome)) return "kept";

  // As a join does: a ringing or live call would take the audio session, and its answer the channel.
  if (!(await endP2PCallForVoice())) return "abandoned";
  if (!stillOurs()) return "abandoned";

  if (!native && control) {
    let release = () => {};
    committing = { generation, done: new Promise<void>((resolve) => { release = resolve; }) };
    try {
      await control.disconnectForMove();
    } catch (err) {
      // The latest queued target must check its own permission before we
      // leave. Returning "unavailable" here would wake it and then let the
      // previous click's hook tear down the new attempt.
      if (!stillOurs() || committing?.latest || serverId !== useServerStore.getState().activeServerId) {
        return "abandoned";
      }
      console.error("[voiceSwitch] Old room not disconnected; switching by leave and join:", err);
      const voice = useVoiceStore.getState();
      sendVoiceLeave(from, voice.voiceJoinId);
      voice.leaveVoiceChannel();
      const joining = voice.joinVoiceChannel(channelId, serverId);
      const fallbackGeneration = useVoiceStore.getState()._joinGeneration;
      const joined = await joining;
      if (useVoiceStore.getState()._joinGeneration !== fallbackGeneration) return "abandoned";
      return joined ? "switched" : "failed";
    } finally {
      if (committing?.generation === generation) committing = undefined;
      release();
    }
    if (!stillOurs()) return "abandoned";
  }

  const token = outcome.token;
  // The leave names the call it ends: the server ignores a leave of a join id it has not seen, and the move
  // below gives the store the new call's (a leave sent with it kept the user in the old channel for everyone).
  const leftCall = useVoiceStore.getState().voiceJoinId;
  useVoiceStore.getState()._moveSession({
    channelId,
    serverId,
    url: token.url,
    token: token.token,
    e2eePassphrase: token.e2ee_passphrase ?? null,
    newCall: true,
    channelName: channelNameIn(useChannelStore.getState().categories, channelId),
  });

  if (native) {
    // The engine leaves the old room itself, without reporting it as a drop.
    const { isMuted, isDeafened } = useVoiceStore.getState();
    try {
      await nativeVoiceConnect(token.url, token.token, isMuted, isDeafened, token.e2ee_passphrase ?? null, token.move_key ?? null);
    } catch (err) {
      // Replaced by a newer switch, a leave or a move (the engine's own, before the page hears of it):
      // that one is the call now, and sends its own messages.
      const now = useVoiceStore.getState();
      if (isNativeVoiceReplaced(err) || now._joinGeneration !== generation || now.currentVoiceChannelId !== channelId) return "abandoned";
      console.error("[voiceSwitch] Native connect failed:", err);
      // The call ends here: told over HTTP as well, as any leave that ends one.
      announceVoiceLeave(from, leftCall);
      now.leaveVoiceChannel();
      return "failed";
    }
  }
  // Only once the old room is left: the server's leave removes us from it in LiveKit, and an engine
  // still there would read that as a drop and rejoin over the switch.
  sendVoiceLeave(from, leftCall);
  return "switched";
}
