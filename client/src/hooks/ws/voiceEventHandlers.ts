import { announceCamera } from "../../utils/cameraPresence";
import i18n from "../../i18n";
import { useToastStore } from "../../stores/toastStore";
/**
 * Voice-domain WS event handlers.
 * Handles: voice state, screen share, force move/disconnect, AFK kick, voice replaced.
 */

import { useVoiceStore } from "../../stores/voiceStore";
import { useMessageStore } from "../../stores/messageStore";
import { useServerStore } from "../../stores/serverStore";
import { useAuthStore } from "../../stores/authStore";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useChannelStore } from "../../stores/channelStore";
import { useBlockStore } from "../../stores/blockStore";
import { playJoinSound, playLeaveSound, playNotificationSound } from "../../utils/sounds";
import type { WSMessage, VoiceState, VoiceStateUpdateData, VoiceMessage, ReactionGroup } from "../../types";
import type { WSHandlerContext } from "./types";
import { isVoiceRecoveryAllowed, voiceRecoveryJoinId } from "../../stores/shared/voiceRecovery";
import { reassertIntent } from "../../stores/shared/voiceJoin";
import { handleServerVoiceMove, handleVoiceMoveFallback } from "../../stores/shared/voiceMove";

// A read started before the connection returned cannot account for missed events.
// Wait for that read (possibly scrollback) before fetching the latest page.
export async function refreshVoiceChat(channel: string) {
  const get = useVoiceMessageStore.getState;
  const current = get().sessions[channel];
  if (!current) return;
  if (current.loading) await current.loading;
  if (get().sessions[channel]?.identity !== current.identity ||
    useVoiceStore.getState().currentVoiceChannelId !== channel) return;
  if (!await get().load(channel) && get().sessions[channel]?.identity === current.identity) {
    useToastStore.getState().addToast("error", i18n.t("chat:voiceChatFailed"));
  }
}

