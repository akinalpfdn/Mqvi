/** Friends management page with Online/All/Pending/Add tabs and search. */

import { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { useFriendStore } from "../../stores/friendStore";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore, type FriendsTab } from "../../stores/uiStore";
import { useConfirmStore } from "../../stores/confirmStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import FriendItem from "./FriendItem";
import FriendRequestForm from "./FriendRequestForm";
import FriendSuggestions from "./FriendSuggestions";
import type { FriendshipWithUser } from "../../types";

function FriendsView({ preview = false }: { preview?: boolean }) {
  const { t } = useTranslation("common");
  const isMobile = useIsMobile();
  const activeTab = useUIStore((s) => s.friendsTab);
  const setActiveTab = useUIStore((s) => s.setFriendsTab);
  const [searchQuery, setSearchQuery] = useState("");

  const friends = useFriendStore((s) => s.friends);
  const incoming = useFriendStore((s) => s.incoming);
  const outgoing = useFriendStore((s) => s.outgoing);
  const isLoading = useFriendStore((s) => activeTab === "pending" ? s.loadingRequests : s.isLoading);
  const friendless = useFriendStore((s) => s.friendsLoaded && s.friends.length === 0);
  const failed = useFriendStore((s) => activeTab === "pending" ? s.requestsFailed : s.friendsFailed);
  const fetchFriends = useFriendStore((s) => s.fetchFriends);
  const fetchRequests = useFriendStore((s) => s.fetchRequests);
  const acceptRequest = useFriendStore((s) => s.acceptRequest);
  const declineRequest = useFriendStore((s) => s.declineRequest);
  const removeFriend = useFriendStore((s) => s.removeFriend);

  const createOrGetChannel = useDMStore((s) => s.createOrGetChannel);
  const selectDM = useDMStore((s) => s.selectDM);
  const fetchMessages = useDMStore((s) => s.fetchMessages);
  const openTab = useUIStore((s) => s.openTab);
  const confirmOpen = useConfirmStore((s) => s.open);
  const initiateCall = useP2PCallStore((s) => s.initiateCall);

  // Fetch on mount
  useEffect(() => {
    if (preview) return;
    fetchFriends();
    fetchRequests();
  }, [preview, fetchFriends, fetchRequests]);

  // Filter non-offline friends
  const onlineFriends = friends.filter(
    (f) => f.user_status !== "offline"
  );

  // Search filter (case-insensitive on display_name / username)
  const query = searchQuery.trim().toLowerCase();

  const filteredOnline = useMemo(
    () =>
      query
        ? onlineFriends.filter(
            (f) =>
              (f.display_name ?? "").toLowerCase().includes(query) ||
              f.username.toLowerCase().includes(query)
          )
        : onlineFriends,
    [onlineFriends, query]
  );

  const filteredAll = useMemo(
    () =>
      query
        ? friends.filter(
            (f) =>
              (f.display_name ?? "").toLowerCase().includes(query) ||
              f.username.toLowerCase().includes(query)
          )
        : friends,
    [friends, query]
  );

  /** Open or create DM channel and navigate to it */
  async function handleSendMessage(userId: string, displayName: string) {
    const channelId = await createOrGetChannel(userId);
    if (channelId) {
      selectDM(channelId);
      openTab(channelId, "dm", displayName);
      fetchMessages(channelId);
    }
  }

  /** Remove friend with confirmation dialog */
  async function handleRemoveFriend(friendship: FriendshipWithUser) {
    const name = friendship.display_name ?? friendship.username;
    const ok = await confirmOpen({
      title: t("friendRemove"),
      message: t("friendRemoveConfirm", { username: name }),
      confirmLabel: t("friendRemove"),
      danger: true,
    });
    if (ok) removeFriend(friendship.user_id);
  }

  /** Reset search when switching tabs */
  function handleTabChange(tab: FriendsTab) {
    setActiveTab(tab);
    setSearchQuery("");
  }

  type ListType = "friend" | "online" | "incoming" | "outgoing";

  /** What an empty list says. An empty Online list with friends means none is online, not none exist. */
  function emptyText(type: ListType): string {
    if (query) return t("noResults");
    switch (type) {
      case "online":
        return friends.length > 0 ? t("noOnlineFriends") : t("noFriendsYet");
      case "friend":
        return t("noFriendsYet");
      case "incoming":
        return t("noIncomingRequests");
      case "outgoing":
        return t("noOutgoingRequests");
    }
  }

  function renderList(list: FriendshipWithUser[], listType: ListType) {
    if (list.length === 0) {
      return <div className="fv-empty">{emptyText(listType)}</div>;
    }
    // Online is a filter of the friends list; its rows are friend rows.
    const type = listType === "online" ? "friend" : listType;

    return (
      <div className="fv-list">
        {list.map((item) => (
          <FriendItem
            key={item.id}
            friendship={item}
            type={type}
            onAccept={type === "incoming" ? () => acceptRequest(item.id) : undefined}
            onDecline={type === "incoming" || type === "outgoing" ? () => declineRequest(item.id) : undefined}
            onRemove={type === "friend" ? () => handleRemoveFriend(item) : undefined}
            onSendMessage={
              type === "friend"
                ? () => handleSendMessage(item.user_id, item.display_name ?? item.username)
                : undefined
            }
            onVoiceCall={type === "friend" ? () => initiateCall(item.user_id, "voice") : undefined}
            onVideoCall={type === "friend" ? () => initiateCall(item.user_id, "video") : undefined}
          />
        ))}
      </div>
    );
  }

  /** Search bar shown only on Online and All tabs */
  const hasRows = activeTab === "pending" ? incoming.length + outgoing.length > 0 : friends.length > 0;
  const showSearch = activeTab === "online" || activeTab === "all";

  return (
    <div className="friends-view">
      {/* Filters as floating pills; no title row — the tab names the view */}
      <div className="fv-header">
        <div className="fv-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={activeTab === "online"}
            className={`fv-tab${activeTab === "online" ? " active" : ""}`}
            onClick={() => handleTabChange("online")}
          >
            {t("friendsOnline")}
            {onlineFriends.length > 0 && (
              <span className="fv-tab-count">{onlineFriends.length}</span>
            )}
          </button>
          <button
            role="tab"
            aria-selected={activeTab === "all"}
            className={`fv-tab${activeTab === "all" ? " active" : ""}`}
            onClick={() => handleTabChange("all")}
          >
            {t("friendsAll")}
            {friends.length > 0 && (
              <span className="fv-tab-count">{friends.length}</span>
            )}
          </button>
          <button
            role="tab"
            aria-selected={activeTab === "pending"}
            className={`fv-tab${activeTab === "pending" ? " active" : ""}`}
            onClick={() => handleTabChange("pending")}
          >
            {t("friendsPending")}
            {(incoming.length + outgoing.length) > 0 && (
              <span className="fv-tab-count">{incoming.length + outgoing.length}</span>
            )}
          </button>
          {/* A phone has no room for four labelled pills: "Add Friend" becomes an icon at the
              row's end instead of scrolling out of sight. */}
          <button
            role="tab"
            aria-selected={activeTab === "add"}
            className={`fv-tab fv-tab-add${isMobile ? " fv-tab-add-icon" : ""}${activeTab === "add" ? " active" : ""}`}
            onClick={() => handleTabChange("add")}
            data-tour="add-friend-tab"
            title={isMobile ? t("addFriend") : undefined}
            aria-label={isMobile ? t("addFriend") : undefined}
          >
            {isMobile ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M19 8v6M22 11h-6" />
              </svg>
            ) : (
              t("addFriend")
            )}
          </button>
        </div>
      </div>

      {/* Content area */}
      <div className="fv-content">
        {/* Search */}
        {showSearch && (
          <div className="fv-search">
            <input
              className="fv-search-input"
              type="text"
              placeholder={t("friendSearchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        )}

        {failed && activeTab !== "add" && (
          <button className="fv-tab" onClick={() => void (activeTab === "pending" ? fetchRequests() : fetchFriends())}>
            {t("errorRetry")}
          </button>
        )}
        {activeTab === "add" ? (
          <FriendRequestForm />
        ) : failed && !hasRows ? null : isLoading && !hasRows ? (
          <div className="fv-empty">{t("loading")}</div>
        ) : activeTab === "online" ? (
          renderList(filteredOnline, "online")
        ) : activeTab === "all" ? (
          renderList(filteredAll, "friend")
        ) : (
          <div>
            {incoming.length > 0 && (
              <div className="fv-pending-section">
                <h3 className="fv-pending-title">{t("friendsIncoming")} — {incoming.length}</h3>
                {renderList(incoming, "incoming")}
              </div>
            )}
            {outgoing.length > 0 && (
              <div className="fv-pending-section">
                <h3 className="fv-pending-title">{t("friendsOutgoing")} — {outgoing.length}</h3>
                {renderList(outgoing, "outgoing")}
              </div>
            )}
            {incoming.length === 0 && outgoing.length === 0 && (
              <div className="fv-empty">{t("noPendingRequests")}</div>
            )}
          </div>
        )}
        {showSearch && friendless && !query && !preview && <FriendSuggestions />}
      </div>
    </div>
  );
}

export default FriendsView;
