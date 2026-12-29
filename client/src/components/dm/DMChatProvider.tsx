/** DMChatProvider — Maps DM store to ChatContext (no roles/permissions in DMs). */

import { useEffect, useMemo, useCallback, useRef, type ReactNode } from "react";
import { usePhoneReply } from "../../hooks/usePhoneReply";
import { useShownMessages } from "../../hooks/useShownMessages";
import { ChatContext, TypingProvider, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { useDMStore } from "../../stores/dmStore";
import type { UploadOptions } from "../../api/client";
import { noteConversationOpened } from "../../cache/conversationCache";
import type { DMMessage, MemberWithRoles, Sticker, User } from "../../types";
import type { TypingUser } from "../../stores/shared/messageUtils";

const EMPTY_MEMBERS: MemberWithRoles[] = [];
const EMPTY_TYPING: TypingUser[] = [];

type DMChatProviderProps = {
  channelId: string;
  channelName: string;
  otherUser: User | null;
  sendDMTyping: (dmChannelId: string) => void;
  children: ReactNode;
};

function DMChatProvider({
  channelId,
  channelName,
  otherUser,
  sendDMTyping: sendDMTypingProp,
  children,
}: DMChatProviderProps) {
  // ─── Store selectors ───
  const history = useDMStore((s) => s.messagesByChannel[channelId]);
  const arrived = useDMStore((s) => s.arrivedByChannel[channelId]);
  const messages = useShownMessages(history, arrived);
  const isLoading = useDMStore((s) => !!s.loadingByChannel[channelId]);
  const isLoadingMore = useDMStore((s) => !!s.loadingMoreByChannel[channelId]);
  const loadFailed = useDMStore((s) => !!s.failedByChannel[channelId]);
  const hasMore = useDMStore((s) =>
    channelId ? s.hasMoreByChannel[channelId] ?? false : false
  );
  const phoneReply = usePhoneReply("dm", channelId);
  const desktopReply = useDMStore((s) => s.replyingTo?.dm_channel_id === channelId ? s.replyingTo : null);
  const pending = useDMStore((s) => s.channels.some((ch) => ch.id === channelId && ch.status === "pending"));
  const canSend = !pending && !otherUser?.deleted_at;
  const replyingTo = phoneReply ? phoneReply.reply : desktopReply;
  const scrollToMessageId = useDMStore((s) => s.scrollToMessageId);
  const typingUsers = useDMStore((s) =>
    channelId ? s.typingUsers[channelId] ?? EMPTY_TYPING : EMPTY_TYPING
  );

  const storeSetReplyingTo = useDMStore((s) => s.setReplyingTo);
  const storeSetScrollToMessageId = useDMStore((s) => s.setScrollToMessageId);
  const storeSendMessage = useDMStore((s) => s.sendMessage);
  const storeSendSticker = useDMStore((s) => s.sendSticker);
  const plaintext = useDMStore((s) => s.channels.some((ch) => ch.id === channelId && ch.e2ee_enabled === false));
  const retryPending = useDMStore((s) => s.retryPending);
  const discardPending = useDMStore((s) => s.discardPending);
  const storeEditMessage = useDMStore((s) => s.editMessage);
  const storeDeleteMessage = useDMStore((s) => s.deleteMessage);
  const storeToggleReaction = useDMStore((s) => s.toggleReaction);
  const storeFetchMessages = useDMStore((s) => s.fetchMessages);
  const storeFetchOlderMessages = useDMStore((s) => s.fetchOlderMessages);
  const storePinMessage = useDMStore((s) => s.pinMessage);
  const storeUnpinMessage = useDMStore((s) => s.unpinMessage);

  // Opening a DM makes it the most recent cached conversation.
  useEffect(() => {
    if (channelId) noteConversationOpened({ kind: "dm", id: channelId });
  }, [channelId]);

  // ─── File drop ref — forwards files from drag-drop to MessageInput ───
  const addFilesRef = useRef<((files: File[]) => void) | null>(null);

  // ─── Actions (stable refs) ───
  const sendMessage = useCallback(
    (content: string, files?: File[], replyToId?: string, upload?: UploadOptions) =>
      storeSendMessage(channelId, content, files, replyToId, upload),
    [channelId, storeSendMessage]
  );

  const sendSticker = useCallback(
    (sticker: Sticker, replyToId?: string) => storeSendSticker(channelId, sticker, replyToId),
    [channelId, storeSendSticker]
  );

  const editMessage = useCallback(
    (id: string, content: string) => storeEditMessage(id, content),
    [storeEditMessage]
  );

  const deleteMessage = useCallback(
    (id: string) => storeDeleteMessage(id),
    [storeDeleteMessage]
  );

  const fetchMessages = useCallback(
    () => storeFetchMessages(channelId),
    [channelId, storeFetchMessages]
  );

  const fetchOlderMessages = useCallback(
    () => storeFetchOlderMessages(channelId),
    [channelId, storeFetchOlderMessages]
  );

  const toggleReaction = useCallback(
    (messageId: string, emoji: string) =>
      storeToggleReaction(messageId, channelId, emoji),
    [channelId, storeToggleReaction]
  );

  const setDesktopReply = useCallback(
    (msg: ChatMessage | null) => {
      // Safe cast — runtime object is already a DMMessage
      storeSetReplyingTo(msg as DMMessage | null);
    },
    [storeSetReplyingTo]
  );

  const setReplyingTo = phoneReply?.select ?? setDesktopReply;
  const setScrollToMessageId = useCallback(
    (id: string | null) => storeSetScrollToMessageId(id),
    [storeSetScrollToMessageId]
  );

  const sendTyping = useCallback(
    () => sendDMTypingProp(channelId),
    [channelId, sendDMTypingProp]
  );

  const pinMessage = useCallback(
    async (messageId: string) => {
      await storePinMessage(channelId, messageId);
    },
    [channelId, storePinMessage]
  );

  const unpinMessage = useCallback(
    async (messageId: string) => {
      await storeUnpinMessage(channelId, messageId);
    },
    [channelId, storeUnpinMessage]
  );

  const members = useMemo<MemberWithRoles[]>(
    () => otherUser
      ? [{
          id: otherUser.id,
          username: otherUser.username,
          display_name: otherUser.display_name,
          avatar_url: otherUser.avatar_url,
          status: otherUser.status,
          custom_status: otherUser.custom_status,
          created_at: otherUser.created_at,
          // Carry deleted state so downstream consumers (mention autocomplete,
          // message author lookup) render "[deleted user]" instead of raw username.
          deleted_at: otherUser.deleted_at,
          is_hard_deleted: otherUser.is_hard_deleted,
          roles: [],
          effective_permissions: 0,
        }]
      : EMPTY_MEMBERS,
    [otherUser]
  );

  // ─── Context Value (memoized) ───
  const value: ChatContextValue = useMemo(
    () => ({
      mode: "dm" as const,
      channelId,
      channelName,
      messages,
      isLoading,
      isLoadingMore,
      hasMore,
      loadFailed,
      replyingTo,
      scrollToMessageId,
      sendMessage,
      sendSticker: plaintext ? sendSticker : undefined,
      sendsInBackground: true,
      retryPending,
      discardPending,
      editMessage,
      deleteMessage,
      fetchMessages,
      fetchOlderMessages,
      toggleReaction,
      setReplyingTo,
      setScrollToMessageId,
      sendTyping,
      pinMessage,
      unpinMessage,
      canSend,
      canManageMessages: true,
      showRoleColors: false,
      members,
      addFilesRef,
    }),
    [
      channelId, channelName, messages, isLoading, isLoadingMore, hasMore, loadFailed,
      replyingTo, scrollToMessageId,
      sendMessage, sendSticker, plaintext, retryPending, discardPending, editMessage, deleteMessage, fetchMessages, fetchOlderMessages,
      toggleReaction, setReplyingTo, setScrollToMessageId, sendTyping,
      pinMessage, unpinMessage, canSend, members, addFilesRef,
    ]
  );

  // Same shape as ChannelChatProvider: typing gets its own provider so `value` stays stable.
  return (
    <ChatContext.Provider value={value}>
      <TypingProvider value={typingUsers}>{children}</TypingProvider>
    </ChatContext.Provider>
  );
}

export default DMChatProvider;
