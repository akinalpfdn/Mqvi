import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { hasBackLayer } from "../../utils/backStack";
import { useAuthStore } from "../../stores/authStore";
import { usePhoneChannelAccess } from "../../hooks/usePhoneChannelAccess";
import { useSwipePager } from "../../hooks/useSwipePager";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useServerUnreadTotals } from "../../hooks/useServerUnreadTotals";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useMessageStore } from "../../stores/messageStore";
import { useMobileStore, type MobileRoot } from "../../stores/mobileStore";
import { useProfileCardStore } from "../../stores/profileCardStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useServerStore } from "../../stores/serverStore";
import { useUIStore } from "../../stores/uiStore";
import DiscoveryOverlay from "../discovery/DiscoveryOverlay";
import PhoneFriends, { AddFriendButton } from "../friends/PhoneFriends";
import { useSettingsStore } from "../../stores/settingsStore";
import SettingsNav from "../settings/SettingsNav";
import BlurWarmup from "./BlurWarmup";
import ChannelTree from "./ChannelTree";
import { NewChatButton } from "./MobileInbox";
import DMSection from "./DMSection";
import MemberList from "./MemberList";
import type { MobileAppLayoutProps } from "./MobileAppLayout";
import MobileDrawer from "./MobileDrawer";
import { MemberDrawerPull } from "./memberDrawerPull";
import MobilePage from "./MobilePage";
import { MinimizeCall, useCallMotion } from "./useCallMotion";
import OngoingCallBar from "./OngoingCallBar";
import SplitPaneContainer from "./SplitPaneContainer";
import UserBar from "./UserBar";
import "./PhoneNavigation.css";

const roots = [
  { id: "chats", tour: undefined, path: "M21 11a9 9 0 0 1-13 8l-5 1.5L4.5 16A9 9 0 1 1 21 11ZM8 10h8M8 14h5" },
  { id: "servers", tour: "servers-section", path: "M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5" },
  { id: "friends", tour: "friends", path: "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M17 5a3.5 3.5 0 0 1 0 7M18 15q4 1 4 5" },
  { id: "settings", tour: "user-settings", path: "M3 7h4m6 0h8M3 17h8m6 0h4M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM17 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z" },
] as const;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Sample the damped spring from Motion Lab once. The compositor plays it on the SVG alone.
const iconBounce = Array.from({ length: 17 }, (_, frame) => {
  const t = frame / 16;
  const rebound = Math.sin(2 * Math.PI * t) * (1 - t);
  return { transform: `translateY(${-6 * rebound}px) scale(${1 + .28 * rebound})` };
});

function stopStretch(slot: HTMLElement) {
  const pill = slot.querySelector(".phone-nav-pill");
  pill?.getAnimations?.().forEach((animation) => animation.cancel());
  return pill;
}

type RootBarProps = {
  labels: Record<MobileRoot, string>;
  index: number;
  select: (index: number) => void;
  indicator: RefObject<HTMLSpanElement | null>;
};