export async function handleVoiceEvent(
  msg: WSMessage,
  ctx: WSHandlerContext
): Promise<boolean> {
  // A refusal or replacement can arrive after a new call in the same channel.
  if (msg.op === "voice_force_disconnect" || msg.op === "voice_replaced" || msg.op === "voice_afk_kick") {
    const joinId = (msg.d as { join_id?: string } | undefined)?.join_id;
    if (joinId && joinId !== useVoiceStore.getState().voiceJoinId) return true;
  }
  switch (msg.op) {
    case "voice_state_update": {
      const voiceData = msg.d as VoiceStateUpdateData;
      const voiceState = useVoiceStore.getState();

      const prevStates = voiceState.voiceStates[voiceData.channel_id] ?? [];
      const prevStreaming = prevStates.find((s) => s.user_id === voiceData.user_id)?.is_streaming ?? false;
      const myUserId = useAuthStore.getState().user?.id;
      voiceState.handleVoiceStateUpdate(voiceData);
      // Keep channel rosters current, but a late channel update cannot mute
      // the DM microphone or stop watching a call participant's screen.
      if (voiceState.voiceTarget?.kind === "call") return true;
      // Presence is what says a share ended; a LiveKit track going away may be a restart.
      if (voiceData.action === "leave" || !voiceData.is_streaming) {
        voiceState.removeWatchScreenShare(voiceData.user_id);
      }

      const isMe = voiceData.user_id === myUserId;
      const myChannelId = voiceState.currentVoiceChannelId;
      const isSameChannel = myChannelId && myChannelId === voiceData.channel_id;

      if (isSameChannel || isMe) {
        if (voiceData.action === "join") playJoinSound();
        else if (voiceData.action === "leave") playLeaveSound();
      }

      if (isSameChannel && !isMe && voiceData.action === "update") {
        if (!prevStreaming && voiceData.is_streaming) playJoinSound();
        else if (prevStreaming && !voiceData.is_streaming) playLeaveSound();
      }

      // Enforce server mute/deafen on self — update store so VoiceStateManager syncs to LiveKit. An
      // admin's change comes as "update"; the server's join of this session says what it starts with.
      const joinsMySession = voiceData.action === "join" && voiceData.channel_id === myChannelId;
      if (isMe && (voiceData.action === "update" || joinsMySession)) {
        useVoiceStore.setState({
          isServerMuted: voiceData.is_server_muted,
          isServerDeafened: voiceData.is_server_deafened,
        });
      }
      return true;
    }

    case "screen_share_viewer_update": {
      if (useVoiceStore.getState().voiceTarget?.kind === "call") return true;
      const viewerData = msg.d as {
        streamer_user_id: string; channel_id: string;
        viewer_count: number; viewer_user_id: string; action: string;
      };
      useVoiceStore.getState().handleScreenShareViewerUpdate(viewerData);

      const myId = useAuthStore.getState().user?.id;
      if (myId === viewerData.streamer_user_id) {
        if (viewerData.action === "join") playJoinSound();
        else if (viewerData.action === "leave") playLeaveSound();
      }
      return true;
    }

    case "voice_states_sync": {
      const syncData = msg.d as { states: VoiceState[]; channel_timers?: Record<string, number> };
      const vs = useVoiceStore.getState();
      vs.handleVoiceStatesSync(syncData.states);
      vs.applyChannelTimers(syncData.channel_timers ?? {});
      if (vs.voiceTarget?.kind === "call") return true;
      useVoiceStore.getState().pruneWatchesToLiveShares();

      const myId = useAuthStore.getState().user?.id;
      if (!myId) return true;

      const myVoiceChannel = vs.currentVoiceChannelId;
      const selfEntry = syncData.states.find((s) => s.user_id === myId);

      if (myVoiceChannel) {
        // Client thinks it's in voice — re-assert if server doesn't agree. A re-assert of the call
        // still there makes no leave/join sounds; only a changed mute or deafen is broadcast.
        const matches = selfEntry?.channel_id === myVoiceChannel;
        if (!matches) {
          // The server decides by the call's join id: a move or a kick made while the socket was down
          // is answered with the move or the disconnect, a join that never arrived is applied.
          ctx.sendVoiceJoin(myVoiceChannel, reassertIntent());
        } else {
          // The socket can recover without a fresh join acknowledgement.
          announceCamera(!!selfEntry.is_camera_on);
          // An admin's change made while the websocket was down reached no one.
          useVoiceStore.setState({
            isServerMuted: selfEntry.is_server_muted,
            isServerDeafened: selfEntry.is_server_deafened,
          });
        }
      } else if (selfEntry) {
        // F5 recovery: backend still has us in voice (within the 35s orphan
        // grace) but our in-memory state was wiped by the reload. Re-acquire
        // a LiveKit token and resume — other users never saw us leave.
        // Tab-scoped flag check: only the ORIGINAL tab that joined voice should
        // auto-recover. A fresh tab/window must never claim voice just because
        // the backend still remembers the user being in voice from another tab.
        const recoveryAllowed = isVoiceRecoveryAllowed(selfEntry.channel_id);
        if (!recoveryAllowed) return true;
        void (async () => {
          // joinVoiceChannel scopes the token request to activeServerId;
          // jump to the correct server first if different.
          if (selfEntry.server_id) {
            const srvStore = useServerStore.getState();
            if (srvStore.activeServerId !== selfEntry.server_id) {
              srvStore.setActiveServer(selfEntry.server_id);
            }
          }
          // The server kept its mute and deafen for the session being resumed.
          useVoiceStore.setState({
            isServerMuted: selfEntry.is_server_muted,
            isServerDeafened: selfEntry.is_server_deafened,
          });
          // The call this tab was in, by its join id: the server hands it over only if it is still
          // that call, and not one another device took while the tab slept.
          const joinId = voiceRecoveryJoinId();
          const tokenResp = await vs.joinVoiceChannel(
            selfEntry.channel_id,
            undefined,
            joinId ? { joinId, acked: false } : undefined
          );
          if (tokenResp) {
            // A reload is a new app: this join takes the call over from the page it replaced.
            ctx.sendVoiceJoin(selfEntry.channel_id, "join");
          }
        })();
      }
      return true;
    }

    case "voice_server_states_sync": {
      // Visibility changed in one server: replace only its states. No re-assert or recovery here —
      // the user's own channel is always included, and the other servers are untouched.
      const d = msg.d as { server_id: string; states: VoiceState[]; channel_timers?: Record<string, number> };
      useVoiceStore.getState().handleVoiceServerStatesSync(d.server_id, d.states, d.channel_timers ?? {});
      useVoiceStore.getState().pruneWatchesToLiveShares();
      return true;
    }

    case "voice_channel_timer_start": {
      const d = msg.d as { channel_id: string; started_at: number };
      useVoiceStore.getState().handleVoiceChannelTimerStart(d.channel_id, d.started_at);
      return true;
    }

    case "voice_channel_timer_stop": {
      const d = msg.d as { channel_id: string };
      useVoiceStore.getState().handleVoiceChannelTimerStop(d.channel_id);
      // Channel is now empty → ephemeral chat for it is wiped server-side, mirror locally.
      useVoiceMessageStore.getState().wipeChannel(d.channel_id);
      return true;
    }

    case "voice_message_create": {
      const d = msg.d as VoiceMessage;
      const { currentVoiceChannelId, currentVoiceServerId } = useVoiceStore.getState();
      if (currentVoiceChannelId !== d.channel_id) return true;
      useMessageStore.getState().stopTyping(d.channel_id, d.user_id);
      const chat = useVoiceMessageStore.getState();
      const me = useAuthStore.getState().user?.id;
      const notify = me && d.user_id !== me && d.author?.id !== me &&
        !useBlockStore.getState().isBlocked(d.user_id) &&
        !useChannelStore.getState().mutedChannelIds.has(d.channel_id) &&
        !(currentVoiceServerId && useServerStore.getState().isServerMuted(currentVoiceServerId));
      // Check for duplicates before append. An unopened chat keeps only unread IDs.
      const ring = notify && chat.noteArrival(d);
      chat.append(d);
      if (ring) playNotificationSound();
      return true;
    }

    case "voice_message_update": {
      const d = msg.d as VoiceMessage;
      if (useVoiceStore.getState().currentVoiceChannelId !== d.channel_id) return true;
      useVoiceMessageStore.getState().update(d);
      return true;
    }

    case "voice_reaction_update": {
      const d = msg.d as { channel_id: string; message_id: string; reactions: ReactionGroup[] };
      if (useVoiceStore.getState().currentVoiceChannelId !== d.channel_id) return true;
      useVoiceMessageStore.getState().react(d.channel_id, d.message_id, d.reactions);
      return true;
    }

    case "voice_message_delete": {
      const d = msg.d as { id: string; channel_id: string };
      if (useVoiceStore.getState().currentVoiceChannelId !== d.channel_id) return true;
      useVoiceMessageStore.getState().remove(d.channel_id, d.id);
      return true;
    }

    case "voice_force_move": {
      const d = msg.d as { channel_id: string; channel_name?: string; server_id?: string; seq?: number; handover?: boolean };
      // The server sends this to the app in the call only; an older one sends it to every app of the
      // user, and an idle one must not join (followVoiceMove ignores it).
      handleServerVoiceMove(
        { channelId: d.channel_id, serverId: d.server_id, channelName: d.channel_name, seq: d.seq, handover: d.handover },
        (channelId) => ctx.sendVoiceJoin(channelId, reassertIntent())
      );
      return true;
    }

    case "voice_move_fallback": {
      const d = msg.d as { seq: number; channel_id: string; channel_name?: string; server_id?: string };
      handleVoiceMoveFallback(
        { seq: d.seq, channelId: d.channel_id, serverId: d.server_id, channelName: d.channel_name },
        (channelId) => ctx.sendVoiceJoin(channelId, reassertIntent())
      );
      return true;
    }

    case "voice_force_disconnect":
      useVoiceStore.getState().handleForceDisconnect();
      return true;

    case "voice_afk_kick": {
      const afkData = msg.d as { channel_name: string; server_name: string };
      useVoiceStore.getState().handleAFKKick(afkData.channel_name, afkData.server_name);
      return true;
    }

    case "voice_joined": {
      const d = msg.d as { join_id: string; channel_id: string };
      const voice = useVoiceStore.getState();
      voice.acknowledgeVoiceJoin(d.join_id);
      if (d.join_id === voice.voiceJoinId && d.channel_id === voice.currentVoiceChannelId) {
        announceCamera();
        void refreshVoiceChat(d.channel_id);
      }
      return true;
    }

    case "voice_replaced": {
      const d = msg.d as { channel_id?: string } | undefined;
      // An older server named no call; it was always this app's current one.
      const channelId = d?.channel_id ?? useVoiceStore.getState().currentVoiceChannelId;
      if (channelId) useVoiceStore.getState().handleVoiceReplaced(channelId);
      return true;
    }

    default:
      return false;
  }
}
