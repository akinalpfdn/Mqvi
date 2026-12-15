/** One chat surface, beside the room on desktop and over it on phones. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackPriority } from "../../utils/backStack";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useChatContext } from "../../hooks/useChatContext";
import { useFileDrop } from "../../hooks/useFileDrop";
import { useRolesForServer } from "../../stores/roleStore";
import { useToastStore } from "../../stores/toastStore";
import { useBlockStore } from "../../stores/blockStore";
import { createVoiceSearch } from "../../stores/voiceSearch";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import { mentionsToText } from "../../utils/mentions";
import MessageList from "../chat/MessageList";
import MessageInput from "../chat/MessageInput";
import MessageSearch from "../chat/MessageSearch";
import TypingIndicator from "../chat/TypingIndicator";
import FileDropOverlay from "../shared/FileDropOverlay";
import VoiceChatProvider from "./VoiceChatProvider";

type Props = { mobile: boolean; channelId: string; channelName: string; onClose: () => void };

export default function VoiceChatPanel({ mobile, channelId, channelName, onClose }: Props) {
  const lifetime = useVoiceMessageStore((s) => s.sessions[channelId]?.sessionId);
  const ready = useVoiceMessageStore((s) => s.sessions[channelId]?.ready);
  const foreground = useAppFocusStore((s) => s.isForeground);
  const settings = useSettingsStore((s) => s.isOpen);
  const viewingFile = useFileViewerStore((s) => !!s.item);
  useLayoutEffect(() => {
    if (foreground && !settings && !viewingFile) return useVoiceMessageStore.getState().observeChat(channelId);
  }, [channelId, foreground, settings, viewingFile, ready, lifetime]);
  const { t } = useTranslation("chat");
  // Mount owns the read. A new room lifetime remounts only the transient UI.
  useEffect(() => {
    let active = true;
    void useVoiceMessageStore.getState().load(channelId).then((ok) => {
      if (active && !ok && useVoiceMessageStore.getState().sessions[channelId]) {
        useToastStore.getState().addToast("error", t("voiceChatFailed"));
      }
    });
    return () => { active = false; };
  }, [channelId, t]);
  useBackHandler(onClose, mobile, BackPriority.VoiceChat);
  return (
    <div className={mobile ? "vr-mobile-chat" : "voice-room-chat"}
      role={mobile ? "dialog" : "region"} aria-label={channelName}>
      <VoiceChatProvider key={`${channelId}/${lifetime ?? ""}`} channelId={channelId} channelName={channelName}>
        <Conversation onClose={onClose} />
      </VoiceChatProvider>
    </div>
  );
}

function Conversation({ onClose }: Pick<Props, "onClose">) {
  const { t } = useTranslation("chat");
  const { channelId, channelName, addFilesRef, setScrollToMessageId, members, serverId } = useChatContext();
  const [search, setSearch] = useState<string | null>(null);
  const known = useBlockStore((s) => s.hasLoaded);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const { isDragging, dragHandlers } = useFileDrop((files) => addFilesRef.current?.(files));
  const roles = useRolesForServer(serverId);
  const format = useCallback((text: string) => mentionsToText(text, members, roles), [members, roles]);
  const history = useVoiceMessageStore((s) => s.messagesByChannel[channelId]);
  const failed = useVoiceMessageStore((s) => {
    const session = s.sessions[channelId];
    return !!session && !session.ready && !session.loading;
  });
  const searching = search !== null;
  const searchSession = useMemo(() => {
    if (!searching || !history) return undefined;
    const hidden = new Set(blocked);
    return createVoiceSearch(channelId, (msg, term) => !hidden.has(msg.user_id) &&
      !!msg.content && format(msg.content).toLowerCase().includes(term));
  }, [searching, history, channelId, blocked, format]);

  return (
    <div className="chat-area" {...dragHandlers}>
      {isDragging && <FileDropOverlay />}
      <div className="vr-mobile-chat-header">
        <span className="vr-mobile-chat-title">{channelName}</span>
        <button type="button" className="vr-mobile-chat-close" aria-label={t("searchMessages")}
          title={t("searchMessages")} disabled={!history} aria-pressed={search !== null} onClick={() => setSearch(search === null ? "" : null)}>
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
      {search !== null && searchSession && <MessageSearch channelId={channelId} initialQuery={search} encrypted={known ? false : undefined}
        onClose={() => setSearch(null)} onSelect={setScrollToMessageId} searchRemote={searchSession}
        blockedIds={blocked} formatContent={format} />}
      <MessageList />
      <TypingIndicator />
      {failed ? <button type="button" className="shared-retry"
        onClick={() => void useVoiceMessageStore.getState().load(channelId)}>{t("common:errorRetry")}</button>
        : <MessageInput openSearch={setSearch} />}
    </div>
  );
}
