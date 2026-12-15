/**
 * ChatArea — Text channel view: header + messages + input.
 *
 * Wrapped in ChannelChatProvider so children access stores via context.
 * ChatAreaContent is a separate component because useChatContext()
 * must be called inside the provider.
 *
 * File drag-drop: useFileDrop makes the entire chat area a drop zone,
 * forwarding dropped files to MessageInput via addFilesRef.
 */

import SharedContentButton from "../chat/SharedContent";
import { useState, useEffect, useLayoutEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { usePinStore } from "../../stores/pinStore";
import { useMessageStore } from "../../stores/messageStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useUIStore } from "../../stores/uiStore";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { whenChatVisible } from "../../stores/shared/chatEntrance";
import { useChannelPermissionStore } from "../../stores/channelPermissionStore";
import { useChatContext } from "../../hooks/useChatContext";
import { useFileDrop } from "../../hooks/useFileDrop";
import ChannelChatProvider from "../chat/ChannelChatProvider";
import MessageList from "../chat/MessageList";
import MessageInput from "../chat/MessageInput";
import TypingIndicator from "../chat/TypingIndicator";
import PinnedMessages from "../chat/PinnedMessages";
import SearchPanel from "../chat/SearchPanel";
import FileDropOverlay from "../shared/FileDropOverlay";
import type { Channel } from "../../types";
import PanelHeaderActions from "./PanelHeaderActions";
import MobileOverflowMenu from "../shared/MobileOverflowMenu";
import { useIsMobile } from "../../hooks/useMediaQuery";

type ChatAreaProps = {
  channelId: string;
  channel: Channel | null;
  serverId?: string;
  sendTyping: (channelId: string) => void;
};

/** Provider wrapper — delegates content to ChatAreaContent. */
function ChatArea({
  channelId,
  channel,
  serverId,
  sendTyping,
}: ChatAreaProps) {
  return (
    <ChannelChatProvider
      channelId={channelId}
      channelName={channel?.name ?? ""}
      serverId={serverId}
      sendTyping={sendTyping}
    >
      <ChatAreaContent
        channelId={channelId}
        channel={channel}
        serverId={serverId}
      />
    </ChannelChatProvider>
  );
}

/** Inner content — can call useChatContext() since it's inside the provider. */
function ChatAreaContent({
  channelId,
  channel,
  serverId,
}: {
  channelId: string;
  channel: Channel | null;
  serverId?: string;
}) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  const { addFilesRef } = useChatContext();
  const getPinsForChannel = usePinStore((s) => s.getPinsForChannel);
  const fetchPins = usePinStore((s) => s.fetchPins);
  const fetchOverrides = useChannelPermissionStore((s) => s.fetchOverrides);

  const [showPins, setShowPins] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // The mounted pane owns the read. Sidebar selection can outlive this view.
  const foreground = useAppFocusStore((s) => s.isForeground);
  useLayoutEffect(() => {
    if (useUIStore.getState().singleConversation || !foreground) return;
    return whenChatVisible(channelId, () => {
      const latest = useMessageStore.getState().messagesByChannel[channelId]?.at(-1);
      if (latest && useAppFocusStore.getState().isForeground) {
        useReadStateStore.getState().markAsRead(channelId, latest.id);
      }
    });
  }, [channelId, foreground]);

  // Fetch pins and permission overrides when channel changes
  useEffect(() => {
    if (channelId) {
      fetchPins(channelId, serverId);
      fetchOverrides(channelId, serverId);
    }
  }, [channelId, serverId, fetchPins, fetchOverrides]);

  // ─── Drag-drop ───
  const handleFileDrop = useCallback(
    (files: File[]) => {
      addFilesRef.current?.(files);
    },
    [addFilesRef]
  );
  const { isDragging, dragHandlers } = useFileDrop(handleFileDrop);

  const pinCount = getPinsForChannel(channelId).length;

  return (
    <div className="chat-area" {...dragHandlers}>
      {/* ─── File Drop Overlay ─── */}
      {isDragging && <FileDropOverlay />}

      {/* ─── Header buttons, in the tab row (no header row of its own). A phone keeps its
           header to one ⋮, as WhatsApp does. ─── */}
      {channel && isMobile && (
        <PanelHeaderActions>
          <MobileOverflowMenu
            actions={[
              {
                key: "pins",
                label: t("pinnedMessages"),
                onSelect: () => setShowPins(true),
              },
              {
                key: "search",
                label: t("searchMessages"),
                onSelect: () => {
                  setSearchQuery("");
                  setShowSearch(true);
                },
              },
            ]}
          />
        </PanelHeaderActions>
      )}
      {channel && !isMobile && (
        <PanelHeaderActions>
          <button
            type="button"
            className={showPins ? "active" : ""}
            onClick={() => setShowPins((prev) => !prev)}
            title={t("pinnedMessages")}
            aria-label={t("pinnedMessages")}
            aria-pressed={showPins}
          >
            <svg width="16" height="16" fill={pinCount > 0 ? "currentColor" : "none"} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M16 4v4l2 2v4h-5v6l-1 1-1-1v-6H6v-4l2-2V4a1 1 0 011-1h6a1 1 0 011 1z" />
            </svg>
          </button>
          <SharedContentButton key={channelId} mode="text" channelId={channelId} serverId={serverId} name={channel.name} />
          <button
            type="button"
            className={showSearch ? "active" : ""}
            onClick={() => {
              setSearchQuery("");
              setShowSearch((prev) => !prev);
            }}
            title={t("searchMessages")}
            aria-label={t("searchMessages")}
            aria-pressed={showSearch}
          >
            <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </button>
        </PanelHeaderActions>
      )}

      {/* ─── Pinned Messages Panel (overlay) ─── */}
      {showPins && (
        <PinnedMessages
          channelId={channelId}
          onClose={() => setShowPins(false)}
        />
      )}

      {/* ─── Search Panel (overlay) ─── */}
      {showSearch && (
        <SearchPanel
          key={searchQuery}
          channelId={channelId}
          serverId={serverId}
          initialQuery={searchQuery}
          onClose={() => setShowSearch(false)}
        />
      )}

      {/* ─── Messages Area ─── */}
      <MessageList />

      {/* ─── Typing Indicator ─── */}
      <TypingIndicator />

      {/* ─── Message Input ─── */}
      <MessageInput
        openSearch={(query) => {
          setSearchQuery(query);
          setShowSearch(true);
        }}
      />
    </div>
  );
}

export default ChatArea;
