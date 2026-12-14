import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useServerStore } from "../../stores/serverStore";
import { useUIStore } from "../../stores/uiStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useActiveMembers } from "../../stores/memberStore";
import { useJoinRequestStore } from "../../stores/joinRequestStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import { hasPermission, Permissions } from "../../utils/permissions";
import { resolveAssetUrl } from "../../utils/constants";
import ContextMenu from "../shared/ContextMenu";
import ServerVoicePopup from "./ServerVoicePopup";
import { VerifiedBadge } from "../discovery/DiscoveryBadges";
import { useContextMenu, type ContextMenuItem } from "../../hooks/useContextMenu";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import { useConfirm } from "../../hooks/useConfirm";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import MobilePage from "./MobilePage";
import MobileServers, { ServerIcon } from "./MobileServers";
import { InboxSearch, InboxSheetHeader } from "./MobileInbox";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import { openMobileServer } from "../../stores/shared/mobileServer";
import { useChannelStore } from "../../stores/channelStore";
import { BackPriority } from "../../utils/backStack";
import { useMobileStore } from "../../stores/mobileStore";

const VOICE_POPUP_HOVER_MS = 300;
/** Long enough to cross from the server icon into the popup. */
const VOICE_POPUP_CLOSE_MS = 200;

type ServerListProps = {
  phone?: boolean;
  preview?: boolean;
  onAddServer: () => void;
  onCreateChannel: () => void;
  onInviteServer: (serverId: string, serverName: string) => void;
  onMuteServer: (serverId: string, x: number, y: number) => void;
  /** Renders categories + channels for the active expanded server. */
  renderServerBody: (serverId: string, filter?: string) => ReactNode;
};

