/** Following the server's move of this app's call: its `voice_force_move`, or a drop it answers with a move. */
import { voiceRequest } from "../../api/voiceTimeout";
import { useVoiceStore, type VoiceRoomControl } from "../voiceStore";
import { channelNameIn, useChannelStore } from "../channelStore";
import { useServerStore } from "../serverStore";
import { useUIStore } from "../uiStore";
import { beginRoomCommit, claimVoiceCall } from "./voiceCallClaim";
import { usesNativeVoice, type NativeVoiceMove, type NativeVoiceMoved } from "../../utils/nativePlugins";

export type VoiceMoveTarget = {
  channelId: string;
  /** The target's server; an older server names none, and a move then stays in the call's own server. */
  serverId?: string;
  /** Named by the server's signal; otherwise looked up among the channels on screen. */
  channelName?: string;
};

/** The server's move signal (voice_force_move). */
export type ServerVoiceMove = VoiceMoveTarget & {
  /** The move's number; the server's voice_move_fallback names the move it gives up on by it. */
  seq?: number;
  /** The server is handing this move to the app's native engine. */
  handover?: boolean;
};

/**
 * The server's move signal. A move the server hands to the native engine (the mobile apps) is followed by
 * the engine itself, even with the page asleep; tearing the call down here would cut that join (measured
 * on iOS 2026-12-11), so the page waits: for the engine's report, or for the server's voice_move_fallback.
 * Anything else, the page moves at once.
 */
export function handleServerVoiceMove(move: ServerVoiceMove, sendJoin: (channelId: string) => void): void {
  if (!usesNativeVoice() || !move.handover) {
    followVoiceMove(move, sendJoin);
    return;
  }
  const { currentVoiceChannelId, voiceJoinId } = useVoiceStore.getState();
  if (!currentVoiceChannelId) return;
  if (currentVoiceChannelId === move.channelId) {
    // Moves come in the server's order: the engine already brought the call to this one, the latest.
    useVoiceStore.setState({ _pendingMove: null });
    return;
  }
  useVoiceStore.setState({
    _pendingMove: {
      seq: move.seq ?? 0,
      channelId: move.channelId,
      serverId: move.serverId,
      channelName: move.channelName,
      joinId: voiceJoinId,
    },
  });
}

/** The server gave up on the engine for a move: the page moves the call itself, if it still awaits that move in that call. */
export function handleVoiceMoveFallback(fallback: VoiceMoveTarget & { seq: number }, sendJoin: (channelId: string) => void): void {
  const { _pendingMove, voiceJoinId } = useVoiceStore.getState();
  // Another move since, or a join of the user's own (a new call): not this fallback's call any more.
  if (!_pendingMove || _pendingMove.seq !== fallback.seq || _pendingMove.joinId !== voiceJoinId) return;
  followVoiceMove(fallback, sendJoin);
}

