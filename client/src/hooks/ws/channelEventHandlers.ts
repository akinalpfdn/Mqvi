/**
 * Channel-domain WS event handlers.
 * Handles: channel CRUD, category CRUD, message CRUD, typing, reactions, pins, permissions.
 */

import { useChannelStore } from "../../stores/channelStore";
import { useMessageStore } from "../../stores/messageStore";
import { useServerStore } from "../../stores/serverStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useAuthStore } from "../../stores/authStore";
import { isAppInForeground } from "../../stores/appFocusStore";
import { isChatEntering } from "../../stores/shared/chatEntrance";
import { useUIStore } from "../../stores/uiStore";
import { useBlockStore } from "../../stores/blockStore";
import { usePinStore } from "../../stores/pinStore";
import { accessMayHaveChanged, changedInBulk, channelSync } from "../../stores/channelSync";
import { useChannelPermissionStore } from "../../stores/channelPermissionStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { decryptChannelMessage } from "../../crypto/channelEncryption";
import * as keyStorage from "../../crypto/keyStorage";
import { playNotificationSound } from "../../utils/sounds";
import { useGuideStore } from "../../stores/guideStore";
import { typingUserOf, type TypingEvent } from "../../stores/shared/messageUtils";
import type {
  WSMessage,
  ChangePosition,
  Channel,
  Category,
  Message,
  ReactionGroup,
  PinnedMessage,
  ChannelPermissionOverride,
} from "../../types";

function hasOpenTab(channelId: string): boolean {
  return Object.values(useUIStore.getState().panels).some((panel) => panel.tabs.some((tab) => tab.channelId === channelId));
}

/**
 * An override may have hidden the channel. Its tab is judged against the channel's own server's tree:
 * tabs stay open across servers, and the server on screen does not hold another server's channels.
 * Older servers name no server; the one on screen is assumed, as before.
 */
function refreshAfterOverrideChange(eventServerId: string | undefined, channelId: string) {
  accessMayHaveChanged(channelId);
  const serverId = eventServerId ?? useServerStore.getState().activeServerId;
  if (!serverId) return;
  const onScreen = serverId === useServerStore.getState().activeServerId;
  if (!onScreen && !hasOpenTab(channelId)) {
    useChannelStore.getState().evictServerCache(serverId);
    return;
  }
  void useChannelStore.getState().fetchChannels(serverId).then(() => {
    const state = useChannelStore.getState();
    const tree = serverId === useServerStore.getState().activeServerId ? state.categories : state.categoriesByServer[serverId];
    if (!tree) return; // never loaded — nothing to judge the tab against
    if (!tree.some((c) => c.channels.some((ch) => ch.id === channelId))) {
      useUIStore.getState().closeTextTabByChannel(channelId);
    }
  });
}

