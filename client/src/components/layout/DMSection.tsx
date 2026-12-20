/**
 * DMSection — Collapsible DM list in the sidebar channel tree.
 * Shows DM channels with unread counts, pin/mute indicators, and context menu.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useBlockStore } from "../../stores/blockStore";
import { useUIStore } from "../../stores/uiStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useToastStore } from "../../stores/toastStore";
import { copyToClipboard } from "../../utils/constants";
import FriendAvatar from "../shared/FriendAvatar";
import { authorDisplayName, isAuthorDeleted } from "../../utils/deletedUser";
import ContextMenu from "../shared/ContextMenu";
import DMMuteDurationPicker from "../dm/DMMuteDurationPicker";
import MobileDMActions from "./MobileDMActions";
import ReportModal from "../shared/ReportModal";
import BlockConfirmDialog from "../shared/BlockConfirmDialog";
import { useContextMenu, type ContextMenuItem } from "../../hooks/useContextMenu";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import { useGroupDMStore } from "../../stores/groupDMStore";
import { inboxRows } from "../group/groupInbox";
import GroupRow from "../group/GroupRow";
import GroupInviteRow from "../group/GroupInviteRow";
import NewGroupButton from "../group/NewGroupButton";
import { useAuthStore } from "../../stores/authStore";
import type { DMChannelWithUser, User } from "../../types";
import MobileInbox, { InboxRetry } from "./MobileInbox";
import { prepareTabFlight } from "./useTabFlight";
import GuideSidebarRow from "../guide/GuideSidebarRow";

type DMSectionProps = {
  tabbed?: boolean;
  standalone?: boolean;
  onShowUserCard: (user: User, top: number, left: number) => void;
};

function DMSection({ tabbed = false, onShowUserCard, standalone = false }: DMSectionProps) {
  const { t } = useTranslation("common");
  const { t: tDM } = useTranslation("dm");
  const toggleSection = useSidebarStore((s) => s.toggleSection);
  const expandedSections = useSidebarStore((s) => s.expandedSections);
  const openTab = useUIStore((s) => s.openTab);
  const addToast = useToastStore((s) => s.addToast);

  const dmChannels = useDMStore((s) => s.channels);
  const selectedDMId = useDMStore((s) => s.selectedDMId);
  const selectDM = useDMStore((s) => s.selectDM);
  const dmUnreadCounts = useDMStore((s) => s.dmUnreadCounts);
  const markDMReadAll = useDMStore((s) => s.markDMReadAll);
  const fetchMessages = useDMStore((s) => s.fetchMessages);
  const hideDM = useDMStore((s) => s.hideDM);
  const pinDM = useDMStore((s) => s.pinDM);
  const unpinDM = useDMStore((s) => s.unpinDM);
  const unmuteDM = useDMStore((s) => s.unmuteDM);
  const setPendingSearchChannelId = useDMStore((s) => s.setPendingSearchChannelId);

  const incoming = useFriendStore((s) => s.incoming);
  const outgoing = useFriendStore((s) => s.outgoing);
  const sendFriendRequest = useFriendStore((s) => s.sendRequest);
  const removeFriend = useFriendStore((s) => s.removeFriend);
  const acceptFriendRequest = useFriendStore((s) => s.acceptRequest);
  const declineFriendRequest = useFriendStore((s) => s.declineRequest);
  const isBlocked = useBlockStore((s) => s.isBlocked);
  const blockUser = useBlockStore((s) => s.blockUser);
  const unblockUser = useBlockStore((s) => s.unblockUser);
  const initiateCall = useP2PCallStore((s) => s.initiateCall);

  const { menuState, openMenu, closeMenu } = useContextMenu();
  const [actionId, setActionId] = useState<string | null>(null);
  const actionDM = actionId ? dmChannels.find((dm) => dm.id === actionId) : undefined;
  // iOS has no right click and never turns a long press into one.
  const longPressMenu = useLongPressContextMenu();

  const [mutePicker, setMutePicker] = useState<{
    channelId: string; x: number; y: number;
  } | null>(null);

  const [reportTarget, setReportTarget] = useState<{
    userId: string; username: string;
  } | null>(null);
  const [blockTarget, setBlockTarget] = useState<{
    userId: string; username: string;
  } | null>(null);

  const closeAllDrawers = useMobileStore((s) => s.closeAllDrawers);
  const currentUserId = useAuthStore((s) => s.user?.id);
  const isExpanded = expandedSections["dms"] ?? true;
  const [requestsExpanded, setRequestsExpanded] = useState(false);

  const acceptedChannels = dmChannels.filter((dm) => dm.status !== "pending");
  const pendingChannels = dmChannels.filter(
    (dm) => dm.status === "pending" && dm.initiated_by !== currentUserId
  );
  const pendingOutgoing = dmChannels.filter(
    (dm) => dm.status === "pending" && dm.initiated_by === currentUserId
  );

  const groups = useGroupDMStore((s) => s.entries);
  const { rows, invites } = inboxRows([...acceptedChannels, ...pendingOutgoing], standalone ? [] : groups);

  function handleDMClick(dmId: string, userName: string, row?: HTMLElement) {
    if (tabbed && row) prepareTabFlight(row, dmId);
    selectDM(dmId);
    openTab(dmId, "dm", userName);
    // DMChat marks it read once the messages are actually loaded and on screen.
    fetchMessages(dmId);
    closeAllDrawers();
  }

  function handleDMContextMenu(e: React.MouseEvent, dm: DMChannelWithUser) {
    if (standalone) {
      e.preventDefault();
      e.stopPropagation();
      setActionId(dm.id);
      return;
    }
    const user = dm.other_user;
    const userDeleted = isAuthorDeleted(user);
    const items: ContextMenuItem[] = [
      {
        label: tDM("viewProfile"),
        onClick: () => {
          const rect = (e.target as HTMLElement).getBoundingClientRect();
          onShowUserCard(user, rect.top, rect.right + 8);
        },
      },
    ];

    if (!userDeleted) {
      items.push(
        {
          label: tDM("voiceCall"),
          onClick: () => initiateCall(user.id, "voice"),
        },
        {
          label: tDM("videoCall"),
          onClick: () => initiateCall(user.id, "video"),
        },
      );
    }

    const quick = quickActions(dm, () => setMutePicker({ channelId: dm.id, x: e.clientX, y: e.clientY }));
    items.push({
      label: tDM("searchInMessages"),
      onClick: () => {
        handleDMClick(dm.id, authorDisplayName(user));
        setPendingSearchChannelId(dm.id);
      },
      separator: true,
    });
    openMenu(e, [...items, quick.read, quick.pin, quick.mute, ...moreActions(dm)]);
  }

  function quickActions(dm: DMChannelWithUser, showMute: () => void) {
    return {
      read: {
        label: tDM("markAsRead"),
        onClick: () => markDMReadAll(dm.id),
        disabled: !dmUnreadCounts[dm.id],
      },
      pin: {
        label: dm.is_pinned ? tDM("unpinConversation") : tDM("pinConversation"),
        onClick: () => dm.is_pinned ? unpinDM(dm.id) : pinDM(dm.id),
      },
      mute: {
        label: dm.is_muted ? tDM("unmuteDM") : tDM("muteDM"),
        onClick: () => dm.is_muted ? unmuteDM(dm.id) : showMute(),
      },
    };
  }

  function moreActions(dm: DMChannelWithUser): ContextMenuItem[] {
    const user = dm.other_user;
    const name = authorDisplayName(user);
    const items: ContextMenuItem[] = [{
      label: standalone ? tDM("closeChat") : tDM("closeDM"),
      onClick: () => hideDM(dm.id),
      separator: true,
    }];
    const copyId = {
      label: tDM("copyUserId"),
      onClick: async () => {
        try {
          await copyToClipboard(user.id);
          addToast("success", tDM("userIdCopied"));
        } catch {
          addToast("error", t("servers:inviteCopyFailed"));
        }
      },
      separator: true,
    };
    if (isAuthorDeleted(user)) return [...items, copyId];

    const blocked = isBlocked(user.id);
    const isFriend = useFriendStore.getState().friends.some((f) => f.user_id === user.id);
    const outReq = outgoing.find((r) => r.user_id === user.id);
    const inReq = incoming.find((r) => r.user_id === user.id);
    // Friend status actions
    if (isFriend) {
      items.push({
        label: tDM("removeFriend"),
        onClick: () => removeFriend(user.id),
        danger: true,
        separator: true,
      });
    } else if (inReq) {
      items.push({
        label: tDM("acceptRequest"),
        onClick: () => acceptFriendRequest(inReq.id),
        separator: true,
      });
    } else if (outReq) {
      items.push({
        label: tDM("cancelRequest"),
        onClick: () => declineFriendRequest(outReq.id),
        separator: true,
      });
    } else {
      items.push({
        label: tDM("addFriend"),
        onClick: () => {
          sendFriendRequest(user.username);
          addToast("success", tDM("friendRequestSent"));
        },
        separator: true,
      });
    }

    // Block / Unblock
    if (blocked) {
      items.push({
        label: tDM("unblockUser"),
        onClick: () => unblockUser(user.id),
      });
    } else {
      items.push({
        label: tDM("blockUser"),
        onClick: () => setBlockTarget({ userId: user.id, username: name }),
        danger: true,
      });
    }

    // Report
    items.push({
      label: tDM("reportUser"),
      onClick: () => setReportTarget({ userId: user.id, username: name }),
      danger: true,
    });

    return [...items, copyId];
  }

  return (
    <>
      {standalone ? (
        <MobileInbox onOpen={handleDMClick} onMenu={handleDMContextMenu} />
      ) : (
      <div className="ch-tree-section">
        {!tabbed && (
          <button
            className="ch-tree-section-header"
            onClick={() => toggleSection("dms")}
          >
            <span className={`ch-tree-chevron${isExpanded ? " expanded" : ""}`}>&#x276F;</span>
            <span>{t("directMessages")}</span>
          </button>
        )}

        {(tabbed || isExpanded) && (
          <div className={tabbed ? "ch-tree-section-body" : "ch-tree-section-body ch-tree-section-body--scroll"}>
            <InboxRetry className="ch-tree-item" />
            <NewGroupButton />
            <GuideSidebarRow />
            {invites.map((entry) => <GroupInviteRow key={entry.invitation_id} entry={entry} />)}
            {/* ── Message Requests (collapsible, default collapsed) ── */}
            {pendingChannels.length > 0 && (
              <div className="ch-tree-dm-requests">
                <button
                  className="ch-tree-dm-requests-label"
                  onClick={() => setRequestsExpanded((v) => !v)}
                >
                  <span className={`ch-tree-chevron${requestsExpanded ? " expanded" : ""}`}>&#x276F;</span>
                  <span>{tDM("messageRequests")}</span>
                  <span className="ch-tree-badge">{pendingChannels.length}</span>
                </button>
                {requestsExpanded && pendingChannels.map((dm) => {
                  const isActive = dm.id === selectedDMId;
                  const name = authorDisplayName(dm.other_user);
                  return (
                    <button
                      key={dm.id}
                      className={`ch-tree-item ch-tree-dm ch-tree-dm--pending${isActive ? " active" : ""}`}
                      onClick={(event) => handleDMClick(dm.id, name, event.currentTarget)}
                    >
                      <FriendAvatar user={dm.other_user} label={name} size={24} showStatus={false} />
                      <span className="ch-tree-label">{name}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {/* ── Normal DMs + outgoing pending ── */}
            {!rows.length && !invites.length && pendingChannels.length === 0 ? (
              <div className="ch-tree-placeholder">
                <span className="ch-tree-placeholder-text">—</span>
              </div>
            ) : (
              rows.map((item) => {
                if (item.kind === "group") return <GroupRow key={item.entry.membership_id} entry={item.entry} tabbed={tabbed} />;
                const dm = item.dm;
                const isActive = dm.id === selectedDMId;
                const unread = dmUnreadCounts[dm.id] ?? 0;
                const name = authorDisplayName(dm.other_user);

                return (
                  <button
                    key={dm.id}
                    className={`ch-tree-item ch-tree-dm${isActive ? " active" : ""}${unread > 0 ? " has-unread" : ""}${dm.is_muted ? " muted" : ""}`}
                    onClick={(event) => handleDMClick(dm.id, name, event.currentTarget)}
                    onContextMenu={(e) => handleDMContextMenu(e, dm)}
                    {...longPressMenu}
                  >
                    <FriendAvatar user={dm.other_user} label={name} size={24} showStatus={dm.status === "accepted"} />
                    <span className="ch-tree-label">{name}</span>
                    <span className="ch-tree-dm-indicators">
                      {dm.is_pinned && (
                        <svg className="ch-tree-dm-pin-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" stroke="currentColor" strokeWidth={2} aria-label={tDM("pinConversation")}>
                          <title>{tDM("pinConversation")}</title>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M16 4v4l2 2v4h-5v6l-1 1-1-1v-6H6v-4l2-2V4a1 1 0 011-1h6a1 1 0 011 1z" />
                        </svg>
                      )}
                      {dm.is_muted && (
                        <svg className="ch-tree-dm-mute-icon" viewBox="0 0 16 16" width="14" height="14" aria-label={tDM("muteDM")}>
                          <title>{tDM("muteDM")}</title>
                          <path fill="currentColor" d="M12 3.5L7.5 7H4v3h3.5L12 13.5V3.5zM13.5 1L2 15" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                      )}
                      {unread > 0 && <span className="ch-tree-badge">{unread}</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      )}

      {standalone && actionDM && (
        <MobileDMActions
          key={actionDM.id}
          channel={actionDM}
          quickActions={(showMute) => quickActions(actionDM, showMute)}
          more={moreActions(actionDM)}
          onClose={() => setActionId(null)}
        />
      )}
      {!standalone && <ContextMenu state={menuState} onClose={closeMenu} />}

      {!standalone && mutePicker && (
        <DMMuteDurationPicker
          channelId={mutePicker.channelId}
          x={mutePicker.x}
          y={mutePicker.y}
          onClose={() => setMutePicker(null)}
        />
      )}

      {blockTarget && (
        <BlockConfirmDialog
          username={blockTarget.username}
          onClose={() => setBlockTarget(null)}
          onConfirm={async (alsoReport) => {
            const target = blockTarget;
            setBlockTarget(null);
            // Block first; the report is optional and must not undo or delay the block.
            const ok = await blockUser(target.userId);
            if (ok && alsoReport) setReportTarget(target);
          }}
        />
      )}

      {reportTarget && (
        <ReportModal
          userId={reportTarget.userId}
          username={reportTarget.username}
          onClose={() => setReportTarget(null)}
        />
      )}
    </>
  );
}

export default DMSection;
