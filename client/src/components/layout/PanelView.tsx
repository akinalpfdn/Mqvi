/**
 * PanelView — Renders a single split panel.
 *
 * Desktop tab drags move the inner surface while the pane remains a drop target.
 *
 * Tab types: text -> ChatArea, voice/screen -> VoiceRoom, dm -> DMChat, etc.
 */

import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore } from "../../stores/uiStore";
import { useChannelStore } from "../../stores/channelStore";
import { useIsMobile } from "../../hooks/useMediaQuery";
import PanelTabBar from "./PanelTabBar";
import { PanelActionsSlotContext } from "../../hooks/usePanelActionsSlot";
import ChannelView from "./ChatArea";
import VoiceRoom from "../voice/VoiceRoom";
import GroupChat from "../group/GroupChat";
import DirectView from "../dm/DMChat";
import FriendsView from "../friends/FriendsView";
import DiscoveryView from "../discovery/DiscoveryView";
import GuideView from "../guide/GuideView";
import P2PCallScreen from "../p2p/P2PCallScreen";

// A new panel ID or tab strip does not change the mounted conversation.
const ChatArea = memo(ChannelView);
const DMChat = memo(DirectView);

type PanelViewProps = {
  panelId: string;
  sendTyping: (channelId: string) => void;
  sendDMTyping: (dmChannelId: string) => void;
};

function PanelView({
  panelId,
  sendTyping,
  sendDMTyping,
}: PanelViewProps) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  const panel = useUIStore((s) => s.panels[panelId]);
  const setActivePanel = useUIStore((s) => s.setActivePanel);
  const categories = useChannelStore((s) => s.categories);

  const activeTab = panel?.tabs.find((t) => t.id === panel.activeTabId);

  const channel = activeTab
    ? categories.flatMap((cg) => cg.channels).find((ch) => ch.id === activeTab.channelId)
    : null;

  // Where the active view puts its header buttons: the right end of this panel's tab row.
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);

  if (!panel) return null;

  const content = (
    <>
      {/* Tab bar */}
      <PanelTabBar panelId={panelId} onActionsSlot={setActionsSlot} />

      {/* Content — its header buttons go to the tab row through the slot */}
      <PanelActionsSlotContext.Provider value={actionsSlot}>
      {!activeTab ? (
        <div className="no-channel">
          <div className="no-channel-inner">
            <span className="no-channel-title">{t("noChannel")}</span>
            {/* The sidebar is a drawer on mobile — point at the hamburger, not "the left". */}
            <span className="no-channel-hint">
              {isMobile ? t("noChannelHintMobile") : t("noChannelHint")}
            </span>
          </div>
        </div>
      ) : activeTab.type === "text" ? (
        <ChatArea
          channelId={activeTab.channelId}
          channel={channel ?? null}
          serverId={activeTab.serverInfo?.serverId}
          sendTyping={sendTyping}
        />
      ) : activeTab.type === "group" ? (
        <GroupChat key={activeTab.channelId} tabId={activeTab.channelId} />
      ) : activeTab.type === "dm" ? (
        <DMChat
          channelId={activeTab.channelId}
          sendDMTyping={sendDMTyping}
        />
      ) : activeTab.type === "friends" ? (
        <FriendsView />
      ) : activeTab.type === "discovery" ? (
        <DiscoveryView tabId={activeTab.id} />
      ) : activeTab.type === "guide" ? (
        <GuideView />
      ) : activeTab.type === "p2p" ? (
        <P2PCallScreen />
      ) : (
        // No header row anywhere under the tabs: the tab names the channel (user decision).
        <div className="voice-room">
          <VoiceRoom />
        </div>
      )}
      </PanelActionsSlotContext.Provider>
    </>
  );

  return (
    <div className="split-pane panel-host" data-panel-id={panelId} onClick={() => setActivePanel(panelId)}>
      {isMobile ? content : <div className="panel-surface">{content}</div>}
    </div>
  );
}

export default PanelView;
