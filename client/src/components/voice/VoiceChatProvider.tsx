/** Adapt the current voice session to the shared chat, without persistent drafts, pins or outbox. */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChatContext, TypingProvider, type ChatContextValue } from "../../hooks/useChatContext";
import { loadVoiceHistory, useVoiceMessageStore, voiceChatMessage } from "../../stores/voiceMessageStore";
import { usePhoneReply } from "../../hooks/usePhoneReply";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useToastStore } from "../../stores/toastStore";
import { setVoiceReaction } from "../../api/voiceMessages";
import type { MemberWithRoles, VoiceMessage } from "../../types";

const EMPTY_VOICE: VoiceMessage[] = [];
const EMPTY_MEMBERS: MemberWithRoles[] = [];
const EMPTY_TYPING: string[] = [];

type Props = { channelId: string; channelName: string; children: ReactNode };

export default function VoiceChatProvider({ channelId, channelName, children }: Props) {
  const { t } = useTranslation("chat");
  const raw = useVoiceMessageStore((s) => s.messagesByChannel[channelId] ?? EMPTY_VOICE);
  const session = useVoiceMessageStore((s) => s.sessions[channelId]);
  const serverId = useVoiceStore((s) => s.currentVoiceServerId ?? undefined);
  const states = useVoiceStore((s) => s.voiceStates[channelId]);
  const all = useMemberStore((s) => serverId ? s.membersByServer[serverId] : undefined);
  const members = useMemo(() => {
    if (!all || !states) return EMPTY_MEMBERS;
    const ids = new Set(states.map((s) => s.user_id));
    return all.filter((member) => ids.has(member.id));
  }, [all, states]);
  const typing = useMessageStore((s) => s.typingUsers[channelId] ?? EMPTY_TYPING);
  const lastTyping = useRef(0);
  const addFilesRef = useRef<((files: File[]) => void) | null>(null);
  const phoneReply = usePhoneReply("voice", channelId);
  const [desktopReply, setDesktopReply] = useState<string | null>(null);
  const draftReply = phoneReply?.reply;
  const setPhoneReply = phoneReply?.select;
  const [target, setTarget] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const messages = useMemo(() => raw.map(voiceChatMessage), [raw]);

  const failure = useCallback(() => useToastStore.getState().addToast("error", t("voiceChatFailed")), [t]);
  const fetchMessages = useCallback(async () => {
    const ok = await useVoiceMessageStore.getState().load(channelId);
    if (!ok && useVoiceMessageStore.getState().sessions[channelId]) failure();
    setLoading(false);
  }, [channelId, failure]);
  const fetchOlderMessages = useCallback(async () => {
    if (!await useVoiceMessageStore.getState().load(channelId, true)) failure();
  }, [channelId, failure]);

  const jump = useCallback(async (id: string | null) => {
    if (id && !await loadVoiceHistory(channelId, id)) return;
    setTarget(id);
  }, [channelId]);

  const toggleReaction = useCallback(async (id: string, emoji: string) => {
    const store = useVoiceMessageStore.getState();
    const userId = useAuthStore.getState().user?.id;
    const entry = store.messagesByChannel[channelId]?.find((m) => m.id === id);
    const current = store.sessions[channelId];
    if (!entry || !userId || !current?.interactive) return;
    const active = !entry.reactions?.some((g) => g.emoji === emoji && g.users.includes(userId));
    const res = await setVoiceReaction(channelId, id, emoji, active);
    const latest = useVoiceMessageStore.getState();
    if (latest.sessions[channelId]?.identity !== current.identity) return;
    if (!res.success || !res.data) return failure();
    // If a live reaction arrived in the meantime, prefer the socket's ordered updates.
    if (latest.messagesByChannel[channelId]?.find((m) => m.id === id)?.reactions === entry.reactions) {
      latest.react(channelId, id, res.data);
    }
  }, [channelId, failure]);

  const value = useMemo<ChatContextValue>(() => ({
    mode: "voice", channelId, channelName, serverId, members, messages, addFilesRef,
    isLoading: loading, isLoadingMore: !loading && !!session?.loading, hasMore: !!session?.before,
    replyingTo: setPhoneReply ? draftReply ?? null : messages.find((m) => m.id === desktopReply) ?? null,
    setReplyingTo: setPhoneReply ?? ((msg) => setDesktopReply(msg?.id ?? null)),
    scrollToMessageId: target, setScrollToMessageId: jump,
    fetchMessages, fetchOlderMessages, toggleReaction,
    supportsRepliesAndReactions: !!session?.interactive,
    sendMessage: async (content, files, reply, upload) => {
      const ok = await useVoiceMessageStore.getState().send(channelId, content, files, upload, reply);
      if (!ok && !upload?.signal?.aborted) useToastStore.getState().addToast("error", t("sendFailed"));
      return ok;
    },
    editMessage: (id, content) => useVoiceMessageStore.getState().edit(channelId, id, content),
    deleteMessage: (id) => useVoiceMessageStore.getState().del(channelId, id),
    sendTyping: () => {
      if (!session?.interactive || Date.now() - lastTyping.current < 3000) return;
      lastTyping.current = Date.now();
      useVoiceStore.getState()._wsSend?.("voice_typing", { channel_id: channelId });
    },
    sendsInBackground: false, retryPending: () => {}, discardPending: () => {},
    pinMessage: async () => {}, unpinMessage: async () => {}, isMessagePinned: () => false,
    canSend: true, canManageMessages: !!session?.canManage, showRoleColors: true,
  }), [channelId, channelName, serverId, members, messages, loading, session, draftReply, setPhoneReply, desktopReply, target, jump,
    fetchMessages, fetchOlderMessages, toggleReaction, t]);

  return (
    <ChatContext.Provider value={value}>
      <TypingProvider value={typing}>{children}</TypingProvider>
    </ChatContext.Provider>
  );
}
