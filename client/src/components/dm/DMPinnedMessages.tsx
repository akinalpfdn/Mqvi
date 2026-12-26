/** Pinned messages popup for DM channels. Real-time updates via dmPinStore. */

import { useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useDMPinStore } from "../../stores/dmPinStore";
import { useDMStore } from "../../stores/dmStore";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useIsMobile } from "../../hooks/useMediaQuery";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { authorDisplayName, authorAvatarURL } from "../../utils/deletedUser";
import { mentionsToText } from "../../utils/mentions";
import type { DMMessage } from "../../types";

/** Stable empty ref for the selector */
const EMPTY_PINS: DMMessage[] = [];

type DMPinnedMessagesProps = {
  channelId: string;
  onClose: () => void;
};

function DMPinnedMessages({ channelId, onClose }: DMPinnedMessagesProps) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  useBackHandler(onClose);
  const fetchPins = useDMPinStore((s) => s.fetchPins);
  const pins = useDMPinStore((s) => s.pins[channelId] ?? EMPTY_PINS);
  const peer = useDMStore((s) => s.channels.find((c) => c.id === channelId)?.other_user);
  const unpinMessage = useDMStore((s) => s.unpinMessage);

  useEffect(() => {
    void fetchPins(channelId);
  }, [channelId, fetchPins]);

  const handleUnpin = useCallback(
    async (messageId: string) => {
      // The list follows the WS event
      await unpinMessage(channelId, messageId);
    },
    [channelId, unpinMessage]
  );

  /** Format timestamp for display */
  function formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    return date.toLocaleDateString([], {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return (
    <>
      {/* Mobile only: the panel is a bottom sheet there, so tapping above it must dismiss. */}
      {isMobile && <div className="pinned-backdrop" onClick={onClose} />}
    <div className="pinned-panel">
      {/* Header */}
      <div className="pinned-header">
        <span className="pinned-header-title">{t("pinnedMessages")}</span>
        <button onClick={onClose} className="pinned-close">
          <svg style={{ width: 16, height: 16 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Pin list */}
      <div className="pinned-list">
        {pins.length === 0 ? (
          <p className="pinned-empty">{t("noPinnedMessages")}</p>
        ) : (
          pins.map((msg) => {
            const author = msg.author;
            const displayName = authorDisplayName(author);
            const avatarUrl = authorAvatarURL(author);

            return (
              <div key={msg.id} className="pinned-item">
                <div className="pinned-item-header">
                  <UserAvatarButton user={author} label={displayName}>
                    <Avatar
                      name={displayName}
                      avatarUrl={avatarUrl}
                      size={20}
                    />
                  </UserAvatarButton>
                  <span className="pinned-item-author">{displayName}</span>
                  <span className="pinned-item-time">
                    {formatDate(msg.created_at)}
                  </span>
                </div>

                <div className="pinned-item-content">
                  {mentionsToText(msg.content ?? "", peer ? [peer] : [], [])}
                </div>

                <button
                  onClick={() => handleUnpin(msg.id)}
                  className="pinned-item-unpin"
                  title={t("unpinMessage")}
                >
                  <svg style={{ width: 12, height: 12 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
    </>
  );
}

export default DMPinnedMessages;