function ServerList({
  phone = false,
  preview = false,
  onAddServer,
  onCreateChannel,
  onInviteServer,
  onMuteServer,
  renderServerBody,
}: ServerListProps) {
  const { t } = useTranslation("common");
  const openMembers = useMobileStore((s) => s.openRightDrawer);
  const pageId = useMobileStore((s) => phone ? s.serverPageId : null);
  const [actionId, setActionId] = useState<string | null>(null);
  const { t: tServers } = useTranslation("servers");
  const { t: tCh } = useTranslation("channels");
  const { t: tE2EE } = useTranslation("e2ee");
  const { t: tSettings } = useTranslation("settings");

  const toggleSection = useSidebarStore((s) => s.toggleSection);
  const expandSection = useSidebarStore((s) => s.expandSection);
  const expandedSections = useSidebarStore((s) => s.expandedSections);

  const servers = useServerStore((s) => s.servers);
  const activeServerId = useServerStore((s) => s.activeServerId);
  const setActiveServer = useServerStore((s) => s.setActiveServer);
  const reorderServers = useServerStore((s) => s.reorderServers);
  const mutedServerIds = useServerStore((s) => s.mutedServerIds);
  const unmuteServer = useServerStore((s) => s.unmuteServer);
  const activeServer = useServerStore((s) => s.activeServer);
  const leaveServer = useServerStore((s) => s.leaveServer);
  const toggleServerE2EE = useServerStore((s) => s.toggleE2EE);

  const markAllAsRead = useReadStateStore((s) => s.markAllAsRead);
  const getServerUnreadTotal = useReadStateStore((s) => s.getServerUnreadTotal);
  const openSettings = useSettingsStore((s) => s.openSettings);
  const openDiscovery = useUIStore((s) => s.openDiscovery);
  const addToast = useToastStore((s) => s.addToast);
  const currentUser = useAuthStore((s) => s.user);
  const members = useActiveMembers();

  const confirmDialog = useConfirm();
  const { menuState, openMenu, closeMenu } = useContextMenu();
  // iOS has no right click and never turns a long press into one.
  const longPressMenu = useLongPressContextMenu();

  const currentMember = members.find((m) => m.id === currentUser?.id);
  const canManageChannels = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.ManageChannels)
    : false;
  const canManageInvites = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.ManageInvites)
    : false;
  const canApproveMembers = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.ApproveMembers)
    : false;

  // Pending join-request count for the active server's badge. Only perm-holders may read the
  // count endpoint (perm-gated server-side); the WS join_request_update event keeps it fresh.
  const pendingJoinCount = useJoinRequestStore((s) => s.pendingCounts[activeServerId ?? ""] ?? 0);
  const fetchJoinRequestCount = useJoinRequestStore((s) => s.fetchCount);

  useEffect(() => {
    if (!preview && (!phone || pageId === activeServerId) && activeServerId && canApproveMembers) {
      fetchJoinRequestCount(activeServerId);
    }
  }, [preview, phone, pageId, activeServerId, canApproveMembers, fetchJoinRequestCount]);

  function isSectionExpanded(key: string): boolean {
    return expandedSections[key] ?? true;
  }

  const [dragServerId, setDragServerId] = useState<string | null>(null);
  const [serverDropIndicator, setServerDropIndicator] = useState<{
    serverId: string;
    position: "above" | "below";
  } | null>(null);

  // ─── Voice presence hover popup ───
  const [voiceHover, setVoiceHover] = useState<{ serverId: string; top: number; left: number } | null>(null);
  const voiceHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A hover preview needs a pointer that hovers. On touch the WebView fakes mouseenter on a tap,
  // and the preview, which takes taps for its avatars, then covered the channels until dismissed.
  const canHover = useMediaQuery("(hover: hover)");

  function clearVoiceHoverTimer() {
    if (voiceHoverTimer.current) {
      clearTimeout(voiceHoverTimer.current);
      voiceHoverTimer.current = null;
    }
  }

  function handleServerMouseEnter(e: React.MouseEvent, serverId: string) {
    if (dragServerId || !canHover) return; // not while dragging, nor on touch
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    clearVoiceHoverTimer();
    voiceHoverTimer.current = setTimeout(() => {
      setVoiceHover({ serverId, top: rect.top, left: rect.right + 8 });
    }, VOICE_POPUP_HOVER_MS);
  }

  // Not at once: the pointer crosses a gap to reach the popup, whose avatars open profile cards.
  function handleServerMouseLeave() {
    clearVoiceHoverTimer();
    voiceHoverTimer.current = setTimeout(() => setVoiceHover(null), VOICE_POPUP_CLOSE_MS);
  }

  useEffect(() => clearVoiceHoverTimer, []);

  // A profile card opened from the preview's avatars would sit under it (the preview is drawn
  // above everything); the card is the user's focus now, so the preview goes.
  useEffect(
    () =>
      useProfileCardStore.subscribe((state, prev) => {
        if (state.target && !prev.target) {
          clearVoiceHoverTimer();
          setVoiceHover(null);
        }
      }),
    []
  );

  function handleServerDragStart(e: React.DragEvent, serverId: string) {
    e.stopPropagation();
    setDragServerId(serverId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/server", serverId);
  }

  function handleServerDragOver(e: React.DragEvent, serverId: string) {
    if (!dragServerId) return;
    if (dragServerId === serverId) {
      e.preventDefault();
      setServerDropIndicator(null);
      return;
    }

    e.preventDefault();
    e.dataTransfer.dropEffect = "move";

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const pos: "above" | "below" = e.clientY < midY ? "above" : "below";
    setServerDropIndicator({ serverId, position: pos });
  }

  function handleServerDragLeave() {
    setServerDropIndicator(null);
  }

  function handleServerDrop(e: React.DragEvent, targetServerId: string) {
    e.preventDefault();
    setServerDropIndicator(null);

    const dragId = dragServerId;
    setDragServerId(null);

    if (!dragId || dragId === targetServerId) return;

    const ordered = [...servers];
    const dragIdx = ordered.findIndex((s) => s.id === dragId);
    const targetIdx = ordered.findIndex((s) => s.id === targetServerId);
    if (dragIdx === -1 || targetIdx === -1) return;

    const [dragged] = ordered.splice(dragIdx, 1);

    let insertIdx = ordered.findIndex((s) => s.id === targetServerId);
    if (insertIdx === -1) insertIdx = ordered.length;

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    if (e.clientY >= midY) insertIdx += 1;

    ordered.splice(insertIdx, 0, dragged);

    const items = ordered.map((s, idx) => ({ id: s.id, position: idx }));
    reorderServers(items).then((ok) => {
      if (!ok) addToast("error", tServers("reorderError"));
    });
  }

  function handleServerDragEnd() {
    setDragServerId(null);
    setServerDropIndicator(null);
  }

  function handleServerClick(serverId: string) {
    if (serverId === activeServerId) return;
    setActiveServer(serverId);
  }

  function handleServerContextMenu(e: React.MouseEvent, serverId: string, serverName: string) {
    if (phone) {
      e.preventDefault();
      setActionId(serverId);
    } else openMenu(e, actions(serverId, serverName, e.clientX, e.clientY));
  }

  function actions(serverId: string, serverName: string, x: number, y: number): ContextMenuItem[] {
    const isMuted = mutedServerIds.has(serverId);
    const target = activeServer?.id === serverId ? activeServer : servers.find((s) => s.id === serverId);
    const isOwner = !!currentUser && target?.owner_id === currentUser.id;
    const canInvite = serverId === activeServerId ? canManageInvites : !phone;
    const canAccessSettings = serverId === activeServerId && currentMember
      ? hasPermission(currentMember.effective_permissions, Permissions.Admin)
      : false;

    return [
      ...(phone && pageId === serverId && activeServerId === serverId
        ? [{ label: t("quickSwitcher"), onClick: () => useUIStore.getState().toggleQuickSwitcher() }]
        : []),
      ...(canAccessSettings
        ? [{ label: tServers("serverSettings"), onClick: () => openSettings("server-general"), tour: "server-settings" }]
        : []),
      {
        label: tServers("markAllAsRead"),
        onClick: async () => {
          const ok = await markAllAsRead(serverId);
          if (ok) addToast("success", tServers("allMarkedAsRead"));
        },
      },
      ...(canInvite
        ? [{ label: tServers("inviteFriends"), onClick: () => onInviteServer(serverId, serverName) }]
        : []),
      ...(isOwner && activeServerId === serverId && target.e2ee_enabled !== undefined
        ? [{
            label: target.e2ee_enabled ? tE2EE("disableE2EE") : tE2EE("enableE2EE"),
            onClick: async () => {
              const newState = !target.e2ee_enabled;
              const confirmed = await confirmDialog({
                title: newState ? tE2EE("enableE2EE") : tE2EE("disableE2EE"),
                message: newState ? tE2EE("enableE2EEConfirmServer") : tE2EE("disableE2EEConfirmServer"),
                confirmLabel: newState ? tE2EE("enableE2EE") : tE2EE("disableE2EE"),
                danger: !newState,
              });
              if (!confirmed) return;
              const ok = await toggleServerE2EE(serverId, newState);
              if (ok) {
                addToast("success", newState ? tE2EE("e2eeEnabled") : tE2EE("e2eeDisabled"));
              } else {
                addToast("error", tE2EE("e2eeToggleFailed"));
              }
            },
          }]
        : []),
      isMuted
        ? {
            label: tServers("unmuteServer"),
            onClick: async () => {
              const ok = await unmuteServer(serverId);
              if (ok) addToast("success", tServers("serverUnmuted"));
            },
            separator: true,
          }
        : {
            label: tServers("muteServer"),
            onClick: () => onMuteServer(serverId, x, y),
            separator: true,
          },
      {
        label: tServers("leaveServer"),
        danger: true,
        disabled: isOwner,
        onClick: async () => {
          if (isOwner) return;
          const confirmed = await confirmDialog({
            title: tServers("leaveServer"), message: tServers("confirmLeave", { name: serverName }),
            confirmLabel: tServers("leaveServer"), danger: true,
          });
          if (!confirmed || !useServerStore.getState().servers.some((s) => s.id === serverId)) return;
          const ok = await leaveServer(serverId);
          if (ok) addToast("success", tServers("serverLeft"));
          else addToast("error", t("somethingWentWrong"));
        },
        separator: true,
      },
    ];
  }

  const page = pageId && pageId === activeServerId ? servers.find((srv) => srv.id === pageId) : null;
  const actionTarget = actionId ? servers.find((s) => s.id === actionId) : undefined;
  if (actionId && !actionTarget) setActionId(null);
  const closeActions = () => setActionId(null);
  const backToServers = () => useMobileStore.getState().showRoot("servers");
  const joinRequests = canApproveMembers && pendingJoinCount > 0 && (
    <button
      className="ch-tree-join-requests"
      onClick={() => openSettings("join-requests")}
      title={tSettings("joinRequests")}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <line x1="19" y1="8" x2="19" y2="14" />
        <line x1="22" y1="11" x2="16" y2="11" />
      </svg>
      <span className="ch-tree-join-requests-label">{tSettings("joinRequests")}</span>
      <span className="ch-tree-join-requests-badge">
        {pendingJoinCount > 99 ? "99+" : pendingJoinCount}
      </span>
    </button>
  );

  return (
    <>
      {phone ? (
        <MobileServers covered={!!page} add={onAddServer} open={openMobileServer} more={handleServerContextMenu} />
      ) : (
      <div className="ch-tree-section">
        <button
          className="ch-tree-section-header"
          onClick={() => toggleSection("servers")}
          data-tour={isSectionExpanded("servers") ? undefined : "servers-section"}
        >
          <Chevron expanded={isSectionExpanded("servers")} />
          <span>{tServers("servers")}</span>
        </button>

        {isSectionExpanded("servers") && (
          <div className="ch-tree-section-body">
            <button
              className="ch-tree-item ch-tree-add-server"
              onClick={onAddServer}
              data-tour="add-server"
            >
              <span className="ch-tree-icon">+</span>
              <span className="ch-tree-label">{tServers("addServer")}</span>
            </button>

            <button
              className="ch-tree-item ch-tree-add-server"
              onClick={openDiscovery}
              data-tour="discover"
            >
              <span className="ch-tree-icon">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
                </svg>
              </span>
              <span className="ch-tree-label">{tServers("discover")}</span>
            </button>

            {servers.map((srv) => {
              const srvKey = `srv:${srv.id}`;
              const isActive = srv.id === activeServerId;
              const srvExpanded = isSectionExpanded(srvKey);

              function handleSrvHeaderClick() {
                if (!isActive) {
                  handleServerClick(srv.id);
                  expandSection(srvKey);
                } else {
                  toggleSection(srvKey);
                }
              }

              const srvDropPos = serverDropIndicator?.serverId === srv.id ? serverDropIndicator.position : null;
              const isSrvDragging = dragServerId === srv.id;

              return (
                <div
                  key={srv.id}
                  className={`ch-tree-server-group${isSrvDragging ? " srv-dragging" : ""}${srvDropPos === "above" ? " srv-drop-above" : ""}${srvDropPos === "below" ? " srv-drop-below" : ""}`}
                  draggable
                  onDragStart={(e) => handleServerDragStart(e, srv.id)}
                  onDragOver={(e) => handleServerDragOver(e, srv.id)}
                  onDragLeave={handleServerDragLeave}
                  onDrop={(e) => handleServerDrop(e, srv.id)}
                  onDragEnd={handleServerDragEnd}
                >
                  <div className="ch-tree-server-header-row">
                    <button
                      className={`ch-tree-server-header${isActive ? " active" : ""}${mutedServerIds.has(srv.id) ? " muted" : ""}`}
                      onClick={handleSrvHeaderClick}
                      data-tour={srv.owner_id && srv.owner_id === currentUser?.id ? "server owned-server" : "server"}
                      onContextMenu={(e) => handleServerContextMenu(e, srv.id, srv.name)}
                      {...longPressMenu}
                      onMouseEnter={(e) => handleServerMouseEnter(e, srv.id)}
                      onMouseLeave={handleServerMouseLeave}
                    >
                      <Chevron expanded={srvExpanded && isActive} />
                      {srv.icon_url ? (
                        <img
                          src={resolveAssetUrl(srv.icon_url)}
                          alt={srv.name}
                          className="ch-tree-server-icon"
                        />
                      ) : (
                        <span className="ch-tree-server-icon-fallback">
                          {srv.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <span className="ch-tree-server-title">
                        <span className="ch-tree-server-name">{srv.name}</span>
                        {srv.verified && <VerifiedBadge size={13} />}
                      </span>
                      {!mutedServerIds.has(srv.id) && (() => {
                        const total = getServerUnreadTotal(srv.id);
                        return total > 0 ? (
                          <span className="ch-tree-server-badge">{total > 99 ? "99+" : total}</span>
                        ) : null;
                      })()}
                    </button>
                    {isActive && canManageChannels && (
                      <button
                        className="ch-tree-server-add"
                        title={tCh("createChannelOrCategory")}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCreateChannel();
                        }}
                      >
                        +
                      </button>
                    )}
                  </div>

                  {isActive && joinRequests}

                  {isActive && srvExpanded && renderServerBody(srv.id)}
                </div>
              );
            })}
          </div>
        )}
      </div>

      )}

      {actionTarget && (
        <MobileBottomSheet expanded isOpen onClose={closeActions}>
          <section className="inbox-actions" role="dialog" aria-label={actionTarget.name}
            onKeyDown={(e) => { if (e.key === "Escape") closeActions(); }}>
            <InboxSheetHeader title={actionTarget.name} close={closeActions} focusClose />
            {actions(actionTarget.id, actionTarget.name, 0, 0).map((item) => (
              <button key={item.label} className={item.danger ? "mobile-bs-action destructive" : "mobile-bs-action"}
                disabled={item.disabled} data-tour={item.tour} onClick={() => { closeActions(); item.onClick(); }}>
                {item.label}
              </button>
            ))}
          </section>
        </MobileBottomSheet>
      )}

      {page && (
        <MobilePage key={page.id} priority={BackPriority.Server} onBack={backToServers} onSwipeLeft={openMembers}>
          <header className="phone-header panel-tab-bar mobile">
            <button className="panel-tab-nav-btn" data-tour="phone-server-back" aria-label={t("back")} onClick={backToServers}>
              <svg width="24" height="24" viewBox="0 0 24 24" strokeWidth="2" aria-hidden="true">
                <path d="m15 5-7 7 7 7" />
              </svg>
            </button>
            <h2 className="panel-tab-title phone-server-detail"><ServerIcon server={page} /><span className="panel-tab-title-label">{page.name}</span></h2>
            {canManageChannels && <button className="panel-tab-nav-btn" aria-label={tCh("createChannelOrCategory")} onClick={onCreateChannel}>
              <svg viewBox="0 0 24 24" strokeWidth="2" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>
            </button>}
            <button className="panel-tab-nav-btn" aria-label={t("members")} onClick={openMembers}>
              <svg width="22" height="22" viewBox="0 0 24 24" strokeWidth="2" aria-hidden="true">
                <circle cx="9" cy="8" r="4" /><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M17 5a3.5 3.5 0 0 1 0 7M18 15q4 1 4 5" />
              </svg>
            </button>
            <button className="panel-tab-nav-btn" aria-label={t("more")} data-tour={page.owner_id === currentUser?.id ? "owned-server" : undefined} onClick={(e) => handleServerContextMenu(e, page.id, page.name)}>
              <svg viewBox="0 0 24 24" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5h.01M12 12h.01M12 19h.01" />
              </svg>
            </button>
          </header>
          <div className="ch-tree phone-channels">
            {joinRequests}
            <ServerChannels id={page.id} render={renderServerBody} />
          </div>
        </MobilePage>
      )}

      <ContextMenu state={menuState} onClose={closeMenu} />

      {voiceHover && (
        <ServerVoicePopup
          serverId={voiceHover.serverId}
          anchorTop={voiceHover.top}
          anchorLeft={voiceHover.left}
          onMouseEnter={clearVoiceHoverTimer}
          onMouseLeave={handleServerMouseLeave}
        />
      )}
    </>
  );
}

function ServerChannels({ id, render }: { id: string; render: ServerListProps["renderServerBody"] }) {
  const { t } = useTranslation("servers");
  const [filter, setFilter] = useState("");
  const failed = useChannelStore((s) => s.failedServerId === id);
  const loading = useChannelStore((s) => s.isLoading);
  const empty = useChannelStore((s) => !s.categories.length);
  return <>
    {failed && <button className="phone-server-retry" onClick={() => openMobileServer(id)}>{t("retryChannels")}</button>}
    {empty && !failed && <div className="phone-server-empty" role="status">{t(loading ? "common:loading" : "channels:noChannels")}</div>}
    {!empty && <>
      <InboxSearch query={filter} onChange={setFilter} label={t("channels:searchChannels")} />
      {render(id, filter)}
    </>}
  </>;
}

export default ServerList;

function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <span className={`ch-tree-chevron${expanded ? " expanded" : ""}`}>
      &#x276F;
    </span>
  );
}
