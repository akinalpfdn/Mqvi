import { useTranslation } from "react-i18next";
import DMCallButtons from "../../dm/DMCallButtons";
import Avatar from "../../shared/Avatar";
import Composer from "../Composer";
import Conversation from "../Conversation";
import Glyph from "../Glyph";
import LogoStream from "../LogoStream";
import type { Story } from "../useStory";
import VoiceRoom from "../VoiceRoom";

/** The open conversation and voice room: tabs of one panel, or two panels side by side. */
export default function DesktopPanels({ story }: { story: Story }) {
  const { frame, before } = story;
  const { t } = useTranslation("welcome");
  const isSplitNew = frame.isSplit && !before.isSplit;
  const hasJustJoined = frame.inVoice && !before.inVoice;
  const showsVoice = frame.tab === "voice";
  const dmTab = (isActive: boolean) => (
    <div className={`panel-tab${isActive ? " active" : ""}${frame.isDragging ? " panel-drag-source" : ""}`} data-spot="dm-tab">
      <Glyph name="message" size={13} className="tab-icon" />
      <span className="tab-label">{t("friend")}</span>
      <button type="button" className="panel-tab-close">✕</button>
    </div>
  );
  const conversation = (
    <div className="chat-area">
      <Conversation story={story} list="lines" />
      <div inert><Composer story={story} /></div>
    </div>
  );

  return (
    <div className="split-container" data-split={frame.isSplit}>
      <div className="split-slot welcome-first" data-fresh={isSplitNew ? "split" : undefined}>
        <div className={`panel-host split-pane${frame.isDragging ? " panel-dragging" : ""}`}
          data-drop={frame.isDragging && frame.spot === "split" ? "right" : undefined}>
          <div className={`panel-tab-bar${frame.isSplit ? "" : " active-panel"}`} inert>
            <div className="panel-tabs">
              {!frame.isSplit && dmTab(!showsVoice)}
              {frame.inVoice && (
                <div className={`panel-tab tab-voice${showsVoice ? " active" : ""}`} data-fresh={hasJustJoined ? "pop" : undefined}>
                  <span className="tab-server-icon"><span className="tab-server-fallback">{t("server").charAt(0)}</span></span>
                  <span className="tab-icon">🔊</span>
                  <span className="tab-label">{t("channels.voice")}</span>
                  <button type="button" className="panel-tab-close">✕</button>
                </div>
              )}
            </div>
            {!showsVoice && <ConversationActions />}
          </div>
          {showsVoice ? (
            <div className="voice-room" inert data-fresh={hasJustJoined ? "fade" : undefined}>
              <VoiceRoom isSharing={frame.isSharing} isWatching={frame.isWatching} isBarHidden={frame.isSplit}
                isStreamNew={frame.isWatching && !before.isWatching}>
                <LogoStream story={story} />
              </VoiceRoom>
            </div>
          ) : conversation}
          <span className="welcome-drop-point" data-spot="split" />
        </div>
      </div>
      {frame.isSplit && (
        <>
          <div className="split-handle horizontal welcome-handle"><span className="split-handle-dot" /></div>
          <div className="split-slot welcome-second" data-fresh={isSplitNew ? "side" : undefined}>
            <div className="panel-host split-pane">
              <div className="panel-tab-bar active-panel" inert>
                <div className="panel-tabs">{dmTab(true)}</div>
                <ConversationActions />
              </div>
              {conversation}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ConversationActions() {
  const { t } = useTranslation("welcome");
  return (
    <div className="panel-tab-actions">
      <span className="user-avatar-btn"><Avatar name={t("friend")} size={24} /></span>
      <DMCallButtons iconSize={16} />
      <button type="button"><Glyph name="pin" size={16} /></button>
      <button type="button"><Glyph name="media" size={16} /></button>
      <button type="button"><Glyph name="search" size={16} /></button>
    </div>
  );
}
