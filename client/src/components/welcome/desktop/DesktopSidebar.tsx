import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import SidebarHeader from "../../layout/SidebarHeader";
import { sidebarRoots, type SidebarRoot } from "../../layout/sidebarNavigation";
import SidebarTabs from "../../layout/SidebarTabs";
import Avatar from "../../shared/Avatar";
import type { Story } from "../useStory";
import DesktopUserBar from "./DesktopUserBar";
import ServerTree from "./ServerTree";

const FRIENDS = ["friend", "people.first", "people.second", "people.third"] as const;

export default function DesktopSidebar({ story }: { story: Story }) {
  const { frame, before } = story;
  const { t } = useTranslation("welcome");
  const node = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<SidebarRoot>(frame.sidebar);

  // Going through the tab itself gives the page the app's own tab motion.
  useLayoutEffect(() => {
    node.current?.querySelector<HTMLButtonElement>(`#spot-${frame.sidebar}`)?.click();
  }, [frame.sidebar]);

  return (
    <div className="sidebar-frame" ref={node} inert>
      <aside className="sidebar">
        <div className="sb-main app-panel">
          <SidebarHeader onCollapse={() => {}} />
          <SidebarTabs active={root} prefix="spot" select={(index) => setRoot(sidebarRoots[index].id)} />
          <div className="sidebar-pages">
            <div className="sidebar-track"><div className="ch-tree welcome-tree" key={frame.sidebar}
              data-fresh={frame.sidebar !== before.sidebar ? "side" : undefined}>
              {frame.sidebar === "servers" ? <ServerTree story={story} /> : (
                <div className="ch-tree-section">
                  <div className="ch-tree-section-body">
                    <button type="button" className="ch-tree-item sidebar-add-action">
                      <span className="ch-tree-icon">+</span>
                      <span className="ch-tree-label">{t("dm:groupNew")}</span>
                    </button>
                    {FRIENDS.map((name, index) => (
                      <button type="button" key={name} className={`ch-tree-item ch-tree-dm${index ? "" : " active"}`}>
                        <span className="user-avatar-btn friend-avatar">
                          <Avatar name={t(name)} size={24} />
                          <span className={`member-status ${index === 2 ? "status-idle" : "status-on"}`} />
                        </span>
                        <span className="ch-tree-label">{t(name)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div></div>
          </div>
        </div>
        <div className="sb-dock app-panel"><DesktopUserBar inVoice={frame.inVoice} hasJustJoined={frame.inVoice && !before.inVoice} /></div>
      </aside>
    </div>
  );
}