function RootBar({ labels, index, select, indicator }: RootBarProps) {
  const { t } = useTranslation("common");
  const activeIcon = useRef<SVGSVGElement>(null);
  const previous = useRef(index);
  useLayoutEffect(() => {
    if (previous.current === index) return;
    previous.current = index;
    if (reducedMotion()) return;
    const bounce = activeIcon.current?.animate?.(iconBounce, 560);
    return () => bounce?.cancel();
  }, [index]);

  function choose(next: number) {
    if (next === index) return;
    select(next);
    const slot = indicator.current;
    if (slot && !reducedMotion()) {
      const scale = Math.abs(next - index) === 1 ? 1.7 : 1.9;
      stopStretch(slot)?.animate?.([
        { transform: "scaleX(1)", easing: "ease-in-out" },
        { transform: "scaleX(" + scale + ")", easing: "ease-in-out" },
        { transform: "scaleX(1)" },
      ], 480);
    }
  }

  const me = useAuthStore((s) => s.user?.id);
  const ownsActive = useServerStore((s) => !!me && s.servers.some((server) =>
    server.id === s.activeServerId && server.owner_id === me));
  const chats = useDMStore((s) => s.channels.reduce((sum, dm) =>
    sum + (dm.is_muted ? 0 : s.dmUnreadCounts[dm.id] ?? 0), 0));
  const friends = useFriendStore((s) => s.incoming.length);
  const { total: servers } = useServerUnreadTotals();
  const badges = { chats, servers, friends, settings: 0 };
  return (
    <nav className="phone-nav" aria-label={t("mobileNavigation")}>
      <span ref={indicator} className="phone-nav-indicator" aria-hidden="true"
        style={{ "--nav-position": index * 100 + "%" } as CSSProperties}>
        <span className="phone-nav-pill" />
      </span>
      {roots.map(({ id, path, tour }, position) => (
        <button key={id}
          data-tour={id === "settings" && ownsActive ? "user-settings phone-owner-settings" : tour}
          aria-current={position === index ? "page" : undefined}
          onClick={() => choose(position)}>
          <span className="phone-nav-icon">
            <svg ref={position === index ? activeIcon : null} width="22" height="22" viewBox="0 0 24 24"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={path} />
            </svg>
            {badges[id] > 0 && <b className="ch-tree-badge">{badges[id] > 99 ? "99+" : badges[id]}</b>}
          </span>
          {labels[id]}
        </button>
      ))}
    </nav>
  );
}

function useReadVisibleChannel(id: string | undefined) {
  const foreground = useAppFocusStore((s) => s.isForeground);
  const lastId = useMessageStore((s) => id ? s.messagesByChannel[id]?.at(-1)?.id : undefined);
  useEffect(() => {
    if (foreground && id && lastId) useReadStateStore.getState().markAsRead(id, lastId);
  }, [foreground, id, lastId]);
}

