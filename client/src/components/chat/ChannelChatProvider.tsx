/** ChannelChatProvider — Maps channel stores (message, pin, member) to ChatContext. */

import { useEffect, useMemo, useCallback, useRef, type ReactNode } from "react";
import { usePhoneReply } from "../../hooks/usePhoneReply";
import { useShownMessages } from "../../hooks/useShownMessages";
import { ChatContext, TypingProvider, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { useMessageStore } from "../../stores/messageStore";
import type { UploadOptions } from "../../api/client";
import { usePinStore } from "../../stores/pinStore";
import { useMemberStore } from "../../stores/memberStore";
import { selectServerE2EE, useServerStore } from "../../stores/serverStore";
import { useAuthStore } from "../../stores/authStore";
import { useChannelPermissions } from "../../hooks/useChannelPermissions";
import { hasPermission, Permissions } from "../../utils/permissions";
import { noteConversationOpened } from "../../cache/conversationCache";
import type { Message, MemberWithRoles, Sticker } from "../../types";
import type { TypingUser } from "../../stores/shared/messageUtils";

const EMPTY_TYPING: TypingUser[] = [];
const EMPTY_MEMBERS: MemberWithRoles[] = [];

type ChannelChatProviderProps = {
  channelId: string;
  channelName: string;
  serverId?: string;
  sendTyping: (channelId: string) => void;
  children: ReactNode;
};

function ChannelChatProvider({
  channelId,
  channelName,
  serverId: explicitServerId,
  sendTyping: sendTypingProp,
  children,
}: ChannelChatProviderProps) {
  // ─── Store selectors ───
  const history = useMessageStore((s) => s.messagesByChannel[channelId]);
  const arrived = useMessageStore((s) => s.arrivedByChannel[channelId]);
  const messages = useShownMessages(history, arrived);
  const isLoading = useMessageStore((s) => !!s.loadingByChannel[channelId]);
  const isLoadingMore = useMessageStore((s) => !!s.loadingMoreByChannel[channelId]);
  const loadFailed = useMessageStore((s) => !!s.failedByChannel[channelId]);
  const hasMore = useMessageStore((s) =>
    channelId ? s.hasMoreByChannel[channelId] ?? false : false
  );
  const phoneReply = usePhoneReply("channel", channelId);
  const desktopReply = useMessageStore((s) => s.replyingTo?.channel_id === channelId ? s.replyingTo : null) as ChatMessage | null;
  const replyingTo = phoneReply ? phoneReply.reply : desktopReply;
  const scrollToMessageId = useMessageStore((s) => s.scrollToMessageId);
  const typingUsers = useMessageStore((s) =>
    channelId ? s.typingUsers[channelId] ?? EMPTY_TYPING : EMPTY_TYPING
  );

  const storeSetReplyingTo = useMessageStore((s) => s.setReplyingTo);
  const storeSetScrollToMessageId = useMessageStore((s) => s.setScrollToMessageId);
  const storeSendMessage = useMessageStore((s) => s.sendMessage);
  const storeSendSticker = useMessageStore((s) => s.sendSticker);
  const retryPending = useMessageStore((s) => s.retryPending);
  const discardPending = useMessageStore((s) => s.discardPending);
  const storeEditMessage = useMessageStore((s) => s.editMessage);
  const storeDeleteMessage = useMessageStore((s) => s.deleteMessage);
  const storeToggleReaction = useMessageStore((s) => s.toggleReaction);
  const storeFetchMessages = useMessageStore((s) => s.fetchMessages);
  const storeFetchOlderMessages = useMessageStore((s) => s.fetchOlderMessages);

  const pinAction = usePinStore((s) => s.pin);
  const unpinAction = usePinStore((s) => s.unpin);
  const channelPins = usePinStore((s) => s.pins[channelId]);

  const activeServerId = useServerStore((s) => s.activeServerId);
  const targetServerId = explicitServerId ?? activeServerId;
  const plaintext = useServerStore((s) => !!targetServerId && selectServerE2EE(targetServerId)(s) === false);
  const membersByServer = useMemberStore((s) => s.membersByServer);
  const members = targetServerId ? (membersByServer[targetServerId] ?? EMPTY_MEMBERS) : EMPTY_MEMBERS;
  const currentUser = useAuthStore((s) => s.user);
  const { hasChannelPerm } = useChannelPermissions(channelId);

  // Opening a channel makes it the most recent cached conversation.
  useEffect(() => {
    if (channelId && targetServerId) noteConversationOpened({ kind: "channel", id: channelId, serverId: targetServerId });
  }, [channelId, targetServerId]);

  // ─── File drop ref — forwards drag-drop files from ChatArea to MessageInput ───
  const addFilesRef = useRef<((files: File[]) => void) | null>(null);

  // ─── Permission calculation ───
  const canSend = hasChannelPerm(Permissions.SendMessages);
  const currentMember = members.find((m) => m.id === currentUser?.id);
  const canManageMessages = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.ManageMessages)
    : false;

  // ─── Actions (stable refs) ───
  /** The one the message is written for: it can go when another server is open. */
  const sendServerId = targetServerId ?? undefined;
  const sendMessage = useCallback(
    (content: string, files?: File[], replyToId?: string, upload?: UploadOptions) =>
      storeSendMessage(channelId, content, files, replyToId, sendServerId, upload),
    [channelId, storeSendMessage, sendServerId]
  );

  const sendSticker = useCallback(
    (sticker: Sticker, replyToId?: string) => storeSendSticker(channelId, sticker, replyToId, sendServerId),
    [channelId, storeSendSticker, sendServerId]
  );

  const editMessage = useCallback(
    (id: string, content: string) => storeEditMessage(id, content, explicitServerId),
    [storeEditMessage, explicitServerId]
  );

  const deleteMessage = useCallback(
    (id: string) => storeDeleteMessage(id, explicitServerId),
    [storeDeleteMessage, explicitServerId]
  );

  const fetchMessages = useCallback(
    () => storeFetchMessages(channelId, explicitServerId),
    [channelId, storeFetchMessages, explicitServerId]
  );

  const fetchOlderMessages = useCallback(
    () => storeFetchOlderMessages(channelId, explicitServerId),
    [channelId, storeFetchOlderMessages, explicitServerId]
  );

  const toggleReaction = useCallback(
    (messageId: string, emoji: string) =>
      storeToggleReaction(messageId, channelId, emoji, explicitServerId),
    [channelId, storeToggleReaction, explicitServerId]
  );

  const setDesktopReply = useCallback(
    (msg: ChatMessage | null) => {
      // Safe cast: runtime object is already a Message, just typed as ChatMessage
      storeSetReplyingTo(msg as Message | null);
    },
    [storeSetReplyingTo]
  );

  const setReplyingTo = phoneReply?.select ?? setDesktopReply;
  const setScrollToMessageId = useCallback(
    (id: string | null) => storeSetScrollToMessageId(id),
    [storeSetScrollToMessageId]
  );

  const sendTyping = useCallback(
    () => sendTypingProp(channelId),
    [channelId, sendTypingProp]
  );

  const pinMessage = useCallback(
    async (messageId: string) => {
      await pinAction(channelId, messageId, explicitServerId);
    },
    [channelId, pinAction, explicitServerId]
  );

  const unpinMessage = useCallback(
    async (messageId: string) => {
      await unpinAction(channelId, messageId, explicitServerId);
    },
    [channelId, unpinAction, explicitServerId]
  );

  const pinnedIds = useMemo(
    () => new Set((channelPins ?? []).map((p) => p.message_id)),
    [channelPins]
  );

  const isMessagePinned = useCallback(
    (messageId: string) => pinnedIds.has(messageId),
    [pinnedIds]
  );

  // ─── Context Value (memoized) ───
  const value: ChatContextValue = useMemo(
    () => ({
      mode: "channel" as const,
      channelId,
      channelName,
      serverId: explicitServerId,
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
      isMessagePinned,
      canSend,
      canManageMessages,
      showRoleColors: true,
      members,
      addFilesRef,
    }),
    [
      channelId, channelName, explicitServerId, messages, isLoading, isLoadingMore, hasMore, loadFailed,
      replyingTo, scrollToMessageId,
      sendMessage, sendSticker, plaintext, retryPending, discardPending, editMessage, deleteMessage, fetchMessages, fetchOlderMessages,
      toggleReaction, setReplyingTo, setScrollToMessageId, sendTyping,
      pinMessage, unpinMessage, isMessagePinned,
      canSend, canManageMessages, members, addFilesRef,
    ]
  );

  // Nested, not merged: typingUsers changes on every keystroke in the channel, and `value` must
  // stay referentially stable across those changes or every message row re-renders with it.
  return (
    <ChatContext.Provider value={value}>
      <TypingProvider value={typingUsers}>{children}</TypingProvider>
    </ChatContext.Provider>
  );
}

export default ChannelChatProvider;