/** The native engine followed a move: the page takes the target room as the call's, without reconnecting. */
export function adoptNativeVoiceMove(move: NativeVoiceMoved, sendJoin: (channelId: string) => void): void {
  const voiceStore = useVoiceStore.getState();
  if (!voiceStore.currentVoiceChannelId) return;
  // The engine reached this move: a wait for it, or an earlier one, is over; a wait for a later one stays.
  if (voiceStore._pendingMove && voiceStore._pendingMove.seq <= move.seq) useVoiceStore.setState({ _pendingMove: null });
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

/** The native engine could not follow a move: the page moves the call itself, now, to the latest move it knows. */
export function nativeVoiceMoveFailed(move: NativeVoiceMove, sendJoin: (channelId: string) => void): void {
  const pending = useVoiceStore.getState()._pendingMove;
  followVoiceMove(pending && pending.seq > move.seq ? pending : moveTarget(move), sendJoin);
}

/** Moves this app's call to target and re-registers it there; an idle app, or one already there, does nothing. */
export function followVoiceMove(target: VoiceMoveTarget, sendJoin: (channelId: string) => void): void {
  // The page moves the call itself: no wait for the engine is left.
  useVoiceStore.setState({ _pendingMove: null });
  const voiceStore = useVoiceStore.getState();
  if (!voiceStore.currentVoiceChannelId || voiceStore.currentVoiceChannelId === target.channelId) return;
  const control = voiceStore._voiceRoomControl;
  if (!usesNativeVoice() && control) {
    void swapVoiceRoom(target, sendJoin, control);
    return;
  }
  void leaveAndJoin(target, sendJoin);
}

/** Web and desktop: the target's token first, then the room swapped under the call; without one, leave and join. */
async function swapVoiceRoom(target: VoiceMoveTarget, sendJoin: (channelId: string) => void, control: VoiceRoomControl): Promise<void> {
  const before = useVoiceStore.getState();
  const serverId = target.serverId ?? before.currentVoiceServerId ?? undefined;
  // The server has already moved the call. A click must wait even while the
  // token is pending, or a refused switch strands us in the old room.
  const { generation, stillOurs } = claimVoiceCall();
  const commit = beginRoomCommit(generation);
  try {
    let token;
    try {
      const outcome = await voiceRequest((signal) => before.fetchVoiceToken(target.channelId, serverId, signal));
      if (!stillOurs()) return;
      if ("token" in outcome) {
        await control.disconnectForMove();
        token = outcome.token;
      }
    } catch (err) {
      if (stillOurs()) console.error("[voiceMove] Room swap failed, moving by leave and join:", err);
    }
    if (!stillOurs()) return;
    if (!token) {
      // The internal leave and join advance the generation synchronously.
      // Carry queued clicks across only those steps, never a later user action.
      const fallback = leaveAndJoin(target, sendJoin);
      commit.fallbackGeneration = useVoiceStore.getState()._joinGeneration;
      await fallback;
      return;
    }
    useVoiceStore.getState()._moveSession({
      channelId: target.channelId,
      serverId: serverId ?? null,
      url: token.url,
      token: token.token,
      roomName: token.room_name,
      e2eePassphrase: token.e2ee_passphrase ?? null,
    });
    sendJoin(target.channelId);
    openVoiceTab(target);
  } finally {
    commit.finish();
  }
}

/** The call ends here and starts again in the target: the mobile apps' fallback, and any move without a token in hand. */
async function leaveAndJoin(target: VoiceMoveTarget, sendJoin: (channelId: string) => void): Promise<void> {
  const voiceStore = useVoiceStore.getState();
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
  const tokenResp = await voiceStore.joinVoiceChannel(target.channelId, targetServerId, call);
  if (!tokenResp) return;
  // Teardown preserves the user's flags, including edits during the move.
  const now = useVoiceStore.getState();
  if (now.currentVoiceChannelId !== target.channelId || (call && now.voiceJoinId !== call.joinId)) return;
  sendJoin(target.channelId);
  openVoiceTab(target);
}

function moveTarget(move: NativeVoiceMove): VoiceMoveTarget {
  return { channelId: move.channelId, serverId: move.serverId || undefined, channelName: move.channelName || undefined };
}

function openVoiceTab(target: VoiceMoveTarget): void {
  const channels = useChannelStore.getState();
  const srvState = useServerStore.getState();
  const voiceSrvId = useVoiceStore.getState().currentVoiceServerId;
  const voiceSrv = srvState.servers.find((s) => s.id === voiceSrvId);
  const serverInfo = voiceSrv
    ? { serverId: voiceSrv.id, serverName: voiceSrv.name, serverIconUrl: voiceSrv.icon_url }
    : undefined;
  const tree = (voiceSrvId && channels.categoriesByServer[voiceSrvId]) || channels.categories;
  const channelName = target.channelName ?? channelNameIn(tree, target.channelId) ?? "";
  const ui = useUIStore.getState();
  const panel = ui.panels[ui.activePanelId];
  const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
  // A moderator moving a minimized call should update the return bar without
  // pulling the person out of the conversation they are reading.
  if (ui.singleConversation && active?.type !== "voice" && active?.type !== "screen") {
    ui.openTab(target.channelId, "voice", channelName, serverInfo, "backgroundVoice");
  } else {
    ui.openTab(target.channelId, "voice", channelName, serverInfo);
  }
}