export async function handleChannelEvent(msg: WSMessage): Promise<boolean> {
  switch (msg.op) {
    case "channel_create":
      useChannelStore.getState().refreshServerChannels(msg.server_id);
      return true;
    // Tab-label and voice teardown now live inside the store handlers, so a locally initiated
    // update/delete gets them too instead of waiting for this echo.
    case "channel_update":
      useChannelStore.getState().handleChannelUpdate(msg.d as Channel);
      return true;
    case "channel_delete":
      useChannelStore.getState().handleChannelDelete((msg.d as { id: string }).id, msg.server_id);
      return true;
    case "channel_reorder":
      useChannelStore.getState().refreshServerChannels(msg.server_id);
      return true;

    case "category_create":
      useChannelStore.getState().handleCategoryCreate(msg.d as Category);
      return true;
    case "category_update":
      useChannelStore.getState().handleCategoryUpdate(msg.d as Category);
      return true;
    case "category_delete":
      useChannelStore.getState().handleCategoryDelete((msg.d as { id: string }).id);
      return true;
    case "category_reorder":
      useChannelStore.getState().refreshServerChannels(msg.server_id);
      return true;

    case "message_create": {
      let message = msg.d as Message;
      if (message.user_id === useAuthStore.getState().user?.id) useGuideStore.getState().refreshFor("message");

      const e2eeReady = useE2EEStore.getState().initStatus === "ready";
      if (e2eeReady && message.encryption_version === 1 && message.ciphertext && message.sender_device_id) {
        try {
          const payload = await decryptChannelMessage(
            message.user_id, message.channel_id, message.ciphertext, message.sender_device_id
          );
          message = { ...message, content: payload?.content ?? null, e2ee_file_keys: payload?.file_keys };

          if (payload?.content) {
            keyStorage.cacheDecryptedMessage({
              senderId: message.user_id, messageId: message.id, channelId: message.channel_id, dmChannelId: null,
              content: payload.content, timestamp: new Date(message.created_at).getTime(),
            }).catch(() => {});
          }
        } catch (err) {
          console.error("[useWebSocket] Channel message decryption failed:", err);
          message = { ...message, content: null };
          useE2EEStore.getState().addDecryptionError({
            messageId: message.id, channelId: message.channel_id,
            error: err instanceof Error ? err.message : "Decryption failed", timestamp: Date.now(),
          });
        }
      }

      const msgServerId = message.server_id;
      if (msgServerId) {
        useReadStateStore.getState().registerChannel(message.channel_id, msgServerId);
      }

      useMessageStore.getState().handleMessageCreate(message);

      const currentUserId = useAuthStore.getState().user?.id;
      if (message.author?.id === currentUserId || message.user_id === currentUserId) {
        return true;
      }

      const uiState = useUIStore.getState();
      const panel = uiState.panels[uiState.activePanelId];
      const activeTab = panel?.tabs.find((t) => t.id === panel.activeTabId);
      const isViewingThisChannel =
        activeTab?.type === "text" && activeTab.channelId === message.channel_id &&
        isAppInForeground() && !isChatEntering(message.channel_id);

      if (isViewingThisChannel) {
        if (!uiState.singleConversation) useReadStateStore.getState().markAsRead(message.channel_id, message.id);
      } else {
        // Blocked author: stored (collapsed in the list) but never raises unread, sound, or flash.
        if (useBlockStore.getState().isBlocked(message.user_id)) return true;
        const isServerMuted = msgServerId ? useServerStore.getState().isServerMuted(msgServerId) : false;
        const isChannelMuted = useChannelStore.getState().mutedChannelIds.has(message.channel_id);
        if (!isServerMuted && !isChannelMuted) {
          useReadStateStore.getState().incrementUnread(message.channel_id);
          playNotificationSound();
          window.electronAPI?.flashFrame();
        }
      }
      return true;
    }

    case "message_update": {
      let updatedMsg = msg.d as Message;

      const e2eeReadyForUpdate = useE2EEStore.getState().initStatus === "ready";
      if (e2eeReadyForUpdate && updatedMsg.encryption_version === 1 && updatedMsg.ciphertext && updatedMsg.sender_device_id) {
        try {
          const payload = await decryptChannelMessage(
            updatedMsg.user_id, updatedMsg.channel_id, updatedMsg.ciphertext, updatedMsg.sender_device_id
          );
          updatedMsg = { ...updatedMsg, content: payload?.content ?? null, e2ee_file_keys: payload?.file_keys };

          if (payload?.content) {
            keyStorage.cacheDecryptedMessage({
              senderId: updatedMsg.user_id, messageId: updatedMsg.id, channelId: updatedMsg.channel_id, dmChannelId: null,
              content: payload.content, timestamp: new Date(updatedMsg.created_at).getTime(),
            }).catch(() => {});
          }
        } catch (err) {
          console.error("[useWebSocket] Channel message update decryption failed:", err);
          updatedMsg = { ...updatedMsg, content: null };
        }
      }

      useMessageStore.getState().handleMessageUpdate(updatedMsg);
      return true;
    }

    case "message_delete": {
      const delData = msg.d as { id: string; channel_id: string } & ChangePosition;

      const unreadCount = useReadStateStore.getState().unreadCounts[delData.channel_id] ?? 0;
      if (unreadCount > 0) {
        const { messagesByChannel, arrivedByChannel } = useMessageStore.getState();
        const channelMessages = messagesByChannel[delData.channel_id] ?? arrivedByChannel[delData.channel_id];
        const deletedMsg = channelMessages?.find((m) => m.id === delData.id);
        const myId = useAuthStore.getState().user?.id;
        const isOwnMessage = deletedMsg?.user_id === myId || deletedMsg?.author?.id === myId;
        if (!isOwnMessage) {
          useReadStateStore.getState().decrementUnread(delData.channel_id);
        }
      }

      useMessageStore.getState().handleMessageDelete(delData);
      void keyStorage.removeCachedMessage(delData.id).catch(() => console.warn("[chat] Failed to evict deleted message"));
      return true;
    }

    case "typing_start": {
      const data = msg.d as TypingEvent & { channel_id: string };
      useMessageStore.getState().handleTypingStart(data.channel_id, typingUserOf(data));
      return true;
    }

    // The rows do not show pins, but the change log counts them.
    case "message_pin": {
      const pin = msg.d as PinnedMessage & ChangePosition;
      usePinStore.getState().handleMessagePin(pin);
      channelSync.changed(pin.channel_id, pin, (rows) => rows);
      return true;
    }
    case "message_unpin": {
      const unpin = msg.d as { message_id: string; channel_id: string } & ChangePosition;
      usePinStore.getState().handleMessageUnpin(unpin);
      channelSync.changed(unpin.channel_id, unpin, (rows) => rows);
      return true;
    }

    case "conversation_changed": {
      const data = msg.d as { channel_id?: string; change_seq: number };
      if (!data.channel_id) return false;
      changedInBulk(data.channel_id, data.change_seq);
      return true;
    }

    case "reaction_update": {
      const reactionData = msg.d as {
        message_id: string; channel_id: string; reactions: ReactionGroup[];
        actor_id: string; message_author_id: string; added: boolean;
      } & ChangePosition;
      useMessageStore.getState().handleReactionUpdate(reactionData);

      if (reactionData.added) {
        const myId = useAuthStore.getState().user?.id;
        if (
          reactionData.message_author_id === myId &&
          reactionData.actor_id !== myId &&
          !useBlockStore.getState().isBlocked(reactionData.actor_id)
        ) {
          const uiState = useUIStore.getState();
          const panel = uiState.panels[uiState.activePanelId];
          const activeTab = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
          const isViewingChannel = activeTab?.type === "text" && activeTab.channelId === reactionData.channel_id &&
            isAppInForeground() && !isChatEntering(reactionData.channel_id);
          if (!isViewingChannel) {
            useReadStateStore.getState().incrementUnread(reactionData.channel_id);
            playNotificationSound();
          }
        }
      }
      return true;
    }

    case "channel_permission_update": {
      useChannelPermissionStore.getState().handleOverrideUpdate(msg.d as ChannelPermissionOverride);
      refreshAfterOverrideChange(msg.server_id, (msg.d as ChannelPermissionOverride).channel_id);
      return true;
    }
    case "channel_permission_delete": {
      const cpDel = msg.d as { channel_id: string; role_id: string };
      useChannelPermissionStore.getState().handleOverrideDelete(cpDel.channel_id, cpDel.role_id);
      refreshAfterOverrideChange(msg.server_id, cpDel.channel_id);
      return true;
    }

    default:
      return false;
  }
}