export default function PhoneNavigation({ sidebarProps, sendTyping, sendDMTyping }: MobileAppLayoutProps) {
  const { t } = useTranslation("common");
  const { t: tServers } = useTranslation("servers");
  const labels = { chats: t("mobileChats"), servers: tServers("servers"), friends: t("friends"), settings: t("settings") };
  const settingsOpen = useSettingsStore((s) => s.isOpen);
  const root = useMobileStore((s) => s.root);
  const serverId = useMobileStore((s) => s.serverPageId);
  const activeServerId = useServerStore((s) => s.activeServerId);
  const serverOpen = useServerStore((s) => !!serverId && s.activeServerId === serverId && s.servers.some((srv) => srv.id === serverId));
  const discovery = useUIStore((s) => s.discoveryOpen);
  const rightOpen = useMobileStore((s) => s.rightDrawerOpen);
  const drawer = useRef<HTMLDivElement>(null);
  const [peeking, setPeeking] = useState(false);
  const pullMembers = useCallback((distance: number) => {
    const el = drawer.current;
    if (!el) return;
    if (distance > 0) el.style.setProperty("--drawer-pull", distance + "px");
    else el.style.removeProperty("--drawer-pull");
    setPeeking(distance > 0);
  }, []);
  const closeRight = useMobileStore((s) => s.closeRightDrawer);
  const layout = useUIStore((s) => s.layout);
  const tab = useUIStore((s) => {
    const panel = s.panels[s.activePanelId];
    return panel?.tabs.find((item) => item.id === panel.activeTabId);
  });
  const { stack, minimize, restoring, enteringRoom, enterRoom } = useCallMotion(tab);
  const back = useUIStore((s) => s.backFromMobileTab);
  const index = roots.findIndex((item) => item.id === root);
  const showRoot = useMobileStore((s) => s.showRoot);
  const indicator = useRef<HTMLSpanElement>(null);
  const dragIndicator = useCallback((offset: number | null) => {
    const slot = indicator.current;
    if (!slot) return;
    if (offset === null) {
      delete slot.dataset.dragging;
      slot.style.removeProperty("--nav-drag");
      slot.style.removeProperty("--nav-scale");
      return;
    }
    if (!slot.hasAttribute("data-dragging")) {
      stopStretch(slot);
      slot.dataset.dragging = "";
    }
    slot.style.setProperty("--nav-drag", offset * 100 + "%");
    slot.style.setProperty("--nav-scale", String(1 + .7 * Math.sin(Math.abs(offset) * Math.PI)));
  }, []);
  const { track, neighbor, select, handlers } = useSwipePager(
    index, roots.length, !tab && !discovery && !serverOpen && !rightOpen,
    (next) => showRoot(roots[next].id), hasBackLayer, dragIndicator,
  );
  useBackHandler(closeRight, rightOpen);
  const accessible = usePhoneChannelAccess(tab);
  useReadVisibleChannel(accessible && tab?.type === "text" ? tab.channelId : undefined);

  // A profile in the members drawer can open a conversation without a list click.
  useLayoutEffect(() => {
    if (tab?.id) {
      closeRight();
      useUIStore.getState().closeDiscovery();
    }
  }, [tab?.id, closeRight]);

  useEffect(() => {
    if (serverId && !serverOpen) useMobileStore.getState().showRoot("servers");
  }, [serverId, serverOpen]);

  return (
    <div className="mqvi-app mobile phone-layout" inert={settingsOpen} aria-hidden={settingsOpen}>
      <BlurWarmup />
      <MobileDrawer drawerRef={drawer} preview={peeking} side="right" isOpen={rightOpen} onClose={closeRight}>
        {(rightOpen || peeking) && <MemberList key={activeServerId} phone />}
      </MobileDrawer>
      <div className="app-body" inert={rightOpen}>
        <OngoingCallBar enteringRoom={enteringRoom} onReturn={restoring} onToggleMute={sidebarProps.onToggleMute} onDisconnect={sidebarProps.onDisconnect} />
        <div className="phone-stack" ref={stack}>
          {/* Keep the originating list mounted beneath a detail to preserve its scroll and filters. */}
          <div className="phone-home" inert={!!tab || discovery} aria-hidden={!!tab || discovery}>
            <div className="phone-pager">
              <div className="phone-track" ref={track} {...handlers}>
                {roots.map(({ id }, position) => {
                  const preview = position !== index;
                  if (preview && position !== neighbor) return null;
                  return (
                    <div className="phone-content" key={id} data-side={Math.sign(position - index)}
                      inert={preview} aria-hidden={preview}>
                      {id !== "servers" && <header className="phone-header panel-tab-bar mobile">
                        <h1 className="panel-tab-title"><span className="panel-tab-title-label">{labels[id]}</span></h1>
                        {id === "chats" && !tab && <NewChatButton />}
                        {id === "friends" && !tab && !preview && <AddFriendButton />}
                      </header>}
                      {id === "chats" && (
                        <DMSection standalone onShowUserCard={(user, top, left) => useProfileCardStore.setState({ target: { user, top, left } })} />
                      )}
                      {id === "servers" && (
                        <MemberDrawerPull.Provider value={pullMembers}>
                          <ChannelTree serversOnly preview={preview} onVoiceEntry={enterRoom} onJoinVoice={sidebarProps.onJoinVoice} />
                        </MemberDrawerPull.Provider>
                      )}
                      {id === "friends" && <PhoneFriends preview={preview} />}
                      {id === "settings" && <SettingsNav standalone preview={preview}
                        account={<UserBar {...sidebarProps} settingsHeader />} />}
                    </div>
                  );
                })}
              </div>
            </div>
            {!serverOpen && <RootBar labels={labels} index={index} select={select} indicator={indicator} />}
          </div>
          {discovery && !tab && <DiscoveryOverlay phone />}
          {tab && accessible && (
            <MinimizeCall.Provider value={minimize}>
              <MobilePage key={tab.id} onBack={minimize ?? (() => back(tab.id))}>
                <div className="main-area">
                  <SplitPaneContainer node={layout} sendTyping={sendTyping} sendDMTyping={sendDMTyping} />
                </div>
              </MobilePage>
            </MinimizeCall.Provider>
          )}
        </div>
      </div>
    </div>
  );
}
