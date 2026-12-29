/**
 * System-domain WS event handlers.
 * Handles: ready, session revocation, presence, members, roles, servers, friends, blocks, P2P calls, E2EE, badges.
 */

import { recoveryRetry } from "../../utils/recoveryRetry";
import { useChannelStore } from "../../stores/channelStore";
import { useMessageStore } from "../../stores/messageStore";
import { useMemberStore } from "../../stores/memberStore";
import { useVoiceModerationStore } from "../../stores/voiceModerationStore";
import { useRoleStore } from "../../stores/roleStore";
import { refreshVoiceChat } from "./voiceEventHandlers";
import { useVoiceStore } from "../../stores/voiceStore";
import { useServerStore } from "../../stores/serverStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useAuthStore } from "../../stores/authStore";
import { readyGroupCalls, syncGroupCall } from "../../stores/groupCalls";
import { handleCallMoved, readyCallMove } from "../../stores/callMove";
import { joined, useGroupDMStore } from "../../stores/groupDMStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useBlockStore } from "../../stores/blockStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useBadgeStore } from "../../stores/badgeStore";
import { useSoundboardStore } from "../../stores/soundboardStore";
import { useStickerStore } from "../../stores/stickerStore";
import { useJoinRequestStore } from "../../stores/joinRequestStore";
import { conversationsInterrupted, readOpenConversations } from "../../stores/shared/openConversations";
import { useGuideStore } from "../../stores/guideStore";
import { replayVoiceLeave } from "../../stores/shared/voiceLeaveOutbox";
import { reassertIntent } from "../../stores/shared/voiceJoin";
import type {
  WSMessage,
  MemberWithRoles,
  Role,
  Server,
  ServerListItem,
  UserStatus,
  FriendshipWithUser,
  P2PCall,
  SoundboardSound,
  SoundboardPlayEvent,
  VoiceModerationUpdateData,
} from "../../types";
import type { WSHandlerContext } from "./types";

/** Brings every open conversation up to date after a reconnect. */
export async function resyncOpenTabs(): Promise<void> {
  conversationsInterrupted();
  await readOpenConversations();
}

// A ready socket can outlive a transient /me outage. One retry chain belongs
// to that socket and account. A fresh ready or a sign-out retires the old chain.
let cancelRecovery: (() => void) | undefined;

export function stopPendingSendRecovery() {
  cancelRecovery?.();
}

function resumePendingSends(hasServers: boolean) {
  stopPendingSendRecovery();
  const owner = useAuthStore.getState().user?.id;
  if (!owner) return;
  const authRetry = recoveryRetry();
  const listRetry = recoveryRetry();
  let unsubscribeDM: (() => void) | undefined;
  const unsubscribe = useAuthStore.subscribe((state) => {
    if (state.user?.id !== owner) stop();
  });
  function stop() {
    authRetry.cancel();
    listRetry.cancel();
    unsubscribe();
    unsubscribeDM?.();
    if (cancelRecovery === stop) cancelRecovery = undefined;
  }
  cancelRecovery = stop;

  async function confirm() {
    const auth = useAuthStore.getState();
    if (cancelRecovery !== stop || auth.user?.id !== owner) return;
    if (!auth.isSessionConfirmed) {
      try {
        await auth.initialize();
      } catch {
        // A failed attempt never authorizes replay. Retry only while the owner remains.
      }
    }
    if (cancelRecovery !== stop) return;
    const current = useAuthStore.getState();
    if (current.user?.id !== owner) return stop();
    if (!current.isSessionConfirmed) {
      if (!authRetry.schedule(confirm)) stop();
      return;
    }
    if (hasServers) useMessageStore.getState().retryFailedSends();
    // Another list request can supersede the one started by ready. Wait for
    // the winning snapshot, not the first promise to settle.
    function resumeDMs() {
      if (cancelRecovery !== stop) return;
      const session = useAuthStore.getState();
      if (session.user?.id !== owner || !session.isSessionConfirmed) return stop();
      const dm = useDMStore.getState();
      // A manual or newer refresh owns the next result. No parallel timer.
      listRetry.cancel();
      if (dm.isLoading) return;
      if (dm.listFailed || dm.policyPending) {
        // Stay subscribed after exhaustion so a manual refresh can unblock
        // the same queue without waiting for another socket connection.
        if (dm.listRetryable) listRetry.schedule(() => {
          if (cancelRecovery === stop) void useDMStore.getState().fetchChannels();
        });
        return;
      }
      stop();
      dm.retryFailedSends();
    }
    unsubscribeDM = useDMStore.subscribe((next, previous) => {
      if (next.isLoading !== previous.isLoading) resumeDMs();
    });
    resumeDMs();
  }
  void confirm();
}

