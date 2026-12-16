/**
 * PanelTabBar — the panel's row of floating tab cards, draggable VS Code-style.
 * Each panel always shows its own row. Tabs can be dragged between panels; the row itself is a
 * drop target for merge. Its right end holds the active view's header buttons (PanelHeaderActions):
 * there is no separate header row under the tabs.
 *
 * Phones use this row as a detail header. Narrow desktop windows retain the drawer.
 */

import VoiceChatBadge from "../voice/VoiceChatBadge";
import { useVoiceUnread } from "../../stores/voiceMessageStore";
import SharedContentButton from "../chat/SharedContent";
import { MinimizeCall } from "./useCallMotion";
import { useContext } from "react";
import { usePanelDrag } from "./usePanelDrag";
import { useTabFlight } from "./useTabFlight";
import { useTranslation } from "react-i18next";
import { useSpotlightStore } from "../../stores/spotlightStore";
import { handleBack, hasBackLayer } from "../../utils/backStack";
import { RoomStatus } from "./CallStatus";
import { useUIStore, type Tab } from "../../stores/uiStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { resolveAssetUrl } from "../../utils/constants";
import { useDMStore } from "../../stores/dmStore";
import { authorAvatarURL } from "../../utils/deletedUser";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";

type PanelTabBarProps = {
  panelId: string;
  /** Receives the element the active view's header buttons are rendered into. */
  onActionsSlot?: (el: HTMLDivElement | null) => void;
};

function RoomTabBadge({ channelId }: { channelId: string }) {
  const unread = useVoiceUnread(channelId);
  return <VoiceChatBadge count={unread} />;
}

function PanelTabBar({ panelId, onActionsSlot }: PanelTabBarProps) {
  const { t } = useTranslation("common");
  const isMobile = useIsMobile();
  const phone = useUIStore((s) => s.singleConversation);
  const minimize = useContext(MinimizeCall);
  const backFromMobileTab = useUIStore((s) => s.backFromMobileTab);
  const panel = useUIStore((s) => s.panels[panelId]);
  const activePanelId = useUIStore((s) => s.activePanelId);
  const setActiveTab = useUIStore((s) => s.setActiveTab);
  const closeTab = useUIStore((s) => s.closeTab);
  const drag = usePanelDrag(panelId, !isMobile);

  // Mobile-only: hamburger (sidebar) + members drawer toggles inside the tab bar.
  // On desktop these come from the regular sidebar layout.
  const leftDrawerOpen = useMobileStore((s) => s.leftDrawerOpen);
  const rightDrawerOpen = useMobileStore((s) => s.rightDrawerOpen);
  const openLeftDrawer = useMobileStore((s) => s.openLeftDrawer);
  const closeLeftDrawer = useMobileStore((s) => s.closeLeftDrawer);
  const openRightDrawer = useMobileStore((s) => s.openRightDrawer);
  const closeRightDrawer = useMobileStore((s) => s.closeRightDrawer);

  const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
  const strip = useTabFlight(!isMobile && activePanelId === panelId ? active?.channelId : undefined);
  if (!panel || (!panel.tabs.length && !isMobile)) return null;
  const inCall = active?.type === "voice" || active?.type === "screen" || active?.type === "p2p";
  const isActivePanel = activePanelId === panelId;
  let barClass = "panel-tab-bar";
  if (isActivePanel) barClass += " active-panel";
  if (isMobile) barClass += " mobile";

  return (
    <div className={barClass}>
      {isMobile && phone && panel.activeTabId && (
        <button className="panel-tab-nav-btn" data-tour="phone-back" aria-label={inCall ? t("voice:minimize") : t("back")}
          onClick={() => {
            // During the voice tour this is the highlighted minimize control.
            // The hardware back gesture still dismisses the spotlight first.
            if (inCall && !useSpotlightStore.getState().tour && hasBackLayer()) handleBack();
            else if (inCall && minimize) minimize();
            else if (panel.activeTabId) backFromMobileTab(panel.activeTabId);
          }}>
          <svg className="phone-back-icon" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={inCall ? "m5 9 7 7 7-7" : "m15 5-7 7 7 7"} />
          </svg>
        </button>
      )}
      {isMobile && !phone && (
        <button
          className="panel-tab-nav-btn"
          onClick={leftDrawerOpen ? closeLeftDrawer : openLeftDrawer}
          data-tour="menu"
          title={t("openSidebar")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="3" y1="6" x2="21" y2="6" />
            <line x1="3" y1="12" x2="21" y2="12" />
            <line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>
      )}

      {isMobile && <MobileTitle tab={active} />}

      {/* Mobile-only: members drawer toggle. Not in a DM, which has no server members. */}
      {isMobile && active?.type !== "dm" && active?.type !== "p2p" && (
        <button
          className="panel-tab-nav-btn"
          onClick={rightDrawerOpen ? closeRightDrawer : openRightDrawer}
          title={rightDrawerOpen ? t("closeMembers") : t("openMembers")}
          aria-label={rightDrawerOpen ? t("closeMembers") : t("openMembers")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
        </button>
      )}

      {!isMobile && (
      <div className="panel-tabs" ref={strip}>
      {panel.tabs.map((tab) => {
        const isActive = tab.id === panel.activeTabId;
        const isVoice = tab.type === "voice";
        const isScreen = tab.type === "screen";

        let tabClass = "panel-tab";
        if (isActive) tabClass += " active";
        if (isVoice) tabClass += " tab-voice";
        if (isScreen) tabClass += " tab-screen";

        return (
          <div
            key={tab.id}
            className={tabClass}
            onDragStart={(event) => event.preventDefault()}
            onPointerDown={(event) => drag.begin(event, tab)}
            onClick={(event) => {
              if (drag.suppressClick(event)) return;
              setActiveTab(panelId, tab.id);
            }}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                closeTab(panelId, tab.id);
              }
            }}
          >
            {/* Server icon — disambiguates same-named channels across servers */}
            {tab.serverInfo && (
              <span className="tab-server-icon" title={tab.serverInfo.serverName}>
                {tab.serverInfo.serverIconUrl ? (
                  <img
                    src={resolveAssetUrl(tab.serverInfo.serverIconUrl)}
                    alt={tab.serverInfo.serverName}
                    className="tab-server-img"
                  />
                ) : (
                  <span className="tab-server-fallback">
                    {tab.serverInfo.serverName.charAt(0).toUpperCase()}
                  </span>
                )}
              </span>
            )}

            {/* Type icon */}
            <span className="tab-icon">
              {tab.type === "text" && "#"}
              {tab.type === "voice" && "\uD83D\uDD0A"}
              {tab.type === "screen" && "\uD83D\uDDA5"}
              {tab.type === "dm" && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              )}
              {tab.type === "friends" && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                  <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              )}
              {(tab.type === "guide" || tab.type === "discovery") && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z" />
                </svg>
              )}
              {tab.type === "p2p" && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
                </svg>
              )}
            </span>

            {/* Label */}
            <span className="tab-label">{tab.label}</span>

            {(isVoice || isScreen) && !isActive && <RoomTabBadge channelId={tab.channelId} />}

            {/* Unread dot — shown on inactive tabs with unread messages */}
            {tab.hasUnread && !isActive && (
              <span className="panel-tab-dot" />
            )}

            {/* Close */}
            <button
              className="panel-tab-close"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(panelId, tab.id);
              }}
              title={t("closeTab")}
            >
              ✕
            </button>
          </div>
        );
      })}
      </div>
      )}

      {/* The active view's header buttons (pins, search, calls) */}
      <div className="panel-tab-actions" ref={onActionsSlot} />
    </div>
  );
}

