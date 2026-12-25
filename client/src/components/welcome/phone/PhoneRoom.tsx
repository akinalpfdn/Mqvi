import { useTranslation } from "react-i18next";
import game from "../../../assets/welcome-reapcat.webp";
import Composer from "../Composer";
import Conversation from "../Conversation";
import Glyph from "../Glyph";
import type { Motion } from "../useEntrances";
import type { Story } from "../useStory";
import VoiceRoom from "../VoiceRoom";

export default function PhoneRoom({ story, motion }: { story: Story; motion?: Motion }) {
  const { frame, before } = story;
  const isOpen = frame.isRoomChatOpen;
  const isOpening = isOpen && !before.isRoomChatOpen;
  const isClosing = !isOpen && before.isRoomChatOpen;
  const { t } = useTranslation("welcome");
  const hasUnread = frame.roomLines.length === 1 && !isOpen;
  return (
    <div className="phone-page welcome-room" inert data-fresh={motion}>
      <header className="phone-header panel-tab-bar mobile">
        <button type="button" className="panel-tab-nav-btn" data-spot="phone-back"><Glyph name="minimize" size={24} /></button>
        <div className="panel-tab-title">
          <span className="ocb-info">
            <span className="ocb-name">{t("channels.voice")}</span>
            <span className="ocb-status">{t("voice:connected")}</span>
          </span>
        </div>
      </header>
      <div className={`voice-room${isOpen && !isOpening ? " mobile-chat-open" : ""}`}>
        <VoiceRoom isPhone isSharing isWatching={frame.isWatching} hasUnread={hasUnread}
          isStreamNew={frame.isWatching && !before.isWatching} motion={isOpening ? "under-room" : isClosing ? "under-room-out" : undefined}>
          <img className="welcome-game" src={game} alt="" />
        </VoiceRoom>
        {(isOpen || isClosing) && (
          <div className="vr-mobile-chat" data-fresh={isOpening ? "sheet" : isClosing ? "sheet-out" : undefined}>
            <div className="chat-area">
              <div className="vr-mobile-chat-header">
                <span className="vr-mobile-chat-title">{t("channels.voice")}</span>
                <button type="button" className="vr-mobile-chat-close"><Glyph name="search" /></button>
                <button type="button" className="vr-mobile-chat-close" data-spot="phone-chat-close"><Glyph name="close" /></button>
              </div>
              <Conversation isPhone story={story} list="roomLines" />
              <Composer isPhone story={story} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
