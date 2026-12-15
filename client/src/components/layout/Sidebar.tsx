/**
 * Sidebar — Expanded (resizable 180-400px) or collapsed (52px).
 * Width persisted in localStorage. Voice control props forwarded to UserBar.
 */

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useUIStore } from "../../stores/uiStore";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useResizeHandle } from "../../hooks/useResizeHandle";
import { useIsMobile } from "../../hooks/useMediaQuery";
import SidebarTabs from "./SidebarTabs";
import { useSwipePager } from "../../hooks/useSwipePager";
import { navigationSlide } from "./useNavigationMotion";
import { sidebarRoots, type SidebarRoot } from "./sidebarNavigation";
import SidebarHeader from "./SidebarHeader";
import ChannelTree from "./ChannelTree";
import CollapsedSidebar from "./CollapsedSidebar";
import UserBar from "./UserBar";
/** Sidebar width bounds (px) */
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 400;
const SIDEBAR_DEFAULT = 240;

type SidebarProps = {
  onJoinVoice: (channelId: string) => void;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onToggleScreenShare: () => void;
  onDisconnect: () => void;
};

// Seed once from the restored workspace. Browsing another list must never
// select a conversation or follow unrelated changes in a split pane.
function initialSection(): SidebarRoot {
  const { panels, activePanelId } = useUIStore.getState();
  const panel = panels[activePanelId];
  const type = panel?.tabs.find((tab) => tab.id === panel.activeTabId)?.type;
  if (type === "friends") return "friends";
  if (type === "text" || type === "voice" || type === "screen") return "servers";
  return "chats";
}

function Sidebar({
  onJoinVoice,
  onToggleMute,
  onToggleDeafen,
  onToggleScreenShare,
  onDisconnect,
}: SidebarProps) {
  const isExpanded = useSidebarStore((s) => s.isExpanded && !s.isFocusCollapsed);
  const isMobile = useIsMobile();
  const [section, setSection] = useState(initialSection);
  const prefix = useId();
  const panel = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Record<SidebarRoot, number>>({ chats: 0, servers: 0, friends: 0 });

  const index = sidebarRoots.findIndex(({ id }) => id === section);
  const { track, neighbor, select } = useSwipePager(
    index, sidebarRoots.length, isExpanded && !isMobile, (next) => setSection(sidebarRoots[next].id),
  );

  // Keep offsets outside the panel so they survive focus mode and manual collapse.
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = scrollPositions.current[section];
  }, [section, isExpanded, isMobile]);

  const { width, handleMouseDown, isDragging } = useResizeHandle({
    initialWidth: SIDEBAR_DEFAULT,
    minWidth: SIDEBAR_MIN,
    maxWidth: SIDEBAR_MAX,
    direction: "right",
    storageKey: "mqvi_sidebar_width",
  });

  function renderPages(pages: Record<SidebarRoot, ReactNode>) {
    return (
      <div className="sidebar-track" ref={track}>
        {sidebarRoots.map(({ id }, position) => {
          const active = position === index;
          if (!active && position !== neighbor) return null;
          return (
            <div key={id} className="ch-tree" data-side={Math.sign(position - index)}
              inert={!active} aria-hidden={!active} role="tabpanel" tabIndex={active ? 0 : -1}
              id={active ? prefix + "-panel" : undefined} aria-labelledby={prefix + "-" + id}
              ref={active ? panel : null}
              onScroll={(event) => { scrollPositions.current[id] = event.currentTarget.scrollTop; }}>
              {pages[id]}
            </div>
          );
        })}
      </div>
    );
  }

  // Always expanded on mobile (inside drawer)
  if (!isExpanded && !isMobile) {
    return <CollapsedSidebar onShowServer={() => setSection("servers")} />;
  }

  return (
    <div className="sidebar" style={{ width }}>
      <div className="sb-main app-panel">
        <SidebarHeader />
        {isMobile ? <ChannelTree onJoinVoice={onJoinVoice} /> : (
          <>
            <SidebarTabs active={section} select={(next) => select(next, navigationSlide)} prefix={prefix} />
            <ChannelTree desktop={{ active: section, renderPages }} onJoinVoice={onJoinVoice} />
          </>
        )}
      </div>
      <div className="sb-dock app-panel">
        <UserBar
          onToggleMute={onToggleMute}
          onToggleDeafen={onToggleDeafen}
          onToggleScreenShare={onToggleScreenShare}
          onDisconnect={onDisconnect}
        />
      </div>

      {/* Resize handle */}
      <div
        className={`resize-handle resize-handle-v${isDragging ? " active" : ""}`}
        onMouseDown={handleMouseDown}
      />
    </div>
  );
}

export default Sidebar;
