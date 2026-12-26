/** Adapt the current voice session to the shared chat, without persistent drafts, pins or outbox. */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChatContext, TypingProvider, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { loadVoiceHistory, useVoiceMessageStore, voiceChatMessage } from "../../stores/voiceMessageStore";
import { usePhoneReply } from "../../hooks/usePhoneReply";
import { useVoiceStore } from "../../stores/voiceStore";
import { useMembersForServer } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useToastStore } from "../../stores/toastStore";
import type { MemberWithRoles, VoiceMessage } from "../../types";
import type { TypingUser } from "../../stores/shared/messageUtils";

const EMPTY_VOICE: VoiceMessage[] = [];
const EMPTY_MEMBERS: MemberWithRoles[] = [];
const EMPTY_TYPING: TypingUser[] = [];

type Props = { channelId: string; channelName: string; children: ReactNode };

export default function VoiceChatProvider({ channelId, channelName, children }: Props) {
  const { t } = useTranslation("chat");
  const raw = useVoiceMessageStore((s) => s.messagesByChannel[channelId] ?? EMPTY_VOICE);
  const session = useVoiceMessageStore((s) => s.sessions[channelId]);
  const serverId = useVoiceStore((s) => s.currentVoiceServerId ?? undefined);
  const states = useVoiceStore((s) => s.voiceStates[channelId]);
  // Everyone on the server: a mentioned person can leave the channel and keeps their name.
  const members = useMembersForServer(serverId);
  const participants = useMemo(() => {
    if (!states) return EMPTY_MEMBERS;
    const ids = new Set(states.map((s) => s.user_id));
    return members.filter((member) => ids.has(member.id));
  }, [members, states]);
  const typing = useMessageStore((s) => s.typingUsers[channelId] ?? EMPTY_TYPING);
  const lastTyping = useRef(0);
  const addFilesRef = useRef<((files: File[]) => void) | null>(null);
  const phoneReply = usePhoneReply("voice", channelId);
  const [desktopReply, setDesktopReply] = useState<string | null>(null);
  const draftReply = phoneReply?.reply;
  const setPhoneReply = phoneReply?.select;
  const [target, setTarget] = useState<string | null>(null);
  const loading = !session?.ready && (!session || !!session.loading);
  const messages = useMemo(() => raw.map(voiceChatMessage), [raw]);

  const failure = useCallback(() => useToastStore.getState().addToast("error", t("voiceChatFailed")), [t]);
  const fetchOlderMessages = useCallback<ChatContextValue["fetchOlderMessages"]>(async () => {
    const store = useVoiceMessageStore.getState;
    const session = store().sessions[channelId];
    if (!session?.before) return "skipped";
    const loaded = await store().load(channelId, true);
    if (session.identity !== store().sessions[channelId]?.identity) return "skipped";
    return loaded ? "loaded" : "failed";
  }, [channelId]);

  const jump = useCallback(async (id: string | null) => {
    if (id && !setPhoneReply && !await loadVoiceHistory(channelId, id)) return;
    setTarget(id);
  }, [channelId, setPhoneReply]);

  const toggleReaction = useCallback(async (id: string, emoji: string) => {
    if (!await useVoiceMessageStore.getState().toggleReaction(channelId, id, emoji)) failure();
  }, [channelId, failure]);

  const selectReply = useCallback((msg: ChatMessage | null) => setDesktopReply(msg?.id ?? null), []);
  const editMessage = useCallback((id: string, content: string) =>
    useVoiceMessageStore.getState().edit(channelId, id, content), [channelId]);
  const deleteMessage = useCallback((id: string) => useVoiceMessageStore.getState().del(channelId, id), [channelId]);
  const value = useMemo<ChatContextValue>(() => ({
    mode: "voice", channelId, channelName, serverId, members, participants, messages, addFilesRef,
    isLoading: loading, isLoadingMore: !loading && !!session?.loading, hasMore: !!session?.before,
    replyingTo: setPhoneReply ? draftReply ?? null : messages.find((m) => m.id === desktopReply) ?? null,
    setReplyingTo: setPhoneReply ?? selectReply,
    scrollToMessageId: target, setScrollToMessageId: jump,
    fetchOlderMessages, toggleReaction,
    supportsRepliesAndReactions: !!session?.interactive,
    sendMessage: async (content, files, reply, upload) => {
      const ok = await useVoiceMessageStore.getState().send(channelId, content, files, upload, reply);
      if (!ok && !upload?.signal?.aborted) useToastStore.getState().addToast("error", t("sendFailed"));
      return ok;
    },
    editMessage, deleteMessage,
    sendTyping: () => {
      if (!session?.interactive || Date.now() - lastTyping.current < 3000) return;
      lastTyping.current = Date.now();
      useVoiceStore.getState()._wsSend?.("voice_typing", { channel_id: channelId });
    },
    sendsInBackground: false,
    canSend: !!session?.ready, canManageMessages: !!session?.canManage, showRoleColors: true,
  }), [channelId, channelName, serverId, members, participants, messages, loading, session, draftReply, setPhoneReply, desktopReply, target, jump,
    fetchOlderMessages, toggleReaction, t, editMessage, deleteMessage, selectReply]);

  return (
    <ChatContext.Provider value={value}>
      <TypingProvider value={typing}>{children}</TypingProvider>
    </ChatContext.Provider>
  );
}
