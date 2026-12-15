/** Desktop directory and the compact drawer's online friends list. */

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useFriendStore } from "../../stores/friendStore";
import { useOpenDirectChat } from "../../hooks/useOpenDirectChat";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore } from "../../stores/uiStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { friendToUser } from "../../utils/friendUser";
import { IconFriends } from "../shared/Icons";
import ContextMenu from "../shared/ContextMenu";
import { useContextMenu, type ContextMenuItem } from "../../hooks/useContextMenu";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import type { FriendshipWithUser, User } from "../../types";

type FriendsSectionProps = {
  tabbed?: boolean;
  preview?: boolean;
  onShowUserCard: (user: User, top: number, left: number) => void;
};

function FriendsSection({ tabbed = false, preview = false, onShowUserCard }: FriendsSectionProps) {
  const { t, i18n } = useTranslation("common");
  const toggleSection = useSidebarStore((s) => s.toggleSection);
  const expandedSections = useSidebarStore((s) => s.expandedSections);
  const friends = useFriendStore((s) => s.friends);
  const incoming = useFriendStore((s) => s.incoming);
  const outgoingCount = useFriendStore((s) => s.outgoing.length);
  const pending = incoming.length + outgoingCount;
  const loading = useFriendStore((s) => s.isLoading);
  const friendsFailed = useFriendStore((s) => s.friendsFailed);
  const requestsFailed = useFriendStore((s) => s.requestsFailed);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const removeFriend = useFriendStore((s) => s.removeFriend);
  const dmChannels = useDMStore((s) => s.channels);
  const dmUnreadCounts = useDMStore((s) => s.dmUnreadCounts);
  const openTab = useUIStore((s) => s.openTab);
  const chat = useOpenDirectChat(!preview);
  const initiateCall = useP2PCallStore((s) => s.initiateCall);
  const { menuState, openMenu, closeMenu } = useContextMenu();
  // iOS has no right click and never turns a long press into one.
  const longPressMenu = useLongPressContextMenu();

  const closeAllDrawers = useMobileStore((s) => s.closeAllDrawers);
  const isExpanded = expandedSections["friends"] ?? true;

  const groups = useMemo(() => {
    const online: FriendshipWithUser[] = [];
    const offline: FriendshipWithUser[] = [];
    const hidden = new Set(blocked);
    for (const friend of friends) {
      if (hidden.has(friend.user_id)) continue;
      if (!friend.user_status || friend.user_status === "offline") offline.push(friend);
      else online.push(friend);
    }
    if (tabbed) {
      const collator = new Intl.Collator(i18n.language, { sensitivity: "base", numeric: true });
      const byName = (a: FriendshipWithUser, b: FriendshipWithUser) =>
        collator.compare(a.display_name ?? a.username, b.display_name ?? b.username);
      online.sort(byName);
      offline.sort(byName);
    }
    return { online, offline };
  }, [friends, blocked, i18n.language, tabbed]);

  // Map DM unread counts to the friend's user id so an unread DM also surfaces
  // its badge on the friend's row in this list (not only in the DM section).
  const unreadByUserId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const ch of dmChannels) {
      const count = dmUnreadCounts[ch.id] ?? 0;
      if (count > 0) map[ch.other_user.id] = count;
    }
    return map;
  }, [dmChannels, dmUnreadCounts]);

  function openFriends(tab: "online" | "add" | "pending") {
    useUIStore.getState().setFriendsTab(tab);
    openTab("friends", "friends", t("friends"));
    closeAllDrawers();
  }

  function handleFriendClick(friend: FriendshipWithUser) {
    void chat.open(friend.user_id, friend.display_name ?? friend.username, closeAllDrawers);
  }

  function handleFriendContextMenu(e: React.MouseEvent, friend: FriendshipWithUser) {
    const items: ContextMenuItem[] = [
      {
        label: t("viewProfile"),
        onClick: () => {
          const rect = (e.target as HTMLElement).getBoundingClientRect();
          onShowUserCard(
            friendToUser(friend),
            rect.top,
            rect.right + 8,
          );
        },
      },
      {
        label: t("voiceCall"),
        onClick: () => initiateCall(friend.user_id, "voice"),
      },
      {
        label: t("videoCall"),
        onClick: () => initiateCall(friend.user_id, "video"),
      },
      {
        label: t("sendMessage"),
        onClick: () => handleFriendClick(friend),
        separator: true,
      },
      {
        label: t("friendRemove"),
        onClick: () => removeFriend(friend.user_id),
        danger: true,
        separator: true,
      },
    ];
    openMenu(e, items);
  }

  function renderFriend(friend: FriendshipWithUser) {
    const unread = unreadByUserId[friend.user_id] ?? 0;
    return (
      <button
        key={friend.user_id}
        className={`ch-tree-item${unread > 0 ? " has-unread" : ""}`}
        onClick={() => handleFriendClick(friend)}
        onContextMenu={(e) => handleFriendContextMenu(e, friend)}
        {...longPressMenu}
      >
        <span className="member-av-wrap">
          <UserAvatarButton user={friendToUser(friend)} label={friend.display_name ?? friend.username}>
            <Avatar
              name={friend.display_name ?? friend.username}
              avatarUrl={friend.avatar_url ?? undefined}
              size={24}
            />
          </UserAvatarButton>
          <span className={`member-status ${
            friend.user_status === "online"
              ? "status-on"
              : friend.user_status === "idle"
                ? "status-idle"
                : friend.user_status === "dnd"
                  ? "status-dnd"
                  : "status-off"
          }`} />
        </span>
        <span className="ch-tree-label">
          {friend.display_name ?? friend.username}
        </span>
        {unread > 0 && <span className="ch-tree-badge">{unread}</span>}
      </button>
    );
  }

  return (
    <>
      <div className="ch-tree-section">
        {!tabbed && (
          <button
            className="ch-tree-section-header"
            onClick={() => toggleSection("friends")}
            data-tour={isExpanded ? undefined : "friends-section"}
          >
            <span className={`ch-tree-chevron${isExpanded ? " expanded" : ""}`}>&#x276F;</span>
            <span>{t("friends")}</span>
            {incoming.length > 0 && (
              <span className="ch-tree-badge">{incoming.length}</span>
            )}
          </button>
        )}

        {(tabbed || isExpanded) && (
          <div className={tabbed ? "ch-tree-section-body" : "ch-tree-section-body ch-tree-section-body--scroll"}>
            {tabbed ? (
              <>
                <button className="ch-tree-item sidebar-add-action" onClick={() => openFriends("add")} data-tour="add-friend-tab">
                  <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                    <circle cx="9" cy="7" r="4" /><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2m3-14v6m-3-3h6" />
                  </svg>
                  <span className="ch-tree-label">{t("addFriend")}</span>
                </button>
                {pending > 0 && (
                  <button className="ch-tree-item" onClick={() => openFriends("pending")}
                    aria-label={t("pendingFriendRequests") + " " + pending} title={t("pendingFriendRequests")}>
                    <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
                    </svg>
                    <span className="ch-tree-label">{t("pendingFriendRequests")}</span>
                    <span className="ch-tree-badge">{pending > 99 ? "99+" : pending}</span>
                  </button>
                )}
                {(friendsFailed || requestsFailed) && (
                  <button className="ch-tree-item" onClick={() => {
                    const store = useFriendStore.getState();
                    if (friendsFailed) void store.fetchFriends();
                    if (requestsFailed) void store.fetchRequests();
                  }}>{t("errorRetry")}</button>
                )}
                {!friendsFailed && !groups.online.length && !groups.offline.length && (
                  <div className="ch-tree-placeholder">{t(loading ? "loading" : "noFriendsYet")}</div>
                )}
                {(["online", "offline"] as const).map((status) => groups[status].length > 0 && (
                  <section key={status}>
                    <h3 className="sidebar-friend-group">{t(status)} · {groups[status].length}</h3>
                    {groups[status].map(renderFriend)}
                  </section>
                ))}
              </>
            ) : (
              <>
                <button className="ch-tree-item" onClick={() => openFriends("online")} data-tour="friends">
                  <IconFriends className="ch-tree-icon" width={15} height={15} />
                  <span className="ch-tree-label">{t("friends")}</span>
                  {incoming.length > 0 && <span className="ch-tree-badge">{incoming.length}</span>}
                </button>
                {groups.online.map(renderFriend)}
              </>
            )}
            {chat.failed && <div className="ch-tree-placeholder" role="alert">{t("dm:openFailed")}</div>}
          </div>
        )}
      </div>

      <ContextMenu state={menuState} onClose={closeMenu} />
    </>
  );
}

export default FriendsSection;
