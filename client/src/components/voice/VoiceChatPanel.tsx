/** One chat surface, beside the room on desktop and over it on phones. */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackPriority } from "../../utils/backStack";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useChatContext } from "../../hooks/useChatContext";
import { useFileDrop } from "../../hooks/useFileDrop";
import { useRolesForServer } from "../../stores/roleStore";
import { useBlockStore } from "../../stores/blockStore";
import { loadVoiceHistory, useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { mentionsToText } from "../../utils/mentions";
import MessageList from "../chat/MessageList";
import MessageInput from "../chat/MessageInput";
import MessageSearch from "../chat/MessageSearch";
import TypingIndicator from "../chat/TypingIndicator";
import FileDropOverlay from "../shared/FileDropOverlay";
import VoiceChatProvider from "./VoiceChatProvider";

type Props = { mobile: boolean; channelId: string; channelName: string; onClose: () => void };

export default function VoiceChatPanel({ mobile, channelId, channelName, onClose }: Props) {
  useBackHandler(onClose, mobile, BackPriority.VoiceChat);
  return (
    <div className={mobile ? "vr-mobile-chat" : "voice-room-chat"}
      role={mobile ? "dialog" : "region"} aria-label={channelName}>
      <VoiceChatProvider channelId={channelId} channelName={channelName}>
        <Conversation onClose={onClose} />
      </VoiceChatProvider>
    </div>
  );
}

function Conversation({ onClose }: Pick<Props, "onClose">) {
  const { t } = useTranslation("chat");
  const { channelId, channelName, addFilesRef, setScrollToMessageId, members, serverId } = useChatContext();
  const [search, setSearch] = useState<string | null>(null);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const { isDragging, dragHandlers } = useFileDrop((files) => addFilesRef.current?.(files));
  const roles = useRolesForServer(serverId);
  const format = useCallback((text: string) => mentionsToText(text, members, roles), [members, roles]);
  const searchSession = useCallback(async (query: string, limit: number, offset: number) => {
    if (!await loadVoiceHistory(channelId)) return null;
    const term = query.toLowerCase();
    const messages = useVoiceMessageStore.getState().messagesByChannel[channelId] ?? [];
    const hits = messages.filter((msg) => !blocked.includes(msg.user_id) &&
      msg.content && format(msg.content).toLowerCase().includes(term)).reverse();
    return { messages: hits.slice(offset, offset + limit), total_count: hits.length };
  }, [channelId, blocked, format]);

  return (
    <div className="chat-area" {...dragHandlers}>
      {isDragging && <FileDropOverlay />}
      <div className="vr-mobile-chat-header">
        <span className="vr-mobile-chat-title">{channelName}</span>
        <button type="button" className="vr-mobile-chat-close" aria-label={t("searchMessages")}
          title={t("searchMessages")} aria-pressed={search !== null} onClick={() => setSearch(search === null ? "" : null)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
        </button>
        <button type="button" className="vr-mobile-chat-close" onClick={onClose}
          aria-label={t("common:close")} title={t("common:close")}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {search !== null && <MessageSearch channelId={channelId} initialQuery={search} encrypted={false}
        onClose={() => setSearch(null)} onSelect={setScrollToMessageId} searchRemote={searchSession}
        blockedIds={blocked} formatContent={format} />}
      <MessageList />
      <TypingIndicator />
      <MessageInput openSearch={setSearch} />
    </div>
  );
}
