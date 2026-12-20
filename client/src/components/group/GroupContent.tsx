import { useState } from "react";
import { useTranslation } from "react-i18next";
import GroupCallActions from "./GroupCallActions";
import type { GroupDM, JoinedGroup } from "../../api/groupDM";
import { useChatContext } from "../../hooks/useChatContext";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useGroupCalls } from "../../stores/groupCalls";
import { useFileDrop } from "../../hooks/useFileDrop";
import PanelHeaderActions from "../layout/PanelHeaderActions";
import MessageList from "../chat/MessageList";
import MessageInput from "../chat/MessageInput";
import FileDropOverlay from "../shared/FileDropOverlay";
import GroupInfo from "./GroupInfo";
import GroupIcon from "./GroupIcon";
import GroupSearch from "./GroupSearch";

export default function GroupContent({ group, entry, me, failed, retry }: {
  group: GroupDM; entry: JoinedGroup; me: string; failed: boolean; retry: () => void;
}) {
  const { t } = useTranslation("dm");
  const narrow = useMediaQuery("(max-width: 480px)");
  const compact = useGroupCalls((s) => narrow && s.supported && !s.rooms[entry.id]?.call_id);
  const { messages, addFilesRef, setScrollToMessageId } = useChatContext();
  const { isDragging, dragHandlers } = useFileDrop((files) => addFilesRef.current?.(files));
  const [dialog, setDialog] = useState<"info" | "pins" | "search" | null>(null);
  const [query, setQuery] = useState("");
  const close = () => setDialog(null);
  function search(text: string) { setQuery(text); setDialog("search"); }
  return <div className="chat-area group-chat" {...dragHandlers}>
    <GroupCallActions entry={entry} />
    <PanelHeaderActions>
      {!compact && <>
      <button title={t("chat:pinnedMessages")} aria-label={t("chat:pinnedMessages")} onClick={() => setDialog("pins")}>
        <svg className="group-icon" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8">
          <path d="M15 3l6 6-3 1-4 5v4l-9-9h4l5-4zM9 15l-6 6" />
        </svg>
      </button>
      <button title={t("searchInMessages")} aria-label={t("searchInMessages")} onClick={() => search("")}>
        <svg className="group-icon" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8">
          <circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" />
        </svg>
      </button>
      </>}
      <button title={t("groupInfo")} aria-label={t("groupInfo")} onClick={() => setDialog("info")}><GroupIcon /></button>
    </PanelHeaderActions>
    {isDragging && <FileDropOverlay />}
    {dialog === "info" && <GroupInfo entry={{ ...entry, revision: group.revision }} group={group} me={me}
      openMessages={(view) => view === "search" ? search("") : setDialog("pins")} close={close} />}
    {(dialog === "pins" || dialog === "search") && <GroupSearch entry={entry} initial={dialog === "pins" ? "" : query}
      pins={dialog === "pins"} close={close} jump={setScrollToMessageId} />}
    {failed && <button className="group-action" onClick={retry}>{t("groupRetry")}</button>}
    <MessageList />
    {!!messages.length && !messages.some((m) => m.user_id === me && m.message_type === "text") &&
      <div className="group-disclosure">{t("groupHistoryNotice")}</div>}
    <MessageInput openSearch={search} />
  </div>;
}
