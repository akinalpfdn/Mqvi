/**
 * MobileAppLayout — Mobile layout orchestrator.
 *
 * Rendered when useIsMobile() is true. Hooks remain in AppLayout;
 * this component only manages mobile layout structure.
 *
 * Touch devices use PhoneNavigation. Narrow desktop windows keep the drawer layout:
 * - Hamburger + members buttons live inside PanelTabBar (mobile-only) — saves a row
 * - MobileDrawer left (Sidebar) / right (MemberList)
 * - OngoingCallBar above the content while a call runs off screen
 * - SplitPaneContainer (single panel, no split), one conversation at a time
 *
 * Swipe: left-edge → sidebar drawer, right-edge → members drawer.
 */

import { useLayoutEffect } from "react";
import PhoneNavigation from "./PhoneNavigation";
import { useUIStore } from "../../stores/uiStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useSwipeGesture } from "../../hooks/useSwipeGesture";
import { useIsTouch, useMediaQuery } from "../../hooks/useMediaQuery";
import { getCapacitorPlatform } from "../../utils/constants";
import MobileDrawer from "./MobileDrawer";
import BlurWarmup from "./BlurWarmup";
import Sidebar from "./Sidebar";
import MemberList from "./MemberList";
import SplitPaneContainer from "./SplitPaneContainer";
import OngoingCallBar from "./OngoingCallBar";

type MobileAppLayoutProps = {
  sidebarProps: {
    onJoinVoice: (channelId: string) => void;
    onToggleMute: () => void;
    onToggleDeafen: () => void;
    onToggleScreenShare: () => void;
    onDisconnect: () => void;
  };
  sendTyping: (channelId: string) => void;
  sendDMTyping: (dmChannelId: string) => void;
};

function MobileAppLayout({
  sidebarProps,
  sendTyping,
  sendDMTyping,
}: MobileAppLayoutProps) {
  const layout = useUIStore((s) => s.layout);
  const setSingleConversation = useUIStore((s) => s.setSingleConversation);

  // A phone shows one conversation and has no tabs to close them with. Touch, not width: a desktop
  // window narrowed for a moment keeps its tabs for when it is widened again.
  const isTouch = useIsTouch();
  // Keep the live split layout behind portrait navigation so closing/revoking a tab
  // also removes it from the landscape view.
  const tablet = useMediaQuery("(min-width: 600px) and (min-height: 600px)");
  useLayoutEffect(() => {
    setSingleConversation(isTouch, isTouch && tablet);
    return () => setSingleConversation(false);
  }, [isTouch, tablet, setSingleConversation]);

  const leftDrawerOpen = useMobileStore((s) => s.leftDrawerOpen);
  const rightDrawerOpen = useMobileStore((s) => s.rightDrawerOpen);
  const openLeftDrawer = useMobileStore((s) => s.openLeftDrawer);
  const closeLeftDrawer = useMobileStore((s) => s.closeLeftDrawer);
  const openRightDrawer = useMobileStore((s) => s.openRightDrawer);
  const closeRightDrawer = useMobileStore((s) => s.closeRightDrawer);

  // Drawer close is handled explicitly by ChannelTree on manual channel click,
  // NOT by watching selectedChannelId — server switch auto-selects channels
  // and we don't want to close the drawer during server browsing.

  // Edge swipe → open drawers.
  // Android: disabled — system back gesture conflicts with left edge swipe.
  //   Users use hamburger/members buttons instead.
  // iOS: edge swipe works (no system back gesture conflict).
  const isAndroid = getCapacitorPlatform() === "android";
  const swipeHandlers = useSwipeGesture({
    onSwipeRight: isAndroid ? undefined : openLeftDrawer,
    onSwipeLeft: isAndroid ? undefined : openRightDrawer,
    edgeWidth: 30,
    threshold: 30,
    velocityThreshold: 0.15,
  });

  if (isTouch) {
    return <PhoneNavigation sidebarProps={sidebarProps} sendTyping={sendTyping} sendDMTyping={sendDMTyping} />;
  }

  return (
    <div className="mqvi-app mobile" {...swipeHandlers}>
      {/* Left drawer — Sidebar */}
      <BlurWarmup />

      <MobileDrawer
        isOpen={leftDrawerOpen}
        onClose={closeLeftDrawer}
        side="left"
      >
        <Sidebar {...sidebarProps} />
      </MobileDrawer>

      {/* Right drawer — MemberList */}
      <MobileDrawer
        isOpen={rightDrawerOpen}
        onClose={closeRightDrawer}
        side="right"
      >
        <MemberList />
      </MobileDrawer>

      <div className="app-body">
        <OngoingCallBar onToggleMute={sidebarProps.onToggleMute} onDisconnect={sidebarProps.onDisconnect} />
        {/* Under an open drawer the content is covered by its backdrop: inert, so nothing (focus,
            the guide's spotlight) treats it as usable. */}
        <div className="main-area" inert={leftDrawerOpen || rightDrawerOpen}>
          <SplitPaneContainer
            node={layout}
            sendTyping={sendTyping}
            sendDMTyping={sendDMTyping}
          />
        </div>
      </div>
    </div>
  );
}

export default MobileAppLayout;
export type { MobileAppLayoutProps };
