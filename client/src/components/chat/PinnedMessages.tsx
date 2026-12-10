/** PinnedMessages — Channel pinned messages panel. Real-time updates via pinStore. */

import { useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { usePinStore } from "../../stores/pinStore";
import { useBlockStore } from "../../stores/blockStore";
import { useActiveMembers } from "../../stores/memberStore";
import { useActiveRoles } from "../../stores/roleStore";
import { mentionsToText } from "../../utils/mentions";
import { hasPermission, Permissions } from "../../utils/permissions";
import { useAuthStore } from "../../stores/authStore";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useIsMobile } from "../../hooks/useMediaQuery";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { authorDisplayName, authorAvatarURL } from "../../utils/deletedUser";

type PinnedMessagesProps = {
  channelId: string;
  onClose: () => void;
};

function PinnedMessages({ channelId, onClose }: PinnedMessagesProps) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  useBackHandler(onClose);
  const fetchPins = usePinStore((s) => s.fetchPins);
  const getPinsForChannel = usePinStore((s) => s.getPinsForChannel);
  const unpinAction = usePinStore((s) => s.unpin);
  const isLoading = usePinStore((s) => s.isLoading);
  const members = useActiveMembers();
  const roles = useActiveRoles();
  const currentUser = useAuthStore((s) => s.user);

  const pins = getPinsForChannel(channelId);
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);
  const visiblePins = pins.filter(
    (pin) => !pin.message?.author || !blockedUserIds.includes(pin.message.author.id),
  );

  // Check ManageMessages permission for current user
  const currentMember = members.find((m) => m.id === currentUser?.id);
  const canManageMessages = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.ManageMessages)
    : false;

  useEffect(() => {
    fetchPins(channelId);
  }, [channelId, fetchPins]);

  const handleUnpin = useCallback(
    async (messageId: string) => {
      await unpinAction(channelId, messageId);
    },
    [channelId, unpinAction]
  );

  /** Format timestamp */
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
        {isLoading ? (
          <p className="pinned-empty">{t("noPinnedMessages")}</p>
        ) : visiblePins.length === 0 ? (
          <p className="pinned-empty">{t("noPinnedMessages")}</p>
        ) : (
          visiblePins.map((pin) => {
            const author = pin.message?.author;
            const displayName = authorDisplayName(author);
            const avatarUrl = authorAvatarURL(author);

            return (
              <div key={pin.id} className="pinned-item">
                {/* Author avatar + meta */}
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
                    {formatDate(pin.message?.created_at ?? pin.created_at)}
                  </span>
                </div>

                {/* Message content */}
                <div className="pinned-item-content">
                  {pin.message?.content ? mentionsToText(pin.message.content, members, roles) : ""}
                </div>

                {/* Unpin button — requires ManageMessages */}
                {canManageMessages && (
                  <button
                    onClick={() => handleUnpin(pin.message_id)}
                    className="pinned-item-unpin"
                    title={t("unpinMessage")}
                  >
                    <svg style={{ width: 12, height: 12 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
    </>
  );
}

export default PinnedMessages;
