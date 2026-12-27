/**
 * DM-domain WS event handlers.
 * Handles: DM channel, DM message CRUD, DM typing, DM reactions, DM pins, DM settings.
 */

import { useDMStore } from "../../stores/dmStore";
import { dmSync, receiveEncryptedDM } from "../../stores/dmSync";
import { useBlockStore } from "../../stores/blockStore";
import { useAuthStore } from "../../stores/authStore";
import { isAppInForeground } from "../../stores/appFocusStore";
import { isChatEntering } from "../../stores/shared/chatEntrance";
import { useE2EEStore } from "../../stores/e2eeStore";
import { dmCacheRevision, envelopeHash } from "../../crypto/dmRevision";
import { cacheReceivedDMs, decryptDMMessage, popEditPlaintext, isCacheable } from "../../crypto/dmEncryption";
import { sentPayload } from "../../stores/outboxStore";
import { reportDMDelivered } from "../../stores/shared/dmDeliveryReports";
import * as keyStorage from "../../crypto/keyStorage";
import { playNotificationSound } from "../../utils/sounds";
import type { WSMessage, ChangePosition, DMChannelWithUser, DMMessage, ReactionGroup, DMPeerMarkEvent } from "../../types";
import { typingUserOf, type TypingEvent } from "../../stores/shared/messageUtils";

// History may already have consumed this envelope while the event waited.
// Recheck the stored revision under the same lock before using the ratchet.
async function decodeLiveDM(message: DMMessage, edit: boolean, valid: () => boolean): Promise<DMMessage | undefined> {
  const { id, dm_channel_id: channelId, user_id: sender, ciphertext, sender_device_id: device } = message;
  if (!ciphertext || !device) return message;
  const own = sender === useAuthStore.getState().user?.id;
  const ready = useE2EEStore.getState().initStatus === "ready";
  if (!own && !ready) return { ...message, content: null };
  const local = own && (edit ? popEditPlaintext(id, ciphertext) : sentPayload(message.client_nonce));
  let previousKeys: DMMessage["e2ee_file_keys"];
  try {
    const cached = await keyStorage.getCachedDecryptedMessage(id);
    if (cached) {
      const revision = dmCacheRevision(cached, message);
      if (revision === "unrelated" || revision === "older") return;
      if (!local && revision === "match") {
        return { ...message, content: cached.content, e2ee_file_keys: cached.fileKeys };
      }
      if (edit && cached.dmChannelId === channelId && (cached.senderId === sender || own)) {
        previousKeys = cached.fileKeys;
      }
    }
  } catch (err) {
    console.warn("[ws] DM cache lookup failed", err);
  }
  if ((!local && !ready) || !valid()) return { ...message, content: null };
  try {
    const payload = local || await decryptDMMessage(sender, ciphertext, device);
    if (!payload || !valid()) return { ...message, content: null };
    // Older edit payloads only carried the caption.
    const fileKeys = payload.file_keys ?? (edit ? useDMStore.getState().messagesByChannel[channelId]
      ?.find(m => m.id === id && m.user_id === sender)?.e2ee_file_keys ?? previousKeys : undefined);
    if (local || isCacheable(payload) || fileKeys?.length) {
      await cacheReceivedDMs([{
        editedAt: message.edited_at ?? undefined,
        envelopeHash: envelopeHash(ciphertext), senderId: sender, messageId: id, channelId: "", dmChannelId: channelId,
        content: payload.content, timestamp: Date.parse(message.created_at), fileKeys,
      }], valid);
    }
    return { ...message, content: payload.content, e2ee_file_keys: fileKeys };
  } catch (err) {
    if (!edit && valid()) useE2EEStore.getState().addDecryptionError({
      messageId: id, channelId, error: err instanceof Error ? err.message : "Decryption failed", timestamp: Date.now(),
    });
    return { ...message, content: null };
  }
}

export async function handleDMEvent(msg: WSMessage): Promise<boolean> {
  if (msg.op === "dm_message_create" || msg.op === "dm_message_update") {
    const message = msg.d as DMMessage;
    if (message.encryption_version === 1 && message.ciphertext && message.sender_device_id) {
      await receiveEncryptedDM(message, async valid => {
        const decoded = await decodeLiveDM(message, msg.op === "dm_message_update", valid);
        if (decoded && valid()) applyDMEvent({ ...msg, d: decoded });
      });
      return true;
    }
  }
  return applyDMEvent(msg);
}

