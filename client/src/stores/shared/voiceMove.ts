/**
 * Following the server's move of this app's call to another channel. Reached from the server's
 * `voice_force_move`, and from a drop after which the server says the call is elsewhere now (the
 * removal from the old room can arrive before the move signal does).
 */
import { useVoiceStore } from "../voiceStore";
import { useChannelStore } from "../channelStore";
import { useServerStore } from "../serverStore";
import { useUIStore } from "../uiStore";

export type VoiceMoveTarget = {
  channelId: string;
  /** The target's server; an older server names none, and a move then stays in the call's own server. */
  serverId?: string;
  /** Named by the server's signal; otherwise looked up among the channels on screen. */
  channelName?: string;
};

/**
 * Moves this app's call to target and re-registers it there. Does nothing when this app is not in a
 * call — a move reaching an idle app must not start one — or is already in target.
 */
export function followVoiceMove(target: VoiceMoveTarget, sendJoin: (channelId: string) => void): void {
  const voiceStore = useVoiceStore.getState();
  if (!voiceStore.currentVoiceChannelId || voiceStore.currentVoiceChannelId === target.channelId) return;

  // Preserve user's mute/deafen state across the move
  const prevMuted = voiceStore.isMuted;
  const prevDeafened = voiceStore.isDeafened;
  // The server carries its own mute and deafen into the target channel and sends no update for
  // them; deafen is enforced only here, so dropping it let a server-deafened user hear the room.
  const { isServerMuted, isServerDeafened } = voiceStore;
  // The target's server, never the one on screen.
  const targetServerId = target.serverId ?? voiceStore.currentVoiceServerId ?? undefined;

  voiceStore.leaveVoiceChannel();
  // Before the join, so the new room never runs without them. A later join that starts a new
  // session is told its own by the server's join event.
  useVoiceStore.setState({ isServerMuted, isServerDeafened });
  void voiceStore.joinVoiceChannel(target.channelId, targetServerId).then((tokenResp) => {
    if (!tokenResp) return;
    // Restore mute/deafen state that was cleared by leave+join cycle
    useVoiceStore.setState({ isMuted: prevMuted, isDeafened: prevDeafened });
    sendJoin(target.channelId);

    const channelName = target.channelName
      ?? useChannelStore.getState().categories
        .flatMap((cg) => cg.channels)
        .find((ch) => ch.id === target.channelId)?.name
      ?? "";
    const srvState = useServerStore.getState();
    const voiceSrvId = useVoiceStore.getState().currentVoiceServerId;
    const voiceSrv = srvState.servers.find((s) => s.id === voiceSrvId);
    const serverInfo = voiceSrv
      ? { serverId: voiceSrv.id, serverName: voiceSrv.name, serverIconUrl: voiceSrv.icon_url }
      : undefined;
    useUIStore.getState().openTab(target.channelId, "voice", channelName, serverInfo);
  });
}
