/** Following the server's move of this app's call: its `voice_force_move`, or a drop it answers with a move. */
import { useVoiceStore, type VoiceRoomControl } from "../voiceStore";
import { useChannelStore } from "../channelStore";
import { useServerStore } from "../serverStore";
import { useUIStore } from "../uiStore";
import { usesNativeVoice, type NativeVoiceMove, type NativeVoiceMoved } from "../../utils/nativePlugins";

export type VoiceMoveTarget = {
  channelId: string;
  /** The target's server; an older server names none, and a move then stays in the call's own server. */
  serverId?: string;
  /** Named by the server's signal; otherwise looked up among the channels on screen. */
  channelName?: string;
};

/**
 * How long the page waits for the native engine to follow a move before moving the call itself: the
 * server keeps the user in the old room for 8 s (defaultMoveHandoverGrace), and the engine joins in about one.
 */
export const NATIVE_MOVE_WAIT_MS = 10_000;

/**
 * The server's move signal. In the mobile apps the native engine is handed the move over the old room
 * and follows it by itself, even with the page asleep; tearing the call down here would cut that join
 * (measured on iOS 2026-12-11), so the page waits for the engine and moves the call itself only if
 * the engine does not report back in time. Elsewhere it moves the call at once.
 */
export function handleServerVoiceMove(target: VoiceMoveTarget, sendJoin: (channelId: string) => void): void {
  if (!usesNativeVoice()) {
    followVoiceMove(target, sendJoin);
    return;
  }
  const { currentVoiceChannelId, _nativeMoveWait } = useVoiceStore.getState();
  if (!currentVoiceChannelId || currentVoiceChannelId === target.channelId) return;
  if (_nativeMoveWait) clearTimeout(_nativeMoveWait.timer);
  const timer = setTimeout(() => {
    if (useVoiceStore.getState()._nativeMoveWait?.timer !== timer) return;
    useVoiceStore.setState({ _nativeMoveWait: null });
    followVoiceMove(target, sendJoin);
  }, NATIVE_MOVE_WAIT_MS);
  useVoiceStore.setState({ _nativeMoveWait: { channelId: target.channelId, timer } });
}

/** The native engine followed a move: the page takes the target room as the call's, without reconnecting. */
export function adoptNativeVoiceMove(move: NativeVoiceMoved, sendJoin: (channelId: string) => void): void {
  const voiceStore = useVoiceStore.getState();
  if (!voiceStore.currentVoiceChannelId) return;
  settleMoveWait(move.channelId);
  if (voiceStore.currentVoiceChannelId === move.channelId) return;

  const target = moveTarget(move);
  // A join or rejoin still in flight for the old channel must not land.
  useVoiceStore.setState({ _joinGeneration: voiceStore._joinGeneration + 1 });
  voiceStore._moveSession({
    channelId: move.channelId,
    serverId: target.serverId ?? voiceStore.currentVoiceServerId,
    url: move.url,
    token: move.token,
    e2eePassphrase: move.e2eePassphrase || null,
  });
  sendJoin(move.channelId);
  openVoiceTab(target);
}

/** The native engine could not follow a move: the page moves the call itself, now. */
export function nativeVoiceMoveFailed(move: NativeVoiceMove, sendJoin: (channelId: string) => void): void {
  settleMoveWait(move.channelId);
  followVoiceMove(moveTarget(move), sendJoin);
}

/** Moves this app's call to target and re-registers it there; an idle app, or one already there, does nothing. */
export function followVoiceMove(target: VoiceMoveTarget, sendJoin: (channelId: string) => void): void {
  settleMoveWait(target.channelId);
  const voiceStore = useVoiceStore.getState();
  if (!voiceStore.currentVoiceChannelId || voiceStore.currentVoiceChannelId === target.channelId) return;
  const control = voiceStore._voiceRoomControl;
  if (!usesNativeVoice() && control) {
    void swapVoiceRoom(target, sendJoin, control);
    return;
  }
  leaveAndJoin(target, sendJoin);
}