function applyDMEvent(msg: WSMessage): boolean {
  switch (msg.op) {
    case "dm_channel_create":
      useDMStore.getState().handleDMChannelCreate(msg.d as DMChannelWithUser);
      return true;
    case "dm_channel_update": {
      const dmChannel = msg.d as DMChannelWithUser;
      useDMStore.getState().handleDMChannelUpdate(dmChannel);
      return true;
    }

    case "dm_message_create": {
      const dmMsg = msg.d as DMMessage;
      const dmCurrentUserId = useAuthStore.getState().user?.id;
      useDMStore.getState().handleDMMessageCreate(dmMsg);

      if (dmMsg.user_id === dmCurrentUserId) return true;

      // It reached this app: the sender's double tick. Whether the conversation is open or not.
      reportDMDelivered(dmMsg.dm_channel_id, dmMsg.id);

      const dmState = useDMStore.getState();
      // The same test DMChat uses to decide the message is READ. Selection alone is not enough:
      // a selected DM in a backgrounded window used to get no badge, no sound and no flash while
      // the server still counted it unread and pushed to the phone — the one conversation the
      // desktop stayed silent about was the one it had open.
      const isLookingAtIt =
        dmMsg.dm_channel_id === dmState.selectedDMId && isAppInForeground() && !isChatEntering(dmMsg.dm_channel_id);

      if (!isLookingAtIt) {
        // The badge still counts a muted conversation — muting silences the interruption, not the
        // fact that something arrived. The count also has to stay, because the server keeps its
        // own and the next channel-list snapshot would paint it straight back.
        dmState.incrementDMUnread(dmMsg.dm_channel_id);

        const isMuted =
          dmState.channels.find((ch) => ch.id === dmMsg.dm_channel_id)?.is_muted ?? false;
        if (!isMuted) {
          playNotificationSound();
          window.electronAPI?.flashFrame();
        }
      }
      // No mark-read here: DMChat's effect fires on the message we just stored and advances the
      // watermark, but only against what actually decrypted. Marking it read here would claim a
      // message that failed to decrypt — the user sees a placeholder, and retracting its push
      // takes it away from the device that might still have shown it.
      return true;
    }

    case "dm_message_update":
      useDMStore.getState().handleDMMessageUpdate(msg.d as DMMessage);
      return true;

    case "dm_message_delete": {
      const dmDelData = msg.d as { id: string; dm_channel_id: string } & ChangePosition;
      const dmState = useDMStore.getState();
      const dmUnread = dmState.dmUnreadCounts[dmDelData.dm_channel_id] ?? 0;
      if (dmUnread > 0) {
        const { messagesByChannel, arrivedByChannel } = dmState;
        const dmMessages = messagesByChannel[dmDelData.dm_channel_id] ?? arrivedByChannel[dmDelData.dm_channel_id];
        const deletedDMMsg = dmMessages?.find((m) => m.id === dmDelData.id);
        const myId = useAuthStore.getState().user?.id;
        // Only when we actually held it. For an unknown message `undefined?.user_id` is
        // not our id either, so the old check decremented the badge when we deleted our OWN
        // message. Not holding it means we cannot tell whose it was, or whether it was even
        // counted — leave the badge alone and let the next server snapshot settle it.
        if (deletedDMMsg && deletedDMMsg.user_id !== myId) {
          dmState.decrementDMUnread(dmDelData.dm_channel_id);
        }
      }
      dmState.handleDMMessageDelete(dmDelData);
      void keyStorage.removeCachedMessage(dmDelData.id).catch(() => console.warn("[dm] Failed to evict deleted message"));
      return true;
    }

    case "dm_reaction_update": {
      const data = msg.d as { dm_message_id: string; dm_channel_id: string; reactions: ReactionGroup[] } & ChangePosition;
      useDMStore.getState().handleDMReactionUpdate(data);
      return true;
    }

    case "dm_typing_start": {
      const data = msg.d as TypingEvent & { dm_channel_id: string };
      if (useBlockStore.getState().isBlocked(data.user_id)) return true;
      useDMStore.getState().handleDMTypingStart(data.dm_channel_id, typingUserOf(data));
      return true;
    }

    case "dm_message_pin":
      useDMStore.getState().handleDMMessagePin(msg.d as { dm_channel_id: string; message: DMMessage } & ChangePosition);
      return true;
    case "dm_message_unpin":
      useDMStore.getState().handleDMMessageUnpin(msg.d as { dm_channel_id: string; message_id: string } & ChangePosition);
      return true;

    case "conversation_changed": {
      const data = msg.d as { dm_channel_id?: string; change_seq: number };
      if (!data.dm_channel_id) return false;
      dmSync.hinted(data.dm_channel_id, data.change_seq);
      // The log does not tell the unread count, nor the preview of a DM whose rows are not held.
      void useDMStore.getState().fetchChannels();
      return true;
    }

    case "dm_settings_update":
      useDMStore.getState().handleDMSettingsUpdate(msg.d as { dm_channel_id: string; action: string });
      return true;

    case "dm_delivered":
      useDMStore.getState().handleDMDelivered(msg.d as DMPeerMarkEvent);
      return true;

    case "dm_read_receipt":
      useDMStore.getState().handleDMReadReceipt(msg.d as DMPeerMarkEvent);
      return true;

    // Read on another of our own devices — clear the badge and pull back the notification.
    case "dm_read":
      useDMStore.getState().handleDMRead(msg.d as { dm_channel_id: string; unread_count: number });
      return true;

    case "dm_channel_status_change": {
      const statusData = msg.d as { dm_channel_id: string; status: "accepted" | "pending"; initiated_by: string | null };
      useDMStore.getState().handleDMChannelStatusChange(statusData);
      return true;
    }
    case "dm_request_accept":
      useDMStore.getState().handleDMRequestAccept(msg.d as { dm_channel_id: string });
      return true;
    case "dm_request_decline":
      useDMStore.getState().handleDMRequestDecline(msg.d as { dm_channel_id: string });
      return true;

    default:
      return false;
  }
}
