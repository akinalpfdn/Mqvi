/**
 * The user switching their call to another voice channel. It used to end the call and join again: for
 * the time the token took the app was out of voice, so the voice panel and the voice tab closed and came
 * back. The target's token is now fetched first and the call's room is swapped under it.
 */
import { useVoiceStore } from "../voiceStore";
import { useServerStore } from "../serverStore";
import { useChannelStore } from "../channelStore";
import { ensureMicPermission } from "../../utils/devicePermissions";
import { endP2PCallForVoice } from "./p2pCallControl";
import { announceVoiceLeave } from "./voiceLeaveOutbox";
import { nativeVoiceConnect, usesNativeVoice } from "../../utils/nativePlugins";

/**
 * switched: the call is in the target, ask the server for it. kept: the target cannot be joined now
 * (refused, no answer, no microphone), the call stays where it is. failed: the old room was left but
 * the new one could not be joined (mobile), the call has ended. abandoned: a join, leave or move made
 * meanwhile won, do nothing. unavailable: nothing changed, switch the old way (leave, then join).
 */
export type VoiceSwitchOutcome = "switched" | "kept" | "failed" | "abandoned" | "unavailable";

export async function switchVoiceChannel(
  channelId: string,
  sendVoiceLeave: (channelId: string, joinId: string | null) => void,
): Promise<VoiceSwitchOutcome> {
  const before = useVoiceStore.getState();
  const from = before.currentVoiceChannelId;
  // A click joins on the server on screen, as joinVoiceChannel does.
  const serverId = useServerStore.getState().activeServerId;
  const native = usesNativeVoice();
  const control = before._voiceRoomControl;
  if (!from || from === channelId || !serverId || (!native && !control)) return "unavailable";

  // A join, a leave or a move made meanwhile wins.
  const generation = before._joinGeneration + 1;
  useVoiceStore.setState({ _joinGeneration: generation });
  const stillOurs = () => {
    const now = useVoiceStore.getState();
    return now._joinGeneration === generation && now.currentVoiceChannelId === from;
  };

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
    try {
      await control.disconnectForMove();
    } catch (err) {
      console.error("[voiceSwitch] Old room not disconnected; switching by leave and join:", err);
      return "unavailable";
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
    channelName: useChannelStore.getState().categories.flatMap((cg) => cg.channels).find((ch) => ch.id === channelId)?.name,
  });

  if (native) {
    // The engine leaves the old room itself, without reporting it as a drop.
    const { isMuted, isDeafened } = useVoiceStore.getState();
    try {
      await nativeVoiceConnect(token.url, token.token, isMuted, isDeafened, token.e2ee_passphrase ?? null);
    } catch (err) {
      // Replaced by a newer switch, a leave or a move: that one is the call now, and sends its own messages.
      const now = useVoiceStore.getState();
      if (now._joinGeneration !== generation || now.currentVoiceChannelId !== channelId) return "abandoned";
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
