import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import SidebarHeader from "../../layout/SidebarHeader";
import { sidebarRoots, type SidebarRoot } from "../../layout/sidebarNavigation";
import SidebarTabs from "../../layout/SidebarTabs";
import Avatar from "../../shared/Avatar";
import { useChats } from "../chatsContext";
import { INFO_IDS, type InfoId } from "../infoChats";
import type { Story } from "../useStory";
import InfoAvatar from "../InfoAvatar";
import DesktopUserBar from "./DesktopUserBar";
import ServerTree from "./ServerTree";

/** `info` is the conversation of Mqvi's own that is open instead of the friend's. */
type Props = { story: Story; info: InfoId | null };

export default function DesktopSidebar({ story, info }: Props) {
  const chats = useChats();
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
                    <button type="button" className={`ch-tree-item ch-tree-dm${info ? "" : " active"}`} data-go={chats ? "story" : undefined}>
                      <span className="user-avatar-btn friend-avatar">
                        <Avatar name={t("friend")} size={24} /><span className="member-status status-on" />
                      </span>
                      <span className="ch-tree-label">{t("friend")}</span>
                    </button>
                    {INFO_IDS.map((id) => (
                      <button type="button" key={id} className={`ch-tree-item ch-tree-dm${id === info ? " active" : ""}`} data-go={chats ? id : undefined}>
                        <InfoAvatar size={24} />
                        <span className="ch-tree-label">{t(`info.${id}.title`)}</span>
                        {!chats?.seen.has(id) && <span className="ch-tree-badge">1</span>}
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