export async function handleSystemEvent(
  msg: WSMessage,
  ctx: WSHandlerContext,
  setConnectionStatus: (s: "connected" | "connecting" | "disconnected") => void
): Promise<boolean> {
  switch (msg.op) {
    case "heartbeat_ack":
      // Handled inline in useWebSocket (missedHeartbeatsRef reset)
      return true;

    case "session_revoked":
      // Signed out from another device (devices screen, password change). The server already
      // ended the session; tear down now rather than when the next request fails.
      void useAuthStore.getState().forceLogout();
      return true;

    case "group_call_changed":
      if (typeof msg.d === "string") syncGroupCall(msg.d);
      return true;

    case "group_dm_changed":
      if (typeof msg.d === "string") {
        const change = msg.append_only === true ? "append"
          : msg.receipts_only === true ? (msg.thread_only === true ? "thread" : "receipts") : "full";
        useGroupDMStore.getState().changed(msg.d, change);
      }
      return true;

    case "stickers_changed":
      useStickerStore.getState().changed(msg.d as { from: number; to: number });
      return true;

    case "sticker_removed":
      useStickerStore.getState().takenDown((msg.d as { sticker_id: string }).sticker_id);
      return true;

    case "sticker_restored": {
      useStickerStore.getState().putBack((msg.d as { sticker_id: string }).sticker_id);
      // Its picture has a new address, which only the messages tell. No change log covers it: this is no change of theirs.
      conversationsInterrupted();
      void readOpenConversations();
      const groups = useGroupDMStore.getState();
      for (const group of groups.entries) if (joined(group)) groups.changed(group.id);
      return true;
    }

    case "group_dm_sync":
      useGroupDMStore.getState().invalidate();
      return true;

    case "ready": {
      const data = msg.d as {
        session_id: string;
        online_user_ids: string[];
        servers: ServerListItem[];
        muted_server_ids: string[];
        muted_channel_ids: string[];
        pref_status: string;
        voice_ownership?: boolean;
        group_dms?: boolean;
        group_calls?: boolean;
        call_move?: boolean;
        stickers?: boolean;
      };

      // Identifies this connection among the user's other devices — see handleCallAccept.
      useP2PCallStore.getState().setSessionId(data.session_id ?? null);
      // A call we are still in outlived the socket that was carrying it. The server gave it a
      // grace window and is counting down; claim it back before it expires. Must run AFTER
      // setSessionId — the server binds the call to THIS connection.
      readyCallMove(data.call_move === true, data.session_id);
      readyGroupCalls(data.group_calls === true, data.session_id);
      useStickerStore.getState().ready(data.stickers === true);
      useP2PCallStore.getState().resumeCallAfterReconnect();
      if (data.servers) useServerStore.getState().setServersFromReady(data.servers);
      if (data.muted_server_ids) useServerStore.getState().setMutedServersFromReady(data.muted_server_ids);
      if (data.muted_channel_ids) useChannelStore.getState().setMutedChannelsFromReady(data.muted_channel_ids);
      if (data.pref_status) useAuthStore.getState().setManualStatus(data.pref_status as UserStatus);

      useMemberStore.getState().handleReady(data.online_user_ids);
      void useDMStore.getState().fetchChannels("ready");
      useGroupDMStore.getState().ready(data.group_dms === true);
      void resyncOpenTabs();
      // Text that failed while the connection was down goes out again under the nonce it had, so
      // one that did land the first time is not stored twice. Files wait for the user to retry.
      resumePendingSends(Array.isArray(data.servers));
      useReadStateStore.getState().fetchAllUnreadCounts();
      useDMStore.getState().fetchDMSettings();
      useFriendStore.getState().fetchFriends();
      useFriendStore.getState().fetchRequests();
      useBlockStore.getState().fetchBlocked();

      setConnectionStatus("connected");

      // Before anything voice sends: what this server understands of a leave and a join.
      useVoiceStore.getState().setServerVoiceOwnership(data.voice_ownership === true);
      // A leave sent into the socket that just died may never have arrived.
      replayVoiceLeave();

      // Voice re-registration on WS reconnect.
      // LiveKit (WebRTC/UDP) is independent from WS (TCP). A WS blip doesn't
      // take LiveKit down, but the backend's orphan cleanup tracks presence via
      // the Hub (WS). Without re-registering voice_join, the backend removes our
      // voice state after 35s of WS absence — even if LiveKit audio is flowing.
      //
      // Names the call's join; a join the server never acknowledged goes again as one. The server
      // answers a call moved, ended or taken over meanwhile. An SFU drop is VoiceProvider's to heal.
      {
        const previousChannel = useVoiceStore.getState().currentVoiceChannelId;
        if (previousChannel) {
          ctx.sendVoiceJoin(previousChannel, reassertIntent());
          // Legacy servers do not send voice_joined.
          if (!data.voice_ownership || !useVoiceStore.getState().voiceJoinId) void refreshVoiceChat(previousChannel);
        }
      }
      // A reconnect may have missed what the user did elsewhere; the first connect is covered
      // by GuideBootstrap's own load.
      const guide = useGuideStore.getState();
      if (guide.steps && !guide.hidden) void guide.load();
      return true;
    }

    case "presence_update": {
      const data = msg.d as { user_id: string; status: UserStatus; pref_status?: UserStatus };
      useMemberStore.getState().handlePresenceUpdate(data.user_id, data.status);
      // Sidebar friends list filters by status — without this update friends
      // appear stuck online/offline until the Friends tab is reopened.
      useFriendStore.getState().handlePresenceUpdate(data.user_id, data.status);
      const myId = useAuthStore.getState().user?.id;
      if (data.user_id === myId) {
        // The pick rides only on the copy sent to this user's own devices; picked elsewhere, it
        // still drives this device's picker and idle detection. Set first: the visible status wins.
        if (data.pref_status) useAuthStore.getState().setManualStatus(data.pref_status);
        useAuthStore.getState().updateUser({ status: data.status });
      }
      return true;
    }

    case "member_join": {
      const serverId = msg.server_id;
      if (serverId) useMemberStore.getState().handleMemberJoin(serverId, msg.d as MemberWithRoles);
      return true;
    }
    case "voice_moderation_update": {
      useVoiceModerationStore.getState().handleUpdate(msg.d as VoiceModerationUpdateData);
      return true;
    }
    case "member_leave": {
      const serverId = msg.server_id;
      if (serverId) useMemberStore.getState().handleMemberLeave(serverId, (msg.d as { user_id: string }).user_id);
      return true;
    }
    case "member_update": {
      const updatedMember = msg.d as MemberWithRoles;
      const serverId = msg.server_id;
      if (serverId) {
        // Server-scoped update (role change, nickname, etc.)
        useMemberStore.getState().handleMemberUpdate(serverId, updatedMember);
      } else {
        // Profile update (display_name, avatar) — broadcast to all servers.
        // Update every cached server's member list.
        const cached = useMemberStore.getState().membersByServer;
        for (const sid of Object.keys(cached)) {
          useMemberStore.getState().handleMemberUpdate(sid, updatedMember);
        }
      }
      useVoiceStore.getState().updateUserInfo(
        updatedMember.id,
        updatedMember.display_name ?? updatedMember.username,
        updatedMember.avatar_url ?? "",
      );
      const authorPatch = {
        display_name: updatedMember.display_name,
        avatar_url: updatedMember.avatar_url,
      };
      useMessageStore.getState().handleAuthorUpdate(updatedMember.id, authorPatch);
      useDMStore.getState().handleDMAuthorUpdate(updatedMember.id, authorPatch);
      const myUserId = useAuthStore.getState().user?.id;
      if (updatedMember.id === myUserId) {
        useChannelStore.getState().refreshServerChannels(serverId);
      }
      return true;
    }

    // ─── Roles ───
    case "role_create": {
      const serverId = msg.server_id;
      if (!serverId) return true;
      const role = msg.d as Role;
      useMemberStore.getState().handleRoleCreate(serverId, role);
      useRoleStore.getState().handleRoleCreate(serverId, role);
      return true;
    }
    case "role_update": {
      const serverId = msg.server_id;
      if (!serverId) return true;
      const role = msg.d as Role;
      useMemberStore.getState().handleRoleUpdate(serverId, role);
      useRoleStore.getState().handleRoleUpdate(serverId, role);
      useChannelStore.getState().refreshServerChannels(serverId);
      return true;
    }
    case "role_delete": {
      const serverId = msg.server_id;
      if (!serverId) return true;
      const roleId = (msg.d as { id: string }).id;
      useMemberStore.getState().handleRoleDelete(serverId, roleId);
      useRoleStore.getState().handleRoleDelete(serverId, roleId);
      useChannelStore.getState().refreshServerChannels(serverId);
      return true;
    }
    case "roles_reorder": {
      const serverId = msg.server_id;
      if (!serverId) return true;
      const roles = msg.d as Role[];
      useRoleStore.getState().handleRolesReorder(serverId, roles);
      useMemberStore.getState().handleRolesReorder(serverId, roles);
      return true;
    }

    // ─── Servers ───
    case "server_update": {
      const updatedServer = msg.d as Server;
      useServerStore.getState().handleServerUpdate(updatedServer);
      return true;
    }
    case "server_create":
      useServerStore.getState().handleServerCreate(msg.d as ServerListItem);
      return true;
    case "server_delete": {
      const deletedId = (msg.d as { id: string }).id;
      // Only a call in the removed server ends — leaving or being kicked from one server must not
      // hang up a call on another.
      const vs = useVoiceStore.getState();
      if (vs.currentVoiceChannelId && vs.currentVoiceServerId === deletedId) {
        vs.handleForceDisconnect();
      }
      useServerStore.getState().handleServerDelete(deletedId);
      return true;
    }
    case "server_restore":
      // Server was soft-deleted previously and is now restored — re-add to sidebar.
      useServerStore.getState().handleServerCreate(msg.d as ServerListItem);
      return true;
    case "join_request_update": {
      // Pending join-request count changed; only PermApproveMembers holders render it.
      const d = msg.d as { server_id: string; pending_count: number };
      useJoinRequestStore.getState().receiveCount(d.server_id, d.pending_count);
      return true;
    }

    // ─── Friends ───
    case "friend_request_create":
      useFriendStore.getState().handleFriendRequestCreate(msg.d as FriendshipWithUser);
      return true;
    case "friend_request_accept":
      useFriendStore.getState().handleFriendRequestAccept(msg.d as FriendshipWithUser);
      return true;
    case "friend_request_decline":
      useFriendStore.getState().handleFriendRequestDecline(msg.d as { id: string; user_id: string });
      return true;
    case "friend_remove":
      useFriendStore.getState().handleFriendRemove(msg.d as { user_id: string });
      return true;

    // ─── Blocks ───
    case "user_block":
      useBlockStore.getState().handleUserBlock(msg.d as { user_id: string; blocked_user_id: string });
      return true;
    case "user_unblock":
      useBlockStore.getState().handleUserUnblock(msg.d as { user_id: string; unblocked_user_id: string });
      return true;

    // ─── P2P Calls ───
    case "p2p_call_initiate":
      useP2PCallStore.getState().handleCallInitiate(msg.d as P2PCall);
      window.electronAPI?.flashFrame();
      return true;
    case "p2p_call_rung":
      useP2PCallStore.getState().handleCallRung(msg.d as { call_id: string; callkit_device_ids: string[] | null });
      return true;
    case "p2p_call_accept":
      useP2PCallStore.getState().handleCallAccept(msg.d as { call_id: string });
      return true;
    case "p2p_call_decline":
      useP2PCallStore
        .getState()
        .handleCallDecline(msg.d as { call_id: string; reason?: string; declined_by?: string });
      return true;
    case "p2p_call_end":
      useP2PCallStore
        .getState()
        .handleCallEnd(msg.d as { call_id: string; reason?: string; ended_by?: string });
      return true;
    case "p2p_call_adopted":
      useP2PCallStore.getState().handleCallAdopted(msg.d as P2PCall);
      return true;
    case "call_moved":
      handleCallMoved(msg.d as { call_id: string; move_seq: number });
      return true;
    case "p2p_call_busy":
      useP2PCallStore.getState().handleCallBusy(msg.d as { receiver_id: string });
      return true;
    case "p2p_call_error":
      useP2PCallStore.getState().handleCallError(msg.d as { receiver_id: string; reason: string });
      return true;

    // ─── E2EE ───
    case "prekey_low":
      // Prekeys only serve new encrypted conversations, and there are none until MLS.
      return true;
    case "device_list_update":
    case "device_key_change":
      if (useE2EEStore.getState().localDeviceId) useE2EEStore.getState().fetchDevices();
      return true;

    // ─── Badges ───
    case "badge_assign":
      useBadgeStore.getState().handleBadgeAssign(
        msg.d as { user_id: string; user_badge: import("../../types").UserBadge }
      );
      return true;
    case "badge_unassign":
      useBadgeStore.getState().handleBadgeUnassign(msg.d as { user_id: string; badge_id: string });
      return true;

    // ─── Soundboard ───
    case "soundboard_sound_create":
      useSoundboardStore.getState().handleSoundCreate(msg.d as SoundboardSound);
      return true;
    case "soundboard_sound_update":
      useSoundboardStore.getState().handleSoundUpdate(msg.d as SoundboardSound);
      return true;
    case "soundboard_sound_delete":
      useSoundboardStore.getState().handleSoundDelete(msg.d as { id: string; server_id: string });
      return true;
    case "soundboard_play":
      useSoundboardStore.getState().handleSoundPlay(msg.d as SoundboardPlayEvent);
      return true;

    default:
      return false;
  }
}