/** The phone header's title: the active conversation, a DM's with the other party's avatar. */
function MobileTitle({ tab }: { tab: Tab | undefined }) {
  const otherUser = useDMStore((s) =>
    tab?.type === "dm" ? s.channels.find((c) => c.id === tab.channelId)?.other_user : undefined
  );
  const phone = useUIStore((s) => s.singleConversation);
  if (!tab) return <span className="panel-tab-title" />;
  if (phone && (tab.type === "voice" || tab.type === "screen")) {
    return <span className="panel-tab-title">
      <span className="ocb-info">
        <span className="panel-tab-title-label" dir="auto">{tab.label}</span>
        <span className="ocb-status"><RoomStatus channelId={tab.channelId} /></span>
      </span>
    </span>;
  }
  return (
    <span className="panel-tab-title">
      {otherUser ? (
        <UserAvatarButton user={otherUser} label={tab.label}>
          <Avatar name={tab.label} avatarUrl={authorAvatarURL(otherUser)} size={28} />
        </UserAvatarButton>
      ) : (
        <span className="tab-icon">
          {tab.type === "text" && "#"}
          {tab.type === "voice" && "\uD83D\uDD0A"}
          {tab.type === "screen" && "\uD83D\uDDA5"}
        </span>
      )}
      {tab.type === "dm" || tab.type === "text" ? (
        <SharedContentButton key={tab.id} mobile mode={tab.type} channelId={tab.channelId}
          serverId={tab.serverInfo?.serverId} name={tab.label} />
      ) : <span className="panel-tab-title-label">{tab.label}</span>}
    </span>
  );
}

export default PanelTabBar;
