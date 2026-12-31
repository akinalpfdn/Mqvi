import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import type { JoinedGroup } from "../../api/groupDM";
import { ChatContext, type ChatContextValue } from "../../hooks/useChatContext";
import { usePhoneReply } from "../../hooks/usePhoneReply";
import { groupThread } from "../../stores/groupThread";
import { groupTab } from "../../stores/groupDMStore";
import { stickerFailure } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { isAppInForeground, useAppFocusStore } from "../../stores/appFocusStore";
import { whenChatVisible } from "../../stores/shared/chatEntrance";
import LoadingIndicator from "../shared/LoadingIndicator";
import GroupContent from "./GroupContent";
import { chatRows, groupUser } from "./groupMessages";

export default function GroupChatProvider({ entry, me }: { entry: JoinedGroup; me: string }) {
  const { t } = useTranslation("dm");
  const [thread] = useState(() => groupThread({ id: entry.id, membership_id: entry.membership_id }, me));
  const { group, history, loadingMore, failed } = useStore(thread.store);
  useEffect(() => thread.mount(), [thread]);
  const id = groupTab(entry);
  const draft = usePhoneReply("group", id);
  const [jump, setJump] = useState<string | null>(null);
  const addFilesRef = useRef<((files: File[]) => void) | null>(null);
  const foreground = useAppFocusStore((s) => s.isForeground);
  const rows = useMemo(() => history ? chatRows(history, me, t) : [], [history, me, t]);
  const members = useMemo(() => group?.members.map((m) => ({
    ...groupUser(m.user_id, m), roles: [], effective_permissions: 0,
  })) ?? [], [group]);

  const latest = history?.messages.at(-1);
  const receipt = history?.receipts.find((r) => r.user_id === me);
  const mark = foreground ? receipt?.read_seq : receipt?.delivered_seq;
  const acknowledge = latest && receipt && latest.seq > Math.max(receipt.start_seq, mark ?? 0) ? latest.id : undefined;
  useEffect(() => {
    if (!acknowledge) return;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    async function send() {
      if (stopped || !acknowledge) return;
      const ok = await thread.modify(acknowledge, { kind: "receipt", read: !!foreground && isAppInForeground() });
      if (!ok && !stopped) retry = setTimeout(send, 5000);
    }
    const release = whenChatVisible(id, () => { retry = setTimeout(send, 100); });
    return () => { stopped = true; clearTimeout(retry); release?.(); };
  }, [thread, acknowledge, foreground, id]);

  const notify = useCallback(async (operation: Promise<boolean>) => {
    const ok = await operation;
    if (!ok) useToastStore.getState().addToast("error", t("groupFailed"));
    return ok;
  }, [t]);

  if (!group || !history || !draft) return <div className="no-channel">
    {failed ? <button className="group-action" onClick={() => void thread.load()}>{t("groupRetry")}</button> : <LoadingIndicator />}
  </div>;
  const canPin = group.owner_id === me || group.members.some((m) => m.id === entry.membership_id && m.is_admin);
  const value: ChatContextValue = {
    mode: "group", channelId: id, channelName: group.name, members, participants: members, messages: rows,
    isLoading: false, isLoadingMore: loadingMore, hasMore: history.more, scrollToMessageId: jump, setScrollToMessageId: setJump,
    replyingTo: rows.find((m) => m.id === draft.reply?.id) ?? draft.reply, setReplyingTo: draft.select,
    canSend: true, canManageMessages: canPin, showRoleColors: false, addFilesRef,
    sendTyping: () => {}, sendsInBackground: false,
    sendMessage: (...args) => notify(thread.send(...args)),
    sendSticker: async (sticker, reply, nonce) => {
      const result = await thread.sendSticker(sticker, reply, nonce);
      if (result && !result.success) useToastStore.getState().addToast("error", t(`chat:${stickerFailure(result)}`));
      return !!result?.success;
    },
    editMessage: (message, content) => thread.modify(message, { kind: "edit", content }),
    deleteMessage: (message) => notify(thread.modify(message, { kind: "delete" })),
    toggleReaction: (message, emoji) => {
      const reaction = rows.find((m) => m.id === message)?.reactions.find((r) => r.emoji === emoji);
      void notify(thread.modify(message, { kind: "reaction", emoji, enabled: !reaction?.users.includes(me) }));
    },
    pinMessage: async (message) => { await notify(thread.modify(message, { kind: "pin", enabled: true })); },
    unpinMessage: async (message) => { await notify(thread.modify(message, { kind: "pin", enabled: false })); },
    fetchOlderMessages: () => thread.load(true),
  };
  return <ChatContext.Provider value={value}>
    <GroupContent group={group} entry={entry} me={me} failed={failed} retry={() => void thread.load()} />
  </ChatContext.Provider>;
}