/**
 * Web and desktop: the target's token first, while the call stays in the old room; then the page's room
 * is disconnected by our own hand and reconnects with that token. The room goes through the same
 * disconnect and connect a leave and a join gave it, but the call never reads as "not in voice", so
 * the voice panel and the tabs do not close and reopen. Without a token it falls back to leaving and
 * joining, as before.
 */
async function swapVoiceRoom(target: VoiceMoveTarget, sendJoin: (channelId: string) => void, control: VoiceRoomControl): Promise<void> {
  const before = useVoiceStore.getState();
  const from = before.currentVoiceChannelId;
  const serverId = target.serverId ?? before.currentVoiceServerId ?? undefined;
  // A join, a leave or another move made meanwhile wins.
  const generation = before._joinGeneration + 1;
  useVoiceStore.setState({ _joinGeneration: generation });
  const stillOurs = () => {
    const now = useVoiceStore.getState();
    return now._joinGeneration === generation && now.currentVoiceChannelId === from;
  };

  const outcome = await before.fetchVoiceToken(target.channelId, serverId);
  if (!stillOurs()) return;
  if (!("token" in outcome)) {
    leaveAndJoin(target, sendJoin);
    return;
  }
  try {
    await control.disconnectForMove();
  } catch (err) {
    console.error("[voiceMove] Old room not disconnected; moving by leave and join:", err);
    leaveAndJoin(target, sendJoin);
    return;
  }
  if (!stillOurs()) return;

  useVoiceStore.getState()._moveSession({
    channelId: target.channelId,
    serverId: serverId ?? null,
    url: outcome.token.url,
    token: outcome.token.token,
    e2eePassphrase: outcome.token.e2ee_passphrase ?? null,
  });
  sendJoin(target.channelId);
  openVoiceTab(target);
}

/** The call ends here and starts again in the target: the mobile apps' fallback, and any move without a token in hand. */
function leaveAndJoin(target: VoiceMoveTarget, sendJoin: (channelId: string) => void): void {
  const voiceStore = useVoiceStore.getState();
  // Preserve user's mute/deafen state across the move
  const prevMuted = voiceStore.isMuted;
  const prevDeafened = voiceStore.isDeafened;
  // The server carries its own mute and deafen into the target channel and sends no update for
  // them; deafen is enforced only here, so dropping it let a server-deafened user hear the room.
  const { isServerMuted, isServerDeafened } = voiceStore;
  // The target's server, never the one on screen.
  const targetServerId = target.serverId ?? voiceStore.currentVoiceServerId ?? undefined;
  // The same call, moved: it keeps its join id, or the server takes the follow for another call.
  const { voiceJoinId, voiceJoinAcked } = voiceStore;
  const call = voiceJoinId ? { joinId: voiceJoinId, acked: voiceJoinAcked } : undefined;

  voiceStore.leaveVoiceChannel();
  // Before the join, so the new room never runs without them. A later join that starts a new
  // session is told its own by the server's join event.
  useVoiceStore.setState({ isServerMuted, isServerDeafened });
  void voiceStore.joinVoiceChannel(target.channelId, targetServerId, call).then((tokenResp) => {
    if (!tokenResp) return;
    // Restore mute/deafen state that was cleared by leave+join cycle
    useVoiceStore.setState({ isMuted: prevMuted, isDeafened: prevDeafened });
    sendJoin(target.channelId);
    openVoiceTab(target);
  });
}

/** A wait for this channel's move is over, whichever way it went; a wait for another move stays. */
function settleMoveWait(channelId: string): void {
  const wait = useVoiceStore.getState()._nativeMoveWait;
  if (!wait || wait.channelId !== channelId) return;
  clearTimeout(wait.timer);
  useVoiceStore.setState({ _nativeMoveWait: null });
}

function moveTarget(move: NativeVoiceMove): VoiceMoveTarget {
  return { channelId: move.channelId, serverId: move.serverId || undefined, channelName: move.channelName || undefined };
}

function openVoiceTab(target: VoiceMoveTarget): void {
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
}
